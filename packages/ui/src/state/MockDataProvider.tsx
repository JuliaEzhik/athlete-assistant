/**
 * TEMP_MOCK_SOURCE — delete with packages/ui/src/mock/TEMP_mockSource.ts
 * when real adapters feed Firestore via onSnapshot.
 * Scoped per authenticated / demo uid.
 */
import {
  ApprovalGate,
  DEMO_UIDS,
  type AgentFeedbackDoc,
  type AgentFeedbackKind,
  type LessonDoc,
  type NewLessonInput,
  type AgentMemoryAgent,
  type AgentMemoryMap,
  type CorrectionDoc,
  type MemoryDoc,
  type MessageBucket,
  type TeacherState,
} from "@chief/core";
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
import { getLocalInboxStore, type InboxSnapshot } from "../services/localStore.ts";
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
  moveBucket: (messageId: string, to: MessageBucket) => CorrectionDoc | null;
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
  /** Apply a new start/end on a TEMP mock calendar event and refresh derived views. */
  rescheduleEvent: (
    sourceEventId: string,
    start: string,
    end: string,
    rescheduleNote?: string,
  ) => ReturnType<typeof rescheduleTempEvent>;
  approvalGate: ApprovalGate;
}

const Ctx = createContext<MockDataApi | null>(null);

export function MockDataProvider({ children }: { children: ReactNode }) {
  const { uid, settings } = useChief();
  const effectiveUid = uid ?? DEMO_UIDS.ava;
  const gateByUid = useRef(new Map<string, ApprovalGate>());
  const [calTick, setCalTick] = useState(0);

  if (!gateByUid.current.has(effectiveUid)) {
    gateByUid.current.set(effectiveUid, new ApprovalGate());
  }

  const base = useMemo(() => {
    const dataset = getTempMockDataset(effectiveUid);
    getLocalInboxStore(effectiveUid).seed(dataset.inbox);
    return dataset;
  }, [effectiveUid, calTick]);

  const store = getLocalInboxStore(effectiveUid);

  const subscribe = useCallback(
    (onStoreChange: () => void) => store.subscribe(onStoreChange),
    [store],
  );
  const getSnapshot = useCallback((): InboxSnapshot => store.getSnapshot(), [store]);

  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const moveBucket = useCallback(
    (messageId: string, to: MessageBucket) =>
      store.moveBucket(messageId, to, { rememberDecisions: settings.rememberDecisions }),
    [store, settings.rememberDecisions],
  );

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

  const recordLesson = useCallback(
    (input: NewLessonInput) => store.recordLesson(input),
    [store],
  );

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
      const updated = rescheduleTempEvent(effectiveUid, sourceEventId, start, end, rescheduleNote);
      if (updated) setCalTick((n) => n + 1);
      return updated;
    },
    [effectiveUid],
  );

  // Re-seed when uid changes after mount
  useEffect(() => {
    getLocalInboxStore(effectiveUid).seed(base.inbox);
  }, [effectiveUid, base.inbox]);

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
  if (!ctx) throw new Error("useMockData requires MockDataProvider (TEMP mock)");
  return ctx;
}
