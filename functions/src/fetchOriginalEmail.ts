import { createGoogleAdapters, createMicrosoftAdapters, type Account } from "@chief/adapters";
import { getFirestore } from "firebase-admin/firestore";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { resolveAccessToken } from "./oauthTokens.ts";

export const fetchOriginalEmail = onCall({ region: "europe-west3", cors: true }, async (req) => {
  if (!req.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required");
  const accountId = String(req.data?.accountId ?? "");
  const messageId = String(req.data?.messageId ?? "");
  if (!accountId || !messageId) throw new HttpsError("invalid-argument", "accountId and messageId required");
  const db = getFirestore();
  const accountSnap = await db.doc(`users/${req.auth.uid}/accounts/${accountId}`).get();
  const row = accountSnap.data();
  if (!row?.secretRef || (row.provider !== "google" && row.provider !== "microsoft")) {
    throw new HttpsError("not-found", "Connected mail account not found");
  }
  const getToken = async () => resolveAccessToken(String(row.secretRef));
  const adapters = row.provider === "google" ? createGoogleAdapters(getToken) : createMicrosoftAdapters(getToken);
  const mail = adapters.mail[row.provider];
  if (!mail) throw new HttpsError("failed-precondition", "Mail adapter unavailable");
  const account: Account = { id: accountId, provider: row.provider, email: String(row.email ?? "") };
  return { body: await mail.fetchBody(account, messageId) };
});
