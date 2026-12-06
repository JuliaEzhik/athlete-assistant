import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { onCall, onRequest, HttpsError } from "firebase-functions/v2/https";
import {
  GOOGLE_PERMISSIONS_PLAIN,
  MICROSOFT_PERMISSIONS_PLAIN,
} from "@chief/core";
import {
  GOOGLE_SCOPES,
  MICROSOFT_SCOPES,
  type OAuthProvider,
  optionalEnv,
} from "./config.ts";
import { buildAuthorizeUrl, exchangeAuthorizationCode, revokeProviderToken, appOrigin } from "./oauthTokens.ts";
import { codeChallengeS256, generateCodeVerifier, randomNonce } from "./pkce.ts";
import { deleteOAuthSecret, readOAuthSecret, writeOAuthSecret } from "./secrets.ts";
import { wipeAccountScopedData } from "./wipeAccount.ts";

const OAUTH_STATE_TTL_MS = 15 * 60 * 1000;

function permissionsPlain(provider: OAuthProvider): string[] {
  return provider === "google" ? [...GOOGLE_PERMISSIONS_PLAIN] : [...MICROSOFT_PERMISSIONS_PLAIN];
}

export const startOAuth = onCall({ region: "europe-west3", cors: true }, async (req) => {
  if (!req.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required");
  const provider = String(req.data?.provider ?? "") as OAuthProvider;
  if (provider !== "google" && provider !== "microsoft") {
    throw new HttpsError("invalid-argument", "provider must be google|microsoft");
  }

  if (provider === "google" && !optionalEnv("GOOGLE_OAUTH_CLIENT_ID")) {
    throw new HttpsError(
      "failed-precondition",
      "GOOGLE_OAUTH_CLIENT_ID not configured on Functions",
    );
  }
  if (provider === "microsoft" && !optionalEnv("MICROSOFT_OAUTH_CLIENT_ID")) {
    throw new HttpsError(
      "failed-precondition",
      "MICROSOFT_OAUTH_CLIENT_ID not configured on Functions",
    );
  }

  const nonce = randomNonce();
  const codeVerifier = generateCodeVerifier();
  const codeChallenge = codeChallengeS256(codeVerifier);
  const state = Buffer.from(
    JSON.stringify({ uid: req.auth.uid, provider, nonce }),
  ).toString("base64url");

  const db = getFirestore();
  await db.doc(`oauthStates/${nonce}`).set({
    uid: req.auth.uid,
    provider,
    codeVerifier,
    createdAt: Date.now(),
    expiresAt: Date.now() + OAUTH_STATE_TTL_MS,
  });

  let authorizeUrl: string;
  try {
    authorizeUrl = buildAuthorizeUrl({ provider, state, codeChallenge });
  } catch (e) {
    throw new HttpsError("failed-precondition", e instanceof Error ? e.message : String(e));
  }
  return { authorizeUrl, state };
});

export const oauthCallback = onRequest({ cors: true }, async (req, res) => {
    const err = String(req.query.error ?? "");
    const errDesc = String(req.query.error_description ?? "");
    if (err) {
      const detail = errDesc || err;
      console.error("[oauthCallback] provider error", { err, errDesc, query: req.query });
      res.redirect(302, `${appOrigin()}/?oauth_error=${encodeURIComponent(detail.slice(0, 240))}`);
      return;
    }
    const code = String(req.query.code ?? "");
    const state = String(req.query.state ?? "");
    if (!code || !state) {
      console.error("[oauthCallback] missing code or state", { query: req.query });
      res.redirect(
        302,
        `${appOrigin()}/?oauth_error=${encodeURIComponent("OAuth callback missing code or state")}`,
      );
      return;
    }

    let parsed: { uid?: string; provider?: string; nonce?: string } = {};
    try {
      parsed = JSON.parse(Buffer.from(state, "base64url").toString("utf8"));
    } catch {
      res.status(400).send("bad state");
      return;
    }
    if (!parsed.uid || !parsed.provider || !parsed.nonce) {
      res.status(400).send("invalid state");
      return;
    }
    if (parsed.provider !== "google" && parsed.provider !== "microsoft") {
      res.status(400).send("bad provider");
      return;
    }
    const provider = parsed.provider as OAuthProvider;
    const db = getFirestore();
    const stateRef = db.doc(`oauthStates/${parsed.nonce}`);
    const stateSnap = await stateRef.get();
    if (!stateSnap.exists) {
      console.error("[oauthCallback] state expired or unknown", { nonce: parsed.nonce, provider });
      res.redirect(
        302,
        `${appOrigin()}/?oauth_error=${encodeURIComponent("OAuth state expired — try Connect again")}`,
      );
      return;
    }
    const st = stateSnap.data() ?? {};
    await stateRef.delete().catch(() => undefined);
    if (st.uid !== parsed.uid || st.provider !== provider) {
      res.redirect(302, `${appOrigin()}/?oauth_error=${encodeURIComponent("OAuth state mismatch")}`);
      return;
    }
    if (Number(st.expiresAt ?? 0) < Date.now()) {
      res.redirect(
        302,
        `${appOrigin()}/?oauth_error=${encodeURIComponent("OAuth state expired — try Connect again")}`,
      );
      return;
    }
    const codeVerifier = String(st.codeVerifier ?? "");
    if (!codeVerifier) {
      res.redirect(302, `${appOrigin()}/?oauth_error=${encodeURIComponent("Missing PKCE verifier")}`);
      return;
    }

    try {
      console.info("[oauthCallback] exchanging code", { provider, uid: parsed.uid });
      const tokens = await exchangeAuthorizationCode({ provider, code, codeVerifier });
      const accountId = `acc_${provider}_${Date.now().toString(36)}`;
      const secretRef = await writeOAuthSecret(parsed.uid, accountId, {
        provider,
        refreshToken: tokens.refreshToken,
        accessToken: tokens.accessToken,
        accessTokenExpiresAt: Date.now() + tokens.expiresIn * 1000,
        scope: tokens.scope,
        tokenType: tokens.tokenType,
        email: tokens.email,
      });

      const scopes =
        provider === "google" ? [...GOOGLE_SCOPES] : [...MICROSOFT_SCOPES];
      await db.doc(`users/${parsed.uid}/accounts/${accountId}`).set({
        provider,
        email: tokens.email ?? "unknown@oauth.example",
        scopes,
        permissionsPlain: permissionsPlain(provider),
        status: "connected",
        connectedAt: new Date().toISOString(),
        secretRef,
        paused: false,
        syncCursors: {},
      });
      await db.collection(`users/${parsed.uid}/securityLog`).add({
        type: "account_connected",
        at: new Date().toISOString(),
        summary: `Connected ${provider} · ${tokens.email ?? accountId}`,
        accountId,
      });
      res.redirect(302, `${appOrigin()}/?connected=1&accountId=${encodeURIComponent(accountId)}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      res.redirect(302, `${appOrigin()}/?oauth_error=${encodeURIComponent(msg.slice(0, 180))}`);
    }
});

export const disconnectAccount = onCall({ region: "europe-west3", cors: true }, async (req) => {
    if (!req.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required");
    const accountId = String(req.data?.accountId ?? "");
    if (!accountId) throw new HttpsError("invalid-argument", "accountId required");
    const uid = req.auth.uid;
    const db = getFirestore();
    const ref = db.doc(`users/${uid}/accounts/${accountId}`);
    const snap = await ref.get();
    if (!snap.exists) throw new HttpsError("not-found", "Account not found");
    const data = snap.data() ?? {};
    const provider = String(data.provider ?? "") as OAuthProvider;
    const secretRef = data.secretRef ? String(data.secretRef) : undefined;

    if (secretRef && (provider === "google" || provider === "microsoft")) {
      try {
        const secret = await readOAuthSecret(secretRef);
        await revokeProviderToken(provider, secret.refreshToken);
      } catch {
        /* best-effort revoke */
      }
      await deleteOAuthSecret(secretRef, uid, accountId);
    }

    const wiped = await wipeAccountScopedData(db, uid, accountId);
    await ref.delete();

    const receipt = {
      accountId,
      email: String(data.email ?? ""),
      provider: String(data.provider ?? ""),
      deletedAt: new Date().toISOString(),
      summary: `Disconnected ${data.provider} account ${data.email}; tokens revoked.`,
      wiped,
    };
    await db.collection(`users/${uid}/securityLog`).add({
      type: "account_disconnected",
      at: receipt.deletedAt,
      summary: receipt.summary,
      accountId,
    });
    await db.collection(`users/${uid}/securityLog`).add({
      type: "data_deleted",
      at: receipt.deletedAt,
      summary: `Deletion receipt for ${receipt.email} (msgs=${wiped.messages}, events=${wiped.events})`,
      accountId,
    });
    return receipt;
});

/** Pause / resume sync without disconnecting. */
export const setAccountPaused = onCall({ region: "europe-west3", cors: true }, async (req) => {
  if (!req.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required");
  const accountId = String(req.data?.accountId ?? "");
  const paused = req.data?.paused === true;
  if (!accountId) throw new HttpsError("invalid-argument", "accountId required");
  const ref = getFirestore().doc(`users/${req.auth.uid}/accounts/${accountId}`);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Account not found");
  await ref.update({ paused, updatedAt: FieldValue.serverTimestamp() });
  return { ok: true, accountId, paused };
});
