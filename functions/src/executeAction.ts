/**
 * Server-side Approve execution — tokens never leave Functions.
 */
import { createGoogleAdapters, createMicrosoftAdapters, type Account as AdapterAccount } from "@chief/adapters";
import { getFirestore } from "firebase-admin/firestore";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { resolveAccessToken } from "./oauthTokens.ts";

/** LLM drafts can occasionally return HTML entities even though mail bodies are plain text. */
function normalizeEmailText(value: unknown): string {
  return String(value ?? "")
    .replace(/&#(?:39|x0*27);/gi, "’")
    .replace(/&apos;|&rsquo;/gi, "’")
    .replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&lsquo;/gi, "‘")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"');
}

async function loadPreferredAccount(
  uid: string,
  prefer: "google" | "microsoft" | "any",
  accountId?: string,
): Promise<{ id: string; data: Record<string, unknown> } | null> {
  const db = getFirestore();
  if (accountId) {
    const snap = await db.doc(`users/${uid}/accounts/${accountId}`).get();
    if (!snap.exists) return null;
    return { id: snap.id, data: snap.data() as Record<string, unknown> };
  }
  const snap = await db.collection(`users/${uid}/accounts`).get();
  const rows = snap.docs
    .map((d) => ({ id: d.id, data: d.data() as Record<string, unknown> }))
    .filter((a) => a.data.paused !== true && a.data.status === "connected");
  if (prefer === "any") return rows[0] ?? null;
  return rows.find((a) => a.data.provider === prefer) ?? rows[0] ?? null;
}

export const executeAction = onCall({ region: "europe-west3", cors: true }, async (req) => {
  if (!req.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required");
  const uid = req.auth.uid;
  const actionId = String(req.data?.actionId ?? "");
  if (!actionId) throw new HttpsError("invalid-argument", "actionId required");

  const db = getFirestore();
  const actionRef = db.doc(`users/${uid}/actions/${actionId}`);
  const actionSnap = await actionRef.get();

  // Allow client to pass a full action payload when not yet persisted
  const payloadAction = (req.data?.action ?? null) as Record<string, unknown> | null;
  const doc = actionSnap.exists
    ? (actionSnap.data() as Record<string, unknown>)
    : payloadAction;

  if (!doc) throw new HttpsError("not-found", "Action not found");
  const status = String(doc.status ?? "");
  if (status !== "approved" && status !== "proposed") {
    // Client may approve locally then call execute — accept approved or transition here
    if (status === "executed") {
      return { ok: true, alreadyExecuted: true, result: doc.result ?? {} };
    }
  }

  // Treat proposed + this call as approve+execute when client sends approve:true
  const type = String(doc.type ?? "");
  // The client sends the exact approved proposal. Prefer that payload for mail
  // actions so an older persisted action/session snapshot cannot replace the
  // draft the athlete just reviewed.
  const requestPayload =
    type === "send_email" && payloadAction?.type === "send_email"
      ? (payloadAction.payload as Record<string, unknown> | undefined)
      : undefined;
  const payload = (requestPayload ?? doc.payload ?? {}) as Record<string, unknown>;
  const at = new Date().toISOString();

  try {
    let result: Record<string, unknown> = {};

    if (type === "send_email") {
      const accountId = payload.accountId ? String(payload.accountId) : undefined;
      const prefer =
        payload.provider === "microsoft" ? "microsoft" : payload.provider === "google" ? "google" : "any";
      const acc = await loadPreferredAccount(uid, prefer as "google" | "microsoft" | "any", accountId);
      if (!acc?.data.secretRef) throw new Error("No connected mailbox for send_email");
      const provider = String(acc.data.provider) as "google" | "microsoft";
      const getToken = async () => resolveAccessToken(String(acc.data.secretRef));
      const adapters =
        provider === "google" ? createGoogleAdapters(getToken) : createMicrosoftAdapters(getToken);
      const mail = adapters.mail[provider];
      if (!mail?.send) throw new Error("Mail adapter missing send()");
      const adapterAccount: AdapterAccount = {
        id: acc.id,
        provider,
        email: String(acc.data.email ?? ""),
      };
      const toRaw = payload.to;
      const to = Array.isArray(toRaw)
        ? toRaw.map(String)
        : String(toRaw ?? "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
      const sent = await mail.send(adapterAccount, {
        draftId: payload.draftId ? String(payload.draftId) : undefined,
        to,
        cc: Array.isArray(payload.cc) ? payload.cc.map(String) : undefined,
        subject: normalizeEmailText(payload.subject),
        body: normalizeEmailText(payload.body),
        threadId: payload.threadId ? String(payload.threadId) : undefined,
        fromName: normalizeEmailText(payload.fromName),
      });
      // Remove a replied-to source message from the Chief inbox after a real
      // provider send succeeds. Keep the provider's original message untouched.
      const sourceMessageId = String(payload.messageId ?? "");
      if (sourceMessageId) {
        const sourceDocId = `${acc.id}_${sourceMessageId}`.replace(/[/\\]/g, "_").slice(0, 700);
        await db.doc(`users/${uid}/messages/${sourceDocId}`).set(
          { repliedAt: at },
          { merge: true },
        );
      }
      result = { ...sent, simulated: false, accountId: acc.id, provider };
    } else if (type === "create_event" || type === "update_event") {
      // Iselle calendar writes always go to the connected Gmail calendar — never Outlook.
      const acc = await loadPreferredAccount(uid, "google");
      if (!acc?.data.secretRef || acc.data.provider !== "google") {
        throw new Error(
          "Connect your Gmail calendar (Google account) first — Iselle only creates meetings there",
        );
      }
      const getToken = async () => resolveAccessToken(String(acc.data.secretRef));
      const { calendar } = createGoogleAdapters(getToken);
      const cal = calendar.google!;
      const adapterAccount: AdapterAccount = {
        id: acc.id,
        provider: "google",
        email: String(acc.data.email ?? ""),
      };
      const emailAttendees = (
        Array.isArray(payload.attendees) ? payload.attendees.map(String) : []
      ).filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(s.trim()));
      if (type === "create_event") {
        const title = String(payload.title ?? "Untitled");
        const start = String(payload.start ?? "");
        const end = String(payload.end ?? "");
        if (!start || !end || Number.isNaN(new Date(start).getTime()) || Number.isNaN(new Date(end).getTime())) {
          throw new Error("Meeting needs a valid start and end time");
        }
        const timeZone = String(payload.timeZone ?? "Europe/Berlin");
        const iCalUID = String(payload.iCalUID ?? `chief-${Date.now()}@chief.local`);
        const isAllDay = payload.isAllDay === true;
        const location = payload.location ? String(payload.location) : undefined;
        const description = payload.description ? String(payload.description) : undefined;
        const created = await cal.createEvent(adapterAccount, {
          iCalUID,
          title,
          start,
          end,
          timeZone,
          isAllDay,
          location,
          description,
          attendees: emailAttendees,
          status: "confirmed",
          sequence: 0,
          lastModified: at,
        });
        // Mirror into Firestore so Today/Calendar update without waiting for sync.
        const eventPayload: Record<string, unknown> = {
          source: "google",
          accountId: acc.id,
          sourceEventId: created.id,
          iCalUID: created.iCalUID || iCalUID,
          title,
          start,
          end,
          timeZone,
          isAllDay,
          location,
          description,
          attendees: emailAttendees,
          status: "confirmed",
          sequence: 0,
          lastModified: at,
          isOnline: false,
          attendeePersonIds: [],
        };
        for (const key of Object.keys(eventPayload)) {
          if (eventPayload[key] === undefined) delete eventPayload[key];
        }
        const eventDocId = `${acc.id}_${created.id}`.replace(/[/\\]/g, "_").slice(0, 700);
        await db.doc(`users/${uid}/events/${eventDocId}`).set(eventPayload, { merge: true });
        result = {
          eventId: created.id,
          iCalUID: created.iCalUID,
          simulated: false,
          accountId: acc.id,
          provider: "google",
          calendar: "google",
        };
      } else {
        const eventId = String(payload.eventId ?? "");
        if (!eventId) throw new Error("update_event requires eventId");
        await cal.updateEvent(adapterAccount, eventId, {
          title: payload.title ? String(payload.title) : undefined,
          start: payload.start ? String(payload.start) : undefined,
          end: payload.end ? String(payload.end) : undefined,
          location: payload.location ? String(payload.location) : undefined,
        });
        result = {
          eventId,
          start: payload.start,
          end: payload.end,
          simulated: false,
          accountId: acc.id,
          provider: "google",
          updatedAt: at,
        };
      }
    } else if (type === "track_reply" || type === "create_reminder" || type === "cancel_reminder" || type === "create_task") {
      // Soft-succeed locally-tracked types (no provider API yet)
      result = { simulated: true, note: `${type} recorded server-side without provider call` };
    } else {
      throw new Error(`Unsupported action type: ${type}`);
    }

    const audit = Array.isArray(doc.auditLog) ? [...doc.auditLog] : [];
    audit.push({ at, by: "system", note: "Executed (live)" });
    const next = {
      ...doc,
      status: "executed",
      result,
      auditLog: audit,
      executedAt: at,
    };
    await actionRef.set(next, { merge: true });
    return { ok: true, result };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    const audit = Array.isArray(doc.auditLog) ? [...doc.auditLog] : [];
    audit.push({ at, by: "system", note: `Failed: ${error}` });
    await actionRef.set(
      {
        ...doc,
        status: "failed",
        lastError: error,
        auditLog: audit,
      },
      { merge: true },
    );
    throw new HttpsError("internal", error);
  }
});
