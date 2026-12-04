/**
 * TEMP mock Firestore stand-in — same shapes as users/{uid}/messages + corrections + lessons.
 * Subscribe mirrors onSnapshot; one store instance per uid (multi-user isolation).
 * Lessons + feedback + agentMemory persist in localStorage across reloads.
 */
import {
  absorbEditIntoStyleProfile,
  absorbFeedbackIntoAgentMemory,
  createLesson,
  deleteAgentMemoryRule,
  flattenLearnedRules,
  retrieveLessons,
  runTeacher,
  type AgentFeedbackDoc,
  type AgentFeedbackKind,
  type AgentMemoryAgent,
  type AgentMemoryMap,
  type CorrectionDoc,
  type LessonDoc,
  type MemoryDoc,
  type MessageBucket,
  type NewLessonInput,
  type TeacherState,
} from "@chief/core";
import type { MockInboxItem } from "../mock/TEMP_mockSource.ts";

export type LocalStoreListener = () => void;

const EMPTY_MEMORY: MemoryDoc = {
  preferences: [],
  decisions: [],
  rules: [],
  examples: [],
};

export interface InboxSnapshot {
  inbox: MockInboxItem[];
  corrections: CorrectionDoc[];
  memory: MemoryDoc;
  teacherState: TeacherState | null;
  /** Newest rule text from last teacher run (for toast). */
  lastLearnedRule: string | null;
  agentMemory: AgentMemoryMap;
  feedback: AgentFeedbackDoc[];
  lessons: LessonDoc[];
}

type PersistedLearning = {
  lessons: LessonDoc[];
  feedback: AgentFeedbackDoc[];
  agentMemory: AgentMemoryMap;
};

function learningKey(uid: string): string {
  return `chief.learning.${uid}`;
}

function loadLearning(uid: string): PersistedLearning {
  try {
    const raw = localStorage.getItem(learningKey(uid));
    if (!raw) return { lessons: [], feedback: [], agentMemory: {} };
    const parsed = JSON.parse(raw) as Partial<PersistedLearning>;
    return {
      lessons: Array.isArray(parsed.lessons) ? parsed.lessons : [],
      feedback: Array.isArray(parsed.feedback) ? parsed.feedback : [],
      agentMemory: parsed.agentMemory && typeof parsed.agentMemory === "object" ? parsed.agentMemory : {},
    };
  } catch {
    return { lessons: [], feedback: [], agentMemory: {} };
  }
}

function saveLearning(uid: string, data: PersistedLearning): void {
  try {
    localStorage.setItem(
      learningKey(uid),
      JSON.stringify({
        lessons: data.lessons.slice(0, 200),
        feedback: data.feedback.slice(0, 100),
        agentMemory: data.agentMemory,
      }),
    );
  } catch {
    /* quota */
  }
}

function sortInbox(items: MockInboxItem[]): MockInboxItem[] {
  return [...items].sort((a, b) => {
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

export class LocalInboxStore {
  readonly uid: string;
  private byId = new Map<string, MockInboxItem>();
  private corrections: CorrectionDoc[] = [];
  private memory: MemoryDoc = { ...EMPTY_MEMORY, rules: [], examples: [], decisions: [], preferences: [] };
  private teacherState: TeacherState | null = null;
  private lastLearnedRule: string | null = null;
  private agentMemory: AgentMemoryMap = {};
  private feedback: AgentFeedbackDoc[] = [];
  private lessons: LessonDoc[] = [];
  private listeners = new Set<LocalStoreListener>();
  private version = 0;
  /** Stable reference for useSyncExternalStore — rebuild only on emit. */
  private cachedSnapshot: InboxSnapshot = {
    inbox: [],
    corrections: [],
    memory: this.memory,
    teacherState: null,
    lastLearnedRule: null,
    agentMemory: {},
    feedback: [],
    lessons: [],
  };

  constructor(uid: string) {
    this.uid = uid;
    const learned = loadLearning(uid);
    this.lessons = learned.lessons;
    this.feedback = learned.feedback;
    this.agentMemory = learned.agentMemory;
  }

  seed(items: MockInboxItem[]): void {
    this.byId = new Map(items.map((i) => [i.message.sourceMessageId, { ...i }]));
    this.corrections = [];
    this.memory = { preferences: [], decisions: [], rules: [], examples: [] };
    this.teacherState = null;
    this.lastLearnedRule = null;
    // Keep persisted lessons / feedback / agentMemory across seed (demo reload).
    this.emit();
  }

  /** onSnapshot-style subscription. */
  subscribe(listener: LocalStoreListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSnapshot(): InboxSnapshot {
    return this.cachedSnapshot;
  }

  getVersion(): number {
    return this.version;
  }

  moveBucket(
    messageId: string,
    to: MessageBucket,
    opts?: { reason?: string; rememberDecisions?: boolean },
  ): CorrectionDoc | null {
    const item = this.byId.get(messageId);
    if (!item || item.bucket === to) return null;

    const from = item.bucket;
    const remember = opts?.rememberDecisions !== false;
    const correction: CorrectionDoc = {
      messageId,
      from,
      to,
      reason: opts?.reason,
      features: {
        sender: item.message.from,
        keywords: item.tags.slice(0, 5),
        hour: new Date(item.message.receivedAt).getUTCHours(),
      },
      createdAt: new Date().toISOString(),
      processedByTeacher: !remember,
    };

    this.byId.set(messageId, { ...item, bucket: to });
    if (remember) {
      this.corrections = [correction, ...this.corrections];
      this.pushFeedback(
        {
          agent: "mail",
          input: item.message.subject,
          output: from,
          correction: `Moved ${from} → ${to}`,
          kind: "bucket_move",
        },
        false,
      );
      this.applyTeacher(false);
    }
    this.emit();
    return correction;
  }

  recordFeedback(input: {
    agent: AgentMemoryAgent;
    input: string;
    output: string;
    correction: string;
    kind: AgentFeedbackKind;
  }): AgentFeedbackDoc {
    // Chat reject/edit/correction learns immediately for demo; bucket moves batch to 5+.
    const doc = this.pushFeedback(input, input.kind !== "bucket_move");
    this.emit();
    return doc;
  }

  /** Persist a real correction lesson (users/{uid}/lessons). */
  recordLesson(input: NewLessonInput): LessonDoc {
    const doc = createLesson(input);
    this.lessons = [doc, ...this.lessons.filter((l) => l.id !== doc.id)].slice(0, 200);
    this.lastLearnedRule = doc.note ?? doc.utterance;
    this.emit();
    return doc;
  }

  getLessons(): LessonDoc[] {
    return [...this.lessons];
  }

  deleteLesson(id: string): void {
    this.lessons = this.lessons.filter((l) => l.id !== id);
    this.emit();
  }

  retrieveLessonsFor(query: string, limit = 5): LessonDoc[] {
    return retrieveLessons(this.lessons, query, { limit });
  }

  /** Update agentMemory/style from a real draft edit. */
  recordStyleEdit(input: { before: string; after: string; note?: string }): void {
    this.agentMemory = absorbEditIntoStyleProfile({
      memory: this.agentMemory,
      before: input.before,
      after: input.after,
      note: input.note,
    });
    this.emit();
  }

  private pushFeedback(
    input: {
      agent: AgentMemoryAgent;
      input: string;
      output: string;
      correction: string;
      kind: AgentFeedbackKind;
    },
    absorbNow: boolean,
  ): AgentFeedbackDoc {
    const doc: AgentFeedbackDoc = {
      id: `fb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      agent: input.agent,
      input: input.input,
      output: input.output,
      correction: input.correction,
      kind: input.kind,
      createdAt: new Date().toISOString(),
      processedByTeacher: false,
    };
    this.feedback = [doc, ...this.feedback].slice(0, 100);
    if (absorbNow) this.applyAgentTeacher(true);
    return doc;
  }

  deleteLearnedRule(opts: { kind: "memory"; ruleId: string } | { kind: "agent"; agent: AgentMemoryAgent; ruleId: string }): void {
    if (opts.kind === "memory") {
      this.memory = {
        ...this.memory,
        rules: this.memory.rules.filter((r) => r.id !== opts.ruleId),
      };
    } else {
      this.agentMemory = deleteAgentMemoryRule(this.agentMemory, opts.agent, opts.ruleId);
    }
    this.emit();
  }

  /** Manual teacher check from Settings. */
  runTeacherPass(force = false): TeacherState {
    const state = this.applyTeacher(force);
    this.applyAgentTeacher(force);
    this.emit();
    return state;
  }

  private applyTeacher(force: boolean): TeacherState {
    const result = runTeacher({
      corrections: this.corrections,
      memory: this.memory,
      prev: this.teacherState ?? undefined,
      force,
    });
    this.memory = result.memory;
    this.teacherState = result.state;
    if (result.processedCorrectionIndexes.length) {
      this.corrections = this.corrections.map((c, i) =>
        result.processedCorrectionIndexes.includes(i) ? { ...c, processedByTeacher: true } : c,
      );
    }
    const newestId = result.newRuleIds[result.newRuleIds.length - 1];
    this.lastLearnedRule = newestId
      ? (this.memory.rules.find((r) => r.id === newestId)?.text ?? null)
      : this.lastLearnedRule;
    return result.state;
  }

  private applyAgentTeacher(force: boolean): void {
    const result = absorbFeedbackIntoAgentMemory({
      feedback: this.feedback,
      memory: this.agentMemory,
      force,
      threshold: force ? 1 : 5,
    });
    this.agentMemory = result.memory;
    this.feedback = result.feedback;
    if (result.newRuleIds.length) {
      const flat = flattenLearnedRules(this.agentMemory);
      const newest = flat.find((r) => result.newRuleIds.includes(r.rule.id));
      if (newest) this.lastLearnedRule = newest.rule.text;
    }
  }

  private rebuildSnapshot(): void {
    this.cachedSnapshot = {
      inbox: sortInbox([...this.byId.values()]),
      corrections: [...this.corrections],
      memory: {
        preferences: [...this.memory.preferences],
        decisions: [...this.memory.decisions],
        rules: [...this.memory.rules],
        examples: [...this.memory.examples],
      },
      teacherState: this.teacherState,
      lastLearnedRule: this.lastLearnedRule,
      agentMemory: { ...this.agentMemory },
      feedback: [...this.feedback],
      lessons: [...this.lessons],
    };
  }

  private emit(): void {
    this.version += 1;
    this.rebuildSnapshot();
    saveLearning(this.uid, {
      lessons: this.lessons,
      feedback: this.feedback,
      agentMemory: this.agentMemory,
    });
    for (const l of this.listeners) l();
  }
}

const stores = new Map<string, LocalInboxStore>();

export function getLocalInboxStore(uid: string): LocalInboxStore {
  let s = stores.get(uid);
  if (!s) {
    s = new LocalInboxStore(uid);
    stores.set(uid, s);
  }
  return s;
}

export function resetLocalInboxStore(uid?: string): void {
  if (uid) stores.delete(uid);
  else stores.clear();
}
