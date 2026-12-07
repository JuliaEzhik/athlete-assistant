/**
 * Sync mail + calendar for all connected accounts into Firestore.
 */
import {
  createGoogleAdapters,
  createMicrosoftAdapters,
  type Account as AdapterAccount,
} from "@chief/adapters";
import {
  syncMicrosoftDelta,
  triageMessageSync,
  type CalendarOp,
  type CalendarSyncState,
  type MsChange,
  type NormalizedEvent,
  type NormalizedMessage,
  type SyncLink,
} from "@chief/core";
import { getFirestore } from "firebase-admin/firestore";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { resolveAccessToken } from "./oauthTokens.ts";

type AccountRow = { id: string; data: Record<string, unknown> };

function messageDocId(accountId: string, sourceMessageId: string): string {
  return `${accountId}_${sourceMessageId}`.replace(/[/\\]/g, "_").slice(0, 700);
}

function eventDocId(accountId: string, sourceEventId: string): string {
  return `${accountId}_${sourceEventId}`.replace(/[/\\]/g, "_").slice(0, 700);
}

function expiresAtFrom(receivedAt: string): string {
  const d = new Date(receivedAt);
  d.setFullYear(d.getFullYear() + 1);
  return d.toISOString();
}

async function loadSyncState(uid: string): Promise<CalendarSyncState> {
  const db = getFirestore();
  const [eventsSnap, linksSnap] = await Promise.all([
    db.collection(`users/${uid}/events`).limit(1000).get(),
    db.collection(`users/${uid}/eventLinks`).limit(1000).get(),
  ]);
  const googleEvents: NormalizedEvent[] = [];
  const microsoftEvents: NormalizedEvent[] = [];
  for (const doc of eventsSnap.docs) {
    const e = doc.data() as NormalizedEvent;
    if (e.source === "google") googleEvents.push(e);
    else if (e.source === "microsoft") microsoftEvents.push(e);
  }
  const links: SyncLink[] = linksSnap.docs.map((d) => ({
    id: d.id,
    ...(d.data() as Omit<SyncLink, "id">),
  }));
  return { googleEvents, microsoftEvents, links };
}

async function persistEvents(
  uid: string,
  accountId: string,
  provider: "google" | "microsoft",
  events: NormalizedEvent[],
  deleted: string[],
): Promise<void> {
  const db = getFirestore();
  let batch = db.batch();
  let n = 0;
  const flush = async () => {
    if (!n) return;
    await batch.commit();
    batch = db.batch();
    n = 0;
  };
  for (const ev of events) {
    const id = eventDocId(accountId, ev.sourceEventId);
    const payload: Record<string, unknown> = {
      ...ev,
      accountId,
      source: provider,
      isOnline: Boolean(ev.onlineMeetingUrl),
      attendeePersonIds: [],
    };
    // Firestore rejects explicit `undefined` field values
    for (const key of Object.keys(payload)) {
      if (payload[key] === undefined) delete payload[key];
    }
    batch.set(db.doc(`users/${uid}/events/${id}`), payload, { merge: true });
    n += 1;
    if (n >= 400) await flush();
  }
  for (const delId of deleted) {
    batch.delete(db.doc(`users/${uid}/events/${eventDocId(accountId, delId)}`));
    n += 1;
    if (n >= 400) await flush();
  }
  await flush();
}

async function persistMessages(
  uid: string,
  accountId: string,
  provider: "google" | "microsoft",
  messages: NormalizedMessage[],
  deleted: string[],
  bodies: Map<string, string>,
): Promise<void> {
  const db = getFirestore();
  let batch = db.batch();
  let n = 0;
  const flush = async () => {
    if (!n) return;
    await batch.commit();
    batch = db.batch();
    n = 0;
  };

  for (const msg of messages) {
    const triage = triageMessageSync({ message: msg, body: bodies.get(msg.sourceMessageId) ?? msg.snippet });
    const id = messageDocId(accountId, msg.sourceMessageId);
    batch.set(
      db.doc(`users/${uid}/messages/${id}`),
      {
        source: provider,
        accountId,
        sourceMessageId: msg.sourceMessageId,
        threadId: msg.threadId,
        subject: msg.subject,
        from: msg.from,
        fromName: msg.fromName,
        to: msg.to,
        cc: msg.cc,
        receivedAt: msg.receivedAt,
        snippet: msg.snippet,
        /** 2–3 sentence preview from triage (bodyPreview/snippet) for About / inbox. */
        preview: triage.summary,
        hasAttachments: msg.hasAttachments,
        labels: msg.labels,
        isDeletedAtSource: msg.isDeletedAtSource,
        summary: triage.summary,
        bucket: triage.bucket,
        priorityScore: triage.priorityScore,
        reasons: triage.reasons,
        deadlines: triage.deadlines,
        originalDeleted: false,
        trackReply: false,
        expiresAt: expiresAtFrom(msg.receivedAt),
        modelUsed: triage.meta.modelUsed === "cloud" ? "cloud" : "local",
      },
      { merge: true },
    );
    n += 1;
    if (n >= 400) await flush();
  }
  for (const delId of deleted) {
    batch.delete(db.doc(`users/${uid}/messages/${messageDocId(accountId, delId)}`));
    n += 1;
    if (n >= 400) await flush();
  }
  await flush();
}

async function executeCalendarOps(
  uid: string,
  googleAccount: AdapterAccount,
  googleCal: NonNullable<ReturnType<typeof createGoogleAdapters>["calendar"]["google"]>,
  ops: CalendarOp[],
): Promise<void> {
  const db = getFirestore();
  for (const op of ops) {
    if (op.type === "create_google_event") {
      const created = await googleCal.createEvent(googleAccount, {
        iCalUID: op.event.iCalUID,
        title: op.event.title,
        start: op.event.start,
        end: op.event.end,
        timeZone: op.event.timeZone,
        isAllDay: op.event.isAllDay,
        location: op.event.location,
        onlineMeetingUrl: op.event.onlineMeetingUrl,
        description: op.event.description,
        organizer: op.event.organizer,
        attendees: op.event.attendees,
        status: op.event.status,
        sequence: op.event.sequence,
        lastModified: op.event.lastModified,
      });
      const mirrored: NormalizedEvent = {
        ...op.event,
        source: "google",
        accountId: googleAccount.id,
        sourceEventId: created.id,
        iCalUID: created.iCalUID || op.event.iCalUID,
      };
      await db.doc(`users/${uid}/events/${eventDocId(googleAccount.id, created.id)}`).set(
        {
          ...mirrored,
          isOnline: Boolean(mirrored.onlineMeetingUrl),
          attendeePersonIds: [],
        },
        { merge: true },
      );
    } else if (op.type === "update_google_event") {
      await googleCal.updateEvent(googleAccount, op.googleEventId, op.patch);
    } else if (op.type === "cancel_google_event" || op.type === "delete_google_event") {
      await googleCal.cancelEvent(googleAccount, op.googleEventId);
    } else if (op.type === "upsert_link") {
      await db.doc(`users/${uid}/eventLinks/${op.link.id}`).set(op.link, { merge: true });
    }
  }
}

async function syncOneAccount(
  uid: string,
  accountId: string,
  data: Record<string, unknown>,
  googlePrimary: {
    account: AdapterAccount;
    adapters: ReturnType<typeof createGoogleAdapters>;
  } | null,
): Promise<{ mail: number; events: number }> {
  const provider = String(data.provider) as "google" | "microsoft";
  const secretRef = String(data.secretRef ?? "");
  if (!secretRef) throw new Error(`Account ${accountId} missing secretRef`);
  if (data.paused === true) return { mail: 0, events: 0 };

  const getToken = async () => resolveAccessToken(secretRef);
  const adapterAccount: AdapterAccount = {
    id: accountId,
    provider,
    email: String(data.email ?? ""),
  };
  const cursors = (data.syncCursors ?? {}) as { mail?: string; calendar?: string };
  const adapters =
    provider === "google" ? createGoogleAdapters(getToken) : createMicrosoftAdapters(getToken);

  const mailAdapter = adapters.mail[provider];
  const calAdapter = adapters.calendar[provider];
  if (!mailAdapter || !calAdapter) throw new Error(`No adapters for ${provider}`);

  // Rebuild previously synced messages once after adding provider sender names,
  // so existing rows are repaired instead of waiting for a new message.
  const mailCursor =
    (provider === "google" && data.gmailHeaderVersion !== 1) ||
    (provider === "microsoft" && data.microsoftSenderNameVersion !== 1) ||
    data.fullBodySummaryVersion !== 4
      ? undefined
      : cursors.mail;
  const mailPage = await mailAdapter.listChanges(adapterAccount, mailCursor);
  const bodies = new Map<string, string>();
  for (let i = 0; i < mailPage.messages.length; i += 5) {
    const group = mailPage.messages.slice(i, i + 5);
    const fetched = await Promise.all(
      group.map(async (msg) => {
        try {
          return [msg.sourceMessageId, await mailAdapter.fetchBody(adapterAccount, msg.sourceMessageId)] as const;
        } catch {
          return [msg.sourceMessageId, msg.snippet] as const;
        }
      }),
    );
    for (const [id, body] of fetched) bodies.set(id, body);
  }
  await persistMessages(uid, accountId, provider, mailPage.messages, mailPage.deleted, bodies);

  const calPage = await calAdapter.listChanges(adapterAccount, cursors.calendar);
  await persistEvents(uid, accountId, provider, calPage.events, calPage.deleted);

  if (provider === "microsoft" && googlePrimary?.adapters.calendar.google) {
    const state = await loadSyncState(uid);
    const msChanges: MsChange[] = [
      ...calPage.events.map((event) => ({ event })),
      ...calPage.deleted.map((msEventId) => ({
        deletedAtSource: true as const,
        event: state.microsoftEvents.find((e) => e.sourceEventId === msEventId),
      })),
    ];
    // Prefer linked display over silent Google copies while dual-account UX settles.
    // Mirroring created lookalike events that appeared as duplicates in the UI.
    const result = syncMicrosoftDelta(state, msChanges, { autoMirror: false });
    await executeCalendarOps(
      uid,
      googlePrimary.account,
      googlePrimary.adapters.calendar.google,
      result.ops,
    );
  }

  await getFirestore()
    .doc(`users/${uid}/accounts/${accountId}`)
    .set(
      {
        syncCursors: { mail: mailPage.nextCursor, calendar: calPage.nextCursor },
        ...(provider === "google" ? { gmailHeaderVersion: 1 } : {}),
        ...(provider === "microsoft" ? { microsoftSenderNameVersion: 1 } : {}),
        fullBodySummaryVersion: 4,
        lastSyncAt: new Date().toISOString(),
        status: "connected",
        lastError: null,
      },
      { merge: true },
    );

  return { mail: mailPage.messages.length, events: calPage.events.length };
}

export const syncAccounts = onCall({ region: "europe-west3", cors: true }, async (req) => {
  if (!req.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required");
  const uid = req.auth.uid;
  const db = getFirestore();
  const onlyId = req.data?.accountId ? String(req.data.accountId) : null;
  const snap = await db.collection(`users/${uid}/accounts`).get();
  const accounts: AccountRow[] = snap.docs
    .map((d) => ({ id: d.id, data: d.data() as Record<string, unknown> }))
    .filter((a) => {
      const status = String(a.data.status ?? "");
      return status === "connected" || status === "error" || status === "needs_reauth";
    })
    .filter((a) => !onlyId || a.id === onlyId);

  let googlePrimary: {
    account: AdapterAccount;
    adapters: ReturnType<typeof createGoogleAdapters>;
  } | null = null;
  const googleDoc = accounts.find((a) => a.data.provider === "google" && a.data.paused !== true);
  if (googleDoc?.data.secretRef) {
    const getToken = async () => resolveAccessToken(String(googleDoc.data.secretRef));
    googlePrimary = {
      account: {
        id: googleDoc.id,
        provider: "google",
        email: String(googleDoc.data.email ?? ""),
      },
      adapters: createGoogleAdapters(getToken),
    };
  }

  const results: Array<{
    accountId: string;
    ok: boolean;
    mail?: number;
    events?: number;
    error?: string;
  }> = [];

  for (const acc of accounts) {
    if (acc.data.provider !== "google" && acc.data.provider !== "microsoft") {
      results.push({ accountId: acc.id, ok: true, mail: 0, events: 0 });
      continue;
    }
    try {
      const counts = await syncOneAccount(uid, acc.id, acc.data, googlePrimary);
      results.push({ accountId: acc.id, ok: true, ...counts });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const needsReauth = /invalid_grant|unauthorized|expired|revoked/i.test(msg);
      await db.doc(`users/${uid}/accounts/${acc.id}`).set(
        {
          status: needsReauth ? "needs_reauth" : "error",
          lastError: msg.slice(0, 300),
        },
        { merge: true },
      );
      await db.collection(`users/${uid}/securityLog`).add({
        type: "sync_error",
        at: new Date().toISOString(),
        summary: `Sync failed for ${acc.id}: ${msg.slice(0, 160)}`,
        accountId: acc.id,
      });
      results.push({ accountId: acc.id, ok: false, error: msg });
    }
  }

  return { ok: true, results };
});
