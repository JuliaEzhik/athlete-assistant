/**
 * TEMP_MOCK_SOURCE — delete with packages/ui/src/mock/TEMP_mockSource.ts
 * when real adapters feed Firestore via onSnapshot.
 * Scoped per authenticated / demo uid.
 */
import {
  ApprovalGate,
  DEMO_UIDS,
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
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { getTempMockDataset, type MockDataset, type MockInboxItem } from "../mock/TEMP_mockSource.ts";
import { getLocalInboxStore, type InboxSnapshot } from "../services/localStore.ts";
import { useChief } from "./ChiefProvider.tsx";

export interface MockDataApi extends MockDataset {
  inbox: MockInboxItem[];
  corrections: CorrectionDoc[];
  memory: MemoryDoc;
  teacherState: TeacherState | null;
  lastLearnedRule: string | null;
  uid: string;
  moveBucket: (messageId: string, to: MessageBucket) => CorrectionDoc | null;
  runTeacherPass: (force?: boolean) => TeacherState;
  approvalGate: ApprovalGate;
}

const Ctx = createContext<MockDataApi | null>(null);

export function MockDataProvider({ children }: { children: ReactNode }) {
  const { uid, settings } = useChief();
  const effectiveUid = uid ?? DEMO_UIDS.ava;
  const gateByUid = useRef(new Map<string, ApprovalGate>());

  if (!gateByUid.current.has(effectiveUid)) {
    gateByUid.current.set(effectiveUid, new ApprovalGate());
  }

  const base = useMemo(() => {
    const dataset = getTempMockDataset(effectiveUid);
    getLocalInboxStore(effectiveUid).seed(dataset.inbox);
    return dataset;
  }, [effectiveUid]);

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
      topInbox,
      moveBucket,
      runTeacherPass,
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
      topInbox,
      moveBucket,
      runTeacherPass,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useMockData(): MockDataApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useMockData requires MockDataProvider (TEMP mock)");
  return ctx;
}
