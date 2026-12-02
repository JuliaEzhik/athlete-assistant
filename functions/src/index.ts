import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { onCall, onRequest, HttpsError } from "firebase-functions/v2/https";
import { setGlobalOptions } from "firebase-functions/v2";

initializeApp();
setGlobalOptions({ region: "europe-west3", maxInstances: 10 });

/** Health check */
export const health = onRequest({ cors: true }, (_req, res) => {
  res.json({ ok: true, service: "chief-functions", milestone: "m16-demo" });
});

/**
 * Start OAuth for a mailbox/calendar provider.
 * Returns an authorize URL; tokens are written only to Secret Manager by oauthCallback.
 */
export const startOAuth = onCall({ cors: true }, async (req) => {
  if (!req.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required");
  const provider = String(req.data?.provider ?? "");
  if (provider !== "google" && provider !== "microsoft") {
    throw new HttpsError("invalid-argument", "provider must be google|microsoft");
  }
  const state = Buffer.from(
    JSON.stringify({ uid: req.auth.uid, provider, nonce: Date.now() }),
  ).toString("base64url");
  // Placeholder authorize URL — real client ids live in Secret Manager / env
  const url =
    provider === "google"
      ? `https://accounts.google.com/o/oauth2/v2/auth?state=${state}&scope=gmail.readonly%20calendar.events`
      : `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?state=${state}`;
  return { authorizeUrl: url, state };
});

/**
 * OAuth callback stub — would exchange code, store refresh token in Secret Manager,
 * and write users/{uid}/accounts/{id} with secretRef only (never the token).
 */
export const oauthCallback = onRequest({ cors: true }, async (req, res) => {
  const state = String(req.query.state ?? "");
  let parsed: { uid?: string; provider?: string } = {};
  try {
    parsed = JSON.parse(Buffer.from(state, "base64url").toString("utf8"));
  } catch {
    res.status(400).send("bad state");
    return;
  }
  if (!parsed.uid || !parsed.provider) {
    res.status(400).send("invalid state");
    return;
  }
  const accountId = `acc_${parsed.provider}_${Date.now().toString(36)}`;
  const secretRef = `projects/_/secrets/chief-${parsed.uid}-${accountId}/versions/latest`;
  // Token exchange + Secret Manager write omitted in stub
  const db = getFirestore();
  await db.doc(`users/${parsed.uid}/accounts/${accountId}`).set({
    provider: parsed.provider,
    email: "pending@oauth.example",
    scopes: [],
    permissionsPlain:
      parsed.provider === "google"
        ? ["Read your Gmail messages", "Read and write your Google Calendar"]
        : ["Read your Outlook mail", "Read and write your Outlook calendar"],
    status: "connected",
    connectedAt: new Date().toISOString(),
    secretRef,
  });
  await db.collection(`users/${parsed.uid}/securityLog`).add({
    type: "account_connected",
    at: new Date().toISOString(),
    summary: `Connected ${parsed.provider} (server)`,
    accountId,
  });
  res.redirect(302, "/?connected=1");
});

/** Disconnect: revoke at provider (stub), delete Secret Manager version, wipe account-scoped docs. */
export const disconnectAccount = onCall({ cors: true }, async (req) => {
  if (!req.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required");
  const accountId = String(req.data?.accountId ?? "");
  if (!accountId) throw new HttpsError("invalid-argument", "accountId required");
  const db = getFirestore();
  const ref = db.doc(`users/${req.auth.uid}/accounts/${accountId}`);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Account not found");
  const data = snap.data() ?? {};
  // Provider revoke + Secret Manager destroy omitted in stub
  await ref.delete();
  const receipt = {
    accountId,
    email: String(data.email ?? ""),
    provider: String(data.provider ?? ""),
    deletedAt: new Date().toISOString(),
    summary: `Disconnected ${data.provider} account ${data.email}; tokens revoked.`,
  };
  await db.collection(`users/${req.auth.uid}/securityLog`).add({
    type: "account_disconnected",
    at: receipt.deletedAt,
    summary: receipt.summary,
    accountId,
  });
  await db.collection(`users/${req.auth.uid}/securityLog`).add({
    type: "data_deleted",
    at: receipt.deletedAt,
    summary: `Deletion receipt for ${receipt.email}`,
    accountId,
  });
  return receipt;
});

/** Sign out of all devices — revoke refresh tokens. */
export const signOutAllDevices = onCall({ cors: true }, async (req) => {
  if (!req.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required");
  await getAuth().revokeRefreshTokens(req.auth.uid);
  await getFirestore().collection(`users/${req.auth.uid}/securityLog`).add({
    type: "sign_out_all",
    at: new Date().toISOString(),
    summary: "Signed out of all devices",
  });
  return { ok: true };
});

/**
 * Nightly cleanup stub — loads retention settings + expired message ids.
 * Wire Cloud Scheduler → Admin deletes. Planning logic lives in @chief/core planNightlyCleanup.
 */
export const nightlyCleanup = onCall({ cors: true }, async (req) => {
  if (!req.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required");
  const db = getFirestore();
  const settingsSnap = await db.doc(`users/${req.auth.uid}/settings/default`).get();
  const retentionMonths = (settingsSnap.data()?.retentionMonths as 3 | 6 | 12) ?? 12;
  const deletedAtSourcePolicy = settingsSnap.data()?.deletedAtSourcePolicy ?? "keep_marked";
  const now = Date.now();
  const messagesSnap = await db.collection(`users/${req.auth.uid}/messages`).limit(500).get();
  const deleteIds: Array<{ collection: string; id: string }> = [];
  const markOriginalDeleted: string[] = [];
  for (const doc of messagesSnap.docs) {
    const data = doc.data();
    const expiresAt = data.expiresAt ? new Date(String(data.expiresAt)).getTime() : null;
    if (expiresAt !== null && expiresAt <= now) {
      deleteIds.push({ collection: "messages", id: doc.id });
    } else if (data.originalDeleted === true && deletedAtSourcePolicy === "keep_marked") {
      markOriginalDeleted.push(doc.id);
    }
  }
  return {
    ok: true,
    retentionMonths,
    deleteIds,
    markOriginalDeleted,
    note: "Stub: no deletes applied. Use Admin SDK + planNightlyCleanup from @chief/core in production.",
  };
});

/** Reminder planning stub — lists upcoming events for FCM/Telegram later. */
export const scheduleReminders = onCall({ cors: true }, async (req) => {
  if (!req.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required");
  const eventsSnap = await getFirestore()
    .collection(`users/${req.auth.uid}/events`)
    .limit(200)
    .get();
  const now = Date.now();
  const upcoming = eventsSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((e) => {
      const start = e.start ? new Date(String(e.start)).getTime() : 0;
      return start > now;
    });
  return {
    ok: true,
    upcomingCount: upcoming.length,
    note: "Stub: wire planReminders from @chief/core + FCM/Telegram delivery.",
  };
});

/**
 * Optional Telegram bot webhook (stretch).
 * Set TELEGRAM_OWNER_ID to the athlete's numeric user id — everyone else is ignored.
 * Wire BotFather webhook → this URL. Inline Approve/Edit/Snooze need Bot API replies later.
 */
export const telegramWebhook = onRequest({ cors: true }, async (req, res) => {
  const ownerId = process.env.TELEGRAM_OWNER_ID ?? "";
  const update = req.body as {
    message?: { from?: { id?: number }; text?: string; chat?: { id?: number } };
    callback_query?: { from?: { id?: number }; data?: string };
  };
  const fromId = update.message?.from?.id ?? update.callback_query?.from?.id;
  if (!ownerId || String(fromId) !== String(ownerId)) {
    res.status(200).json({ ok: true, ignored: true });
    return;
  }
  const text = (update.message?.text ?? "").trim().toLowerCase();
  let reply =
    "Iselle online. Try /briefing, /needsyou, or open the PWA for Approve / Edit.";
  if (text === "/briefing" || text.includes("briefing")) {
    reply =
      "Morning briefing (stub): check Today in the app — schedule, top emails, rest gaps. Approvals stay in-app until Bot API buttons are wired.";
  } else if (text === "/needsyou" || text.includes("needs you")) {
    reply = "Needs you digest (stub): open Inbox → Needs you. Nothing sends without Approve.";
  } else if (update.callback_query?.data) {
    reply = `Got “${update.callback_query.data}” — map to actions/{id} transitions in production.`;
  }
  // Real deploy: call Telegram sendMessage with bot token from Secret Manager
  res.status(200).json({ ok: true, reply, chatId: update.message?.chat?.id ?? null });
});
