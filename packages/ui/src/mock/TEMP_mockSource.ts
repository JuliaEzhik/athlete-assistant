/**
 * TEMPORARY mock source — same shapes adapters will return later.
 *
 * DELETE THIS FILE (and MockDataProvider usage) when real Google / Microsoft
 * adapters are wired. Search the repo for: TEMP_MOCK_SOURCE
 *
 * Data is generated from packages/core seed (Ava Lindgren fixtures).
 */

import {
  buildDailyBriefing,
  DEMO_UIDS,
  detectConflicts,
  generateManagerSandboxSeed,
  generateSeed,
  triageMessageSync,
  unifyCalendarEvents,
  type BriefingDoc,
  type CalendarConflict,
  type MessageBucket,
  type NormalizedEvent,
  type NormalizedMessage,
  type SeedBundle,
  type UnifiedCalendarEvent,
} from "@chief/core";

export const TEMP_MOCK_SOURCE = true;

export interface MockInboxItem {
  message: NormalizedMessage;
  bucket: MessageBucket;
  summary: string;
  body: string;
  tags: string[];
  reasons: string[];
  deadlines: string[];
  priorityScore: number;
  /** Hybrid routing badge — local vs cloud. */
  modelUsed: "local" | "cloud";
}

export interface MockWaitingItem {
  threadId: string;
  subject: string;
  person: string;
  sentAt: string;
  status: "waiting" | "answered";
  answerSummary?: string;
  messageId: string;
}

export interface MockDataset {
  seed: SeedBundle;
  inbox: MockInboxItem[];
  /** Raw union (pre-dedupe) — used for conflict math / debugging */
  events: NormalizedEvent[];
  /** Deduplicated events for the Calendar grid (Firestore-shaped display model) */
  unifiedEvents: UnifiedCalendarEvent[];
  conflicts: CalendarConflict[];
  waiting: MockWaitingItem[];
  todayEvents: NormalizedEvent[];
  topInbox: MockInboxItem[];
  briefing: BriefingDoc;
  /** Lookup for meeting briefs (attendees live on raw events). */
  eventsById: Record<string, NormalizedEvent>;
}

function summaryFromBody(body: string, snippet: string): string {
  const parts = (body || snippet || "")
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?…])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 12 && !/^(hi|hello|liebe|hallo|dear)\b/i.test(s));
  if (parts.length) return parts.slice(0, 3).join(" ").slice(0, 420);
  return snippet || "No summary";
}

function buildInbox(seed: SeedBundle): MockInboxItem[] {
  const all = [...seed.googleMessages, ...seed.microsoftMessages];
  return all
    .filter((m) => !m.labels.includes("SENT") && !m.labels.includes("CATEGORY_PROMOTIONS"))
    .map((message) => {
      const body = seed.bodies[message.sourceMessageId] ?? message.snippet;
      // Worker agent v1 (local hybrid) — not the labelled expectedBuckets cheat sheet
      const triage = triageMessageSync({ message, body });
      return {
        message,
        bucket: triage.bucket,
        summary: triage.summary || summaryFromBody(body, message.snippet),
        body,
        tags: seed.tagsByMessageId[message.sourceMessageId] ?? [],
        reasons: triage.reasons,
        deadlines: triage.deadlines,
        priorityScore: triage.priorityScore,
        modelUsed: (triage.meta.modelUsed === "cloud" ? "cloud" : "local") as "local" | "cloud",
      };
    })
    .sort((a, b) => {
      const pri = bucketPriority(b.bucket) - bucketPriority(a.bucket);
      if (pri !== 0) return pri;
      return b.message.receivedAt.localeCompare(a.message.receivedAt);
    });
}

function bucketPriority(b: MessageBucket): number {
  switch (b) {
    case "needs_you":
      return 4;
    case "needs_manager":
      return 3;
    case "quick_reply":
      return 2;
    default:
      return 1;
  }
}

function buildWaiting(seed: SeedBundle, inbox: MockInboxItem[]): MockWaitingItem[] {
  const outbound = seed.googleMessages.find((m) => m.sourceMessageId === "g_msg_followup_out");
  const reply = seed.googleMessages.find((m) => m.sourceMessageId === "g_msg_followup_reply");
  const items: MockWaitingItem[] = [];
  if (outbound) {
    items.push({
      threadId: outbound.threadId,
      subject: outbound.subject,
      person: "Elena Krüger",
      sentAt: outbound.receivedAt,
      status: reply ? "answered" : "waiting",
      answerSummary: reply
        ? summaryFromBody(seed.bodies[reply.sourceMessageId] ?? "", reply.snippet)
        : undefined,
      messageId: outbound.sourceMessageId,
    });
  }
  // A second waiting card for demo variety (sponsor)
  const sponsor = inbox.find((i) => i.message.sourceMessageId === "g_msg_deadline_hidden");
  if (sponsor) {
    items.push({
      threadId: sponsor.message.threadId,
      subject: "Awaiting your ApexWear yes/no",
      person: "Tom Berger",
      sentAt: new Date(Date.now() - 4 * 86400_000).toISOString(),
      status: "waiting",
      messageId: sponsor.message.sourceMessageId,
    });
  }
  return items;
}

function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function endOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x;
}

/**
 * In-memory mock dataset scoped to one uid.
 * Pitch demo uses Ava; any Firebase uid still gets an isolated seed under that uid.
 */
export function loadTempMockDataset(uid: string = DEMO_UIDS.ava, anchor: Date = new Date()): MockDataset {
  const seed =
    uid === DEMO_UIDS.markus
      ? generateManagerSandboxSeed({ anchor, fresh: true, uid })
      : generateSeed({
          anchor,
          fresh: true,
          uid,
          athleteId: uid === DEMO_UIDS.ava ? "ava-lindgren" : `athlete-${uid.slice(0, 24)}`,
        });
  const inbox = buildInbox(seed);
  const events = [...seed.googleEvents, ...seed.microsoftEvents].sort((a, b) =>
    a.start.localeCompare(b.start),
  );
  const unifiedEvents = unifyCalendarEvents({
    googleEvents: seed.googleEvents,
    microsoftEvents: seed.microsoftEvents,
  });
  const conflicts = detectConflicts(events);
  const waiting = buildWaiting(seed, inbox);

  const today0 = startOfDay(anchor).getTime();
  const today1 = endOfDay(anchor).getTime();
  // Show a useful window: today ± looking ahead a few days if today is sparse
  let todayEvents = events.filter((e) => {
    const t = new Date(e.start).getTime();
    return t >= today0 && t <= today1 + 3 * 86400_000 && e.status !== "cancelled";
  });
  if (todayEvents.length < 3) {
    todayEvents = events.filter((e) => e.status !== "cancelled").slice(0, 8);
  }

  const topInbox = inbox
    .filter((i) => i.bucket === "needs_you" || i.bucket === "needs_manager")
    .slice(0, 3);

  const briefing = buildDailyBriefing({
    date: anchor,
    events,
    conflicts,
    inbox: inbox.map((i) => ({
      messageId: i.message.sourceMessageId,
      bucket: i.bucket,
      summary: i.summary,
      deadlines: i.deadlines,
      subject: i.message.subject,
      from: i.message.from,
      receivedAt: i.message.receivedAt,
    })),
  });

  const eventsById = Object.fromEntries(events.map((e) => [e.sourceEventId, e]));

  return {
    seed,
    inbox,
    events,
    unifiedEvents,
    conflicts,
    waiting,
    todayEvents,
    topInbox,
    briefing,
    eventsById,
  };
}

const cachedByUid = new Map<string, MockDataset>();

export function getTempMockDataset(uid: string = DEMO_UIDS.ava): MockDataset {
  let hit = cachedByUid.get(uid);
  if (!hit) {
    hit = loadTempMockDataset(uid, new Date());
    cachedByUid.set(uid, hit);
  }
  return hit;
}

function refreshDerived(ds: MockDataset, anchor: Date = new Date()): void {
  ds.events.sort((a, b) => a.start.localeCompare(b.start));
  ds.unifiedEvents = unifyCalendarEvents({
    googleEvents: ds.seed.googleEvents,
    microsoftEvents: ds.seed.microsoftEvents,
  });
  ds.conflicts = detectConflicts(ds.events);
  ds.eventsById = Object.fromEntries(ds.events.map((e) => [e.sourceEventId, e]));

  const today0 = startOfDay(anchor).getTime();
  const today1 = endOfDay(anchor).getTime();
  let todayEvents = ds.events.filter((e) => {
    const t = new Date(e.start).getTime();
    return t >= today0 && t <= today1 + 3 * 86400_000 && e.status !== "cancelled";
  });
  if (todayEvents.length < 3) {
    todayEvents = ds.events.filter((e) => e.status !== "cancelled").slice(0, 8);
  }
  ds.todayEvents = todayEvents;

  ds.briefing = buildDailyBriefing({
    date: anchor,
    events: ds.events,
    conflicts: ds.conflicts,
    inbox: ds.inbox.map((i) => ({
      messageId: i.message.sourceMessageId,
      bucket: i.bucket,
      summary: i.summary,
      deadlines: i.deadlines,
      subject: i.message.subject,
      from: i.message.from,
      receivedAt: i.message.receivedAt,
    })),
  });
}

/** Move an event in the TEMP mock calendar (mutates cache; same object refs as seed). */
export function rescheduleTempEvent(
  uid: string,
  sourceEventId: string,
  start: string,
  end: string,
  rescheduleNoteText?: string,
): NormalizedEvent | null {
  const ds = getTempMockDataset(uid);
  const evt = ds.events.find((e) => e.sourceEventId === sourceEventId);
  if (!evt) return null;
  evt.start = start;
  evt.end = end;
  evt.sequence += 1;
  evt.lastModified = new Date().toISOString();
  if (rescheduleNoteText) {
    (evt as NormalizedEvent & { rescheduleNote?: string }).rescheduleNote = rescheduleNoteText;
  }
  refreshDerived(ds);
  return evt;
}

/** Test helper / hot reload */
export function resetTempMockDataset(uid?: string): void {
  if (uid) cachedByUid.delete(uid);
  else cachedByUid.clear();
}
