/**
 * Live Firestore-backed mail/calendar when real OAuth accounts are connected;
 * otherwise falls through to TEMP mock (demo pitch).
 *
 * Keeps the same MockDataApi surface so Inbox / Calendar / Iselle stay unchanged.
 */
import {
  ApprovalGate,
  DEMO_UIDS,
  buildDailyBriefing,
  detectConflicts,
  unifyCalendarEvents,
  type ActionDoc,
  type AgentFeedbackDoc,
  type AgentFeedbackKind,
  type AgentMemoryAgent,
  type AgentMemoryMap,
  type BriefingDoc,
  type CalendarConflict,
  type CorrectionDoc,
  type LessonDoc,
  type MemoryDoc,
  type MessageBucket,
  type NewLessonInput,
  type NormalizedEvent,
  type NormalizedMessage,
  type TeacherState,
  type UnifiedCalendarEvent,
} from "@chief/core";
import {
  addDoc,
  collection,
  doc,
  onSnapshot,
  updateDoc,
  type Firestore,
} from "firebase/firestore";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  getTempMockDataset,
  rescheduleTempEvent,
  type MockDataset,
  type MockInboxItem,
} from "../mock/TEMP_mockSource.ts";
import { callExecuteAction } from "../services/callables.ts";
import { getLocalInboxStore, type InboxSnapshot } from "../services/localStore.ts";
import { useAccounts } from "./AccountsProvider.tsx";
import { useChief } from "./ChiefProvider.tsx";

export interface MockDataApi extends MockDataset {
  inbox: MockInboxItem[];
  corrections: CorrectionDoc[];
  memory: MemoryDoc;
  teacherState: TeacherState | null;
  lastLearnedRule: string | null;
  agentMemory: AgentMemoryMap;
  feedback: AgentFeedbackDoc[];
  lessons: LessonDoc[];
  uid: string;
  live: boolean;
  moveBucket: (messageId: string, to: MessageBucket) => CorrectionDoc | null;
  markMessageRead: (messageId: string) => void;
  runTeacherPass: (force?: boolean) => TeacherState;
  recordFeedback: (input: {
    agent: AgentMemoryAgent;
    input: string;
    output: string;
    correction: string;
    kind: AgentFeedbackKind;
  }) => AgentFeedbackDoc;
  recordLesson: (input: NewLessonInput) => LessonDoc;
  deleteLesson: (id: string) => void;
  recordStyleEdit: (input: { before: string; after: string; note?: string }) => void;
  deleteLearnedRule: (
    opts: { kind: "memory"; ruleId: string } | { kind: "agent"; agent: AgentMemoryAgent; ruleId: string },
  ) => void;
  rescheduleEvent: (
    sourceEventId: string,
    start: string,
    end: string,
    rescheduleNote?: string,
  ) => ReturnType<typeof rescheduleTempEvent>;
  approvalGate: ApprovalGate;
}

const Ctx = createContext<MockDataApi | null>(null);

function messageFromFirestore(id: string, data: Record<string, unknown>): NormalizedMessage {
  return {
    source: (data.source as NormalizedMessage["source"]) ?? "google",
    accountId: String(data.accountId ?? ""),
    sourceMessageId: String(data.sourceMessageId ?? id),
    threadId: String(data.threadId ?? id),
    from: String(data.from ?? "").trim() || "Unknown sender",
    fromName: String(data.fromName ?? "").trim() || undefined,
    to: Array.isArray(data.to) ? data.to.map(String) : [],
    cc: Array.isArray(data.cc) ? data.cc.map(String) : [],
    subject: String(data.subject ?? "").trim() || "(No subject)",
    receivedAt: String(data.receivedAt ?? new Date().toISOString()),
    snippet: String(data.snippet ?? data.summary ?? ""),
    hasAttachments: data.hasAttachments === true,
    labels: Array.isArray(data.labels) ? data.labels.map(String) : [],
    isDeletedAtSource: data.isDeletedAtSource === true,
  };
}

function eventFromFirestore(data: Record<string, unknown>): NormalizedEvent {
  return {
    source: (data.source as NormalizedEvent["source"]) ?? "google",
    accountId: String(data.accountId ?? ""),
    sourceEventId: String(data.sourceEventId ?? ""),
    iCalUID: String(data.iCalUID ?? ""),
    title: String(data.title ?? "Untitled"),
    start: String(data.start ?? ""),
    end: String(data.end ?? ""),
    timeZone: String(data.timeZone ?? "Europe/Berlin"),
    isAllDay: data.isAllDay === true,
    location: data.location ? String(data.location) : undefined,
    onlineMeetingUrl: data.onlineMeetingUrl ? String(data.onlineMeetingUrl) : undefined,
    description: data.description ? String(data.description) : undefined,
    organizer: data.organizer ? String(data.organizer) : undefined,
    attendees: Array.isArray(data.attendees)
      ? data.attendees.map(String)
      : Array.isArray(data.attendeePersonIds)
        ? data.attendeePersonIds.map(String)
        : [],
    status: data.status === "cancelled" ? "cancelled" : "confirmed",
    sequence: Number(data.sequence ?? 0),
    lastModified: String(data.lastModified ?? data.start ?? new Date().toISOString()),
  };
}

function inboxFromLiveMessages(
  messages: Array<{ id: string; data: Record<string, unknown> }>,
): MockInboxItem[] {
  const items: MockInboxItem[] = [];
  for (const { id, data } of messages) {
    if (data.repliedAt) continue;
    if (data.appReadAt) continue;
    const message = messageFromFirestore(id, data);
    const previewText = String(data.preview ?? data.summary ?? "").trim();
    const hasRealContent = [message.snippet, previewText].some(
      (value) => value.trim() && !/^\(?no subject\)?[.!]?$/i.test(value.trim()),
    );
    // Ignore empty/incomplete sync artifacts; they are not useful inbox items.
    if (message.subject.toLowerCase() === "(no subject)" && !hasRealContent) continue;
    if (message.labels.includes("SENT") || message.labels.includes("CATEGORY_PROMOTIONS")) {
      continue;
    }
    const bucket = (data.bucket as MessageBucket) ?? "no_action";
    items.push({
      message,
      bucket,
      summary: previewText || message.snippet || "No summary",
      body: String(data.preview ?? data.snippet ?? ""),
      tags: [] as string[],
      reasons: Array.isArray(data.reasons) ? data.reasons.map(String) : [],
      deadlines: Array.isArray(data.deadlines) ? data.deadlines.map(String) : [],
      priorityScore: Number(data.priorityScore ?? 0),
      modelUsed: data.modelUsed === "cloud" ? "cloud" : "local",
    });
  }
  return items.sort((a, b) => b.message.receivedAt.localeCompare(a.message.receivedAt));
}

function buildLiveDataset(
  _uid: string,
  inbox: MockInboxItem[],
  events: NormalizedEvent[],
): MockDataset {
  const googleEvents = events.filter((e) => e.source === "google");
  const microsoftEvents = events.filter((e) => e.source === "microsoft");
  const unifiedEvents: UnifiedCalendarEvent[] = unifyCalendarEvents({
    googleEvents,
    microsoftEvents,
  });
  const conflicts: CalendarConflict[] = detectConflicts(events);
  const now = new Date();
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  const endOfDay = new Date(now);
  endOfDay.setHours(23, 59, 59, 999);
  // Strictly today's meetings for the Today tab — do not pad with other days
  // (that made live calendars look "doubled" / crowded with wrong times).
  const todayEvents = events.filter((e) => {
    if (e.status === "cancelled") return false;
    const t = new Date(e.start).getTime();
    return t >= startOfDay.getTime() && t <= endOfDay.getTime();
  });
  const topInbox = inbox
    .filter((i) => i.bucket === "needs_you" || i.bucket === "needs_manager")
    .slice(0, 3);
  const eventsById: Record<string, NormalizedEvent> = {};
  for (const e of events) eventsById[e.sourceEventId] = e;

  const briefing: BriefingDoc = buildDailyBriefing({
    date: now,
    now,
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

  const googleMessages = inbox
    .filter((i) => i.message.source === "google")
    .map((i) => i.message);
  const microsoftMessages = inbox
    .filter((i) => i.message.source === "microsoft")
    .map((i) => i.message);

  return {
    seed: {
      meta: {
        athleteId: "live",
        uid: _uid,
        generatedAt: now.toISOString(),
        anchorDate: now.toISOString(),
        fresh: true,
        counts: {
          googleMessages: googleMessages.length,
          microsoftMessages: microsoftMessages.length,
          googleEvents: googleEvents.length,
          microsoftEvents: microsoftEvents.length,
        },
        edgeCases: [],
      },
      googleMessages,
      microsoftMessages,
      googleEvents,
      microsoftEvents,
      bodies: Object.fromEntries(inbox.map((i) => [i.message.sourceMessageId, i.body])),
      expectedBuckets: Object.fromEntries(inbox.map((i) => [i.message.sourceMessageId, i.bucket])),
      tagsByMessageId: {},
      tagsByEventId: {},
      icsByEventId: {},
    },
    inbox,
    events,
    unifiedEvents,
    conflicts,
    waiting: [],
    todayEvents,
    topInbox,
    briefing,
    eventsById,
  };
}

/** Firestore rejects explicit `undefined` field values. */
function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as T;
  }
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = stripUndefinedDeep(v);
    }
    return out as T;
  }
  return value;
}

export function LiveDataProvider({ children }: { children: ReactNode }) {
  const { uid, settings, services, authMode } = useChief();
  const { hasLiveAccounts } = useAccounts();
  const effectiveUid = uid ?? DEMO_UIDS.ava;
  const db = services?.db as Firestore | undefined;
  const app = services?.app;
  const live = Boolean(hasLiveAccounts && authMode === "firebase" && db);

  const gateByUid = useRef(new Map<string, ApprovalGate>());
  const [calTick, setCalTick] = useState(0);
  const [liveMessages, setLiveMessages] = useState<
    Array<{ id: string; data: Record<string, unknown> }>
  >([]);
  const [liveEvents, setLiveEvents] = useState<NormalizedEvent[]>([]);

  // Build approval gate with live executors when connected
  if (!gateByUid.current.has(effectiveUid)) {
    gateByUid.current.set(effectiveUid, new ApprovalGate());
  }

  useEffect(() => {
    if (!live || !app || !db || !uid) {
      // Restore simulated gate for demo
      gateByUid.current.set(effectiveUid, new ApprovalGate());
      return;
    }
    const liveExec = async (action: ActionDoc, actionId: string) => {
      try {
        // Always stamp Google as the calendar target for Iselle creates.
        const payload =
          action.type === "create_event" || action.type === "update_event"
            ? { ...action.payload, provider: "google", calendar: "google" }
            : action.payload;
        // Rules: client may only *create* actions as `proposed`. Skip the client
        // write and pass the full doc to executeAction (Admin SDK persists it).
        const approved = stripUndefinedDeep({
          ...action,
          payload,
          status: "approved" as const,
        });
        const res = await callExecuteAction(app, {
          actionId,
          action: approved,
        });
        return {
          ok: true as const,
          result: { ...(res.result ?? {}), simulated: false },
        };
      } catch (e) {
        const err = e as { message?: string; code?: string; details?: unknown };
        const raw = err?.message ?? (e instanceof Error ? e.message : String(e));
        // Firebase wraps HttpsError as "internal: <message>" or "FirebaseError: ..."
        const cleaned = raw
          .replace(/^FirebaseError:\s*/i, "")
          .replace(/^(internal|failed-precondition|invalid-argument|permission-denied):\s*/i, "")
          .trim();
        return { ok: false as const, error: cleaned || raw };
      }
    };

    gateByUid.current.set(
      effectiveUid,
      new ApprovalGate({
        send_email: liveExec,
        create_event: liveExec,
        update_event: liveExec,
      }),
    );
  }, [live, app, db, uid, effectiveUid]);

  useEffect(() => {
    if (!live || !db || !uid) {
      setLiveMessages([]);
      setLiveEvents([]);
      return;
    }
    const unsubMsg = onSnapshot(collection(db, `users/${uid}/messages`), (snap) => {
      setLiveMessages(snap.docs.map((d) => ({ id: d.id, data: d.data() as Record<string, unknown> })));
    });
    const unsubEv = onSnapshot(collection(db, `users/${uid}/events`), (snap) => {
      setLiveEvents(snap.docs.map((d) => eventFromFirestore(d.data() as Record<string, unknown>)));
    });
    return () => {
      unsubMsg();
      unsubEv();
    };
  }, [live, db, uid]);

  const base = useMemo(() => {
    if (live) {
      const inbox = inboxFromLiveMessages(liveMessages);
      return buildLiveDataset(effectiveUid, inbox, liveEvents);
    }
    const dataset = getTempMockDataset(effectiveUid);
    getLocalInboxStore(effectiveUid).seed(dataset.inbox);
    return dataset;
  }, [live, liveMessages, liveEvents, effectiveUid, calTick]);

  const store = getLocalInboxStore(effectiveUid);

  useEffect(() => {
    if (live) {
      store.seed(base.inbox);
    } else {
      store.seed(base.inbox);
    }
  }, [live, base.inbox, store]);

  const subscribe = useCallback(
    (onStoreChange: () => void) => store.subscribe(onStoreChange),
    [store],
  );
  const getSnapshot = useCallback((): InboxSnapshot => store.getSnapshot(), [store]);
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const moveBucket = useCallback(
    (messageId: string, to: MessageBucket) => {
      const correction = store.moveBucket(messageId, to, {
        rememberDecisions: settings.rememberDecisions,
      });
      if (live && db && uid && correction) {
        const fallbackRow = liveMessages.find(({ data }) => data.sourceMessageId === messageId);
        if (fallbackRow) {
          void updateDoc(doc(db, `users/${uid}/messages/${fallbackRow.id}`), { bucket: to });
          if (settings.rememberDecisions) {
            void addDoc(collection(db, `users/${uid}/corrections`), correction);
          }
        }
      }
      return correction;
    },
    [store, settings.rememberDecisions, live, db, uid, liveMessages],
  );

  const markMessageRead = useCallback((messageId: string) => {
    if (!live || !db || !uid) return;
    const row = liveMessages.find(({ data }) => data.sourceMessageId === messageId);
    if (row) void updateDoc(doc(db, `users/${uid}/messages/${row.id}`), { appReadAt: new Date().toISOString() });
  }, [live, db, uid, liveMessages]);

  const runTeacherPass = useCallback((force?: boolean) => store.runTeacherPass(force), [store]);
  const recordFeedback = useCallback(
    (input: {
      agent: AgentMemoryAgent;
      input: string;
      output: string;
      correction: string;
      kind: AgentFeedbackKind;
    }) => store.recordFeedback(input),
    [store],
  );
  const recordLesson = useCallback((input: NewLessonInput) => store.recordLesson(input), [store]);
  const deleteLesson = useCallback((id: string) => store.deleteLesson(id), [store]);
  const recordStyleEdit = useCallback(
    (input: { before: string; after: string; note?: string }) => store.recordStyleEdit(input),
    [store],
  );
  const deleteLearnedRule = useCallback(
    (
      opts: { kind: "memory"; ruleId: string } | { kind: "agent"; agent: AgentMemoryAgent; ruleId: string },
    ) => store.deleteLearnedRule(opts),
    [store],
  );

  const rescheduleEvent = useCallback(
    (sourceEventId: string, start: string, end: string, rescheduleNote?: string) => {
      if (live) {
        // Optimistic local update; Approve path handles provider write
        setLiveEvents((prev) =>
          prev.map((e) =>
            e.sourceEventId === sourceEventId
              ? { ...e, start, end, ...(rescheduleNote ? { /* keep */ } : {}) }
              : e,
          ),
        );
        setCalTick((n) => n + 1);
        return liveEvents.find((e) => e.sourceEventId === sourceEventId) ?? null;
      }
      const updated = rescheduleTempEvent(effectiveUid, sourceEventId, start, end, rescheduleNote);
      if (updated) setCalTick((n) => n + 1);
      return updated;
    },
    [live, effectiveUid, liveEvents],
  );

  const topInbox = useMemo(
    () =>
      snap.inbox
        .filter((i) => i.bucket === "needs_you" || i.bucket === "needs_manager")
        .slice(0, 3),
    [snap.inbox],
  );

  const value = useMemo<MockDataApi>(
    () => ({
      ...base,
      uid: effectiveUid,
      live,
      inbox: snap.inbox,
      corrections: snap.corrections,
      memory: snap.memory,
      teacherState: snap.teacherState,
      lastLearnedRule: snap.lastLearnedRule,
      agentMemory: snap.agentMemory,
      feedback: snap.feedback,
      lessons: snap.lessons,
      topInbox,
      moveBucket,
      markMessageRead,
      runTeacherPass,
      recordFeedback,
      recordLesson,
      deleteLesson,
      recordStyleEdit,
      deleteLearnedRule,
      rescheduleEvent,
      approvalGate: gateByUid.current.get(effectiveUid)!,
    }),
    [
      base,
      effectiveUid,
      live,
      snap.inbox,
      snap.corrections,
      snap.memory,
      snap.teacherState,
      snap.lastLearnedRule,
      snap.agentMemory,
      snap.feedback,
      snap.lessons,
      topInbox,
      moveBucket,
      markMessageRead,
      runTeacherPass,
      recordFeedback,
      recordLesson,
      deleteLesson,
      recordStyleEdit,
      deleteLearnedRule,
      rescheduleEvent,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useMockData(): MockDataApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useMockData requires LiveDataProvider");
  return ctx;
}

/** @deprecated Use LiveDataProvider — kept as alias for imports. */
export const MockDataProvider = LiveDataProvider;
