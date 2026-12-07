import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { onCall, onRequest, HttpsError } from "firebase-functions/v2/https";
import { setGlobalOptions } from "firebase-functions/v2";
import { loadFunctionsEnv } from "./loadEnv.ts";

loadFunctionsEnv();
initializeApp();
// Adapters often omit optional fields as undefined — Firestore rejects those by default.
getFirestore().settings({ ignoreUndefinedProperties: true });
setGlobalOptions({ region: "europe-west3", maxInstances: 10 });

export { startOAuth, oauthCallback, disconnectAccount, setAccountPaused } from "./oauthHandlers.ts";
export { syncAccounts } from "./syncAccounts.ts";
export { executeAction } from "./executeAction.ts";
export { fetchOriginalEmail } from "./fetchOriginalEmail.ts";

/** Health check */
export const health = onRequest({ cors: true }, (_req, res) => {
  res.json({ ok: true, service: "chief-functions", milestone: "dual-account-oauth" });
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

const SPECIALIST_ALLOWLIST: Record<string, readonly string[]> = {
  scheduler: ["find_free_slots", "create_meeting", "list_conflicts", "set_reminder"],
  mail: ["search_email", "draft_reply", "read_email", "track_reply", "prioritize_emails"],
  briefing: ["daily_briefing", "recap", "general_chat"],
};

export const runSpecialistTurn = onCall({ cors: true }, async (req) => {
  if (!req.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required");
  const uid = req.auth.uid;
  const agent = String(req.data?.agent ?? "");
  const tool = String(req.data?.tool ?? "");
  const userText = String(req.data?.userText ?? "");
  const args = (req.data?.args ?? {}) as Record<string, unknown>;
  if (!(agent in SPECIALIST_ALLOWLIST)) {
    throw new HttpsError("invalid-argument", "agent must be scheduler|mail|briefing");
  }
  const allow = SPECIALIST_ALLOWLIST[agent]!;
  if (!allow.includes(tool)) {
    throw new HttpsError("permission-denied", `Specialist ${agent} may not call ${tool}`);
  }
  const db = getFirestore();
  const started = Date.now();
  const eventsSnap = await db.collection(`users/${uid}/events`).limit(50).get();
  const messagesSnap = await db.collection(`users/${uid}/messages`).limit(50).get();
  const latencyMs = Date.now() - started;
  const logRef = await db.collection(`users/${uid}/agentLogs`).add({
    at: new Date().toISOString(),
    agent,
    tool,
    ok: true,
    latencyMs,
    userText: userText.slice(0, 200),
    eventCount: eventsSnap.size,
    messageCount: messagesSnap.size,
    note: "CF specialist path — domain handlers run via core package in full deploy",
  });
  return {
    ok: true,
    uid,
    agent,
    tool,
    args,
    logId: logRef.id,
    latencyMs,
    text: `Specialist ${agent} accepted ${tool} for uid ${uid} (server).`,
    actionCards: [],
  };
});

export const digestAgentFeedback = onCall({ cors: true }, async (req) => {
  if (!req.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required");
  const uid = req.auth.uid;
  const db = getFirestore();
  const force = req.data?.force === true;
  const snap = await db
    .collection(`users/${uid}/feedback`)
    .where("processedByTeacher", "==", false)
    .limit(40)
    .get();
  if (!force && snap.size < 5) {
    return { ok: true, processed: 0, note: "Waiting for ≥5 feedback items (or force:true)" };
  }
  let processed = 0;
  const byAgent = new Map<string, string[]>();
  for (const doc of snap.docs) {
    const data = doc.data();
    const agent = String(data.agent ?? "iselle");
    const correction = String(data.correction ?? "").trim();
    if (!correction) {
      await doc.ref.update({ processedByTeacher: true });
      processed += 1;
      continue;
    }
    const memRef = db.doc(`users/${uid}/agentMemory/${agent}`);
    const memSnap = await memRef.get();
    const rules = Array.isArray(memSnap.data()?.rules) ? [...memSnap.data()!.rules] : [];
    rules.push({
      id: `amrule_${doc.id}`,
      text: correction.slice(0, 160),
      createdAt: new Date().toISOString(),
      sourceFeedbackIds: [doc.id],
    });
    await memRef.set(
      { agent, rules: rules.slice(-40), updatedAt: new Date().toISOString() },
      { merge: true },
    );
    await doc.ref.update({ processedByTeacher: true });
    byAgent.set(agent, [...(byAgent.get(agent) ?? []), correction.slice(0, 80)]);
    processed += 1;
  }
  return { ok: true, processed, byAgent: Object.fromEntries(byAgent) };
});

export const scheduleReminders = onCall({ cors: true }, async (req) => {
  if (!req.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required");
  const eventsSnap = await getFirestore().collection(`users/${req.auth.uid}/events`).limit(200).get();
  const now = Date.now();
  const upcoming = eventsSnap.docs
    .map((d) => ({ id: d.id, ...(d.data() as { start?: string }) }))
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
  res.status(200).json({ ok: true, reply, chatId: update.message?.chat?.id ?? null });
});
