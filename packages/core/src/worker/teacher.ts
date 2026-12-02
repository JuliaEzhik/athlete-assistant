import type { CorrectionDoc, MemoryDoc, MemoryExample, MemoryRule } from "../model.ts";

export type TeacherStatus = "active" | "sleeping";

export interface TeacherState {
  status: TeacherStatus;
  lastCheckAt: string;
  correctionRatePer100: number;
  weeksBelowThreshold: number;
  /** Threshold: sleep when rate stays below this for several weeks. */
  sleepBelowPer100: number;
  weeksToSleep: number;
}

export interface TeacherRunInput {
  corrections: CorrectionDoc[];
  memory: MemoryDoc;
  now?: Date;
  prev?: TeacherState;
  /** Only process unprocessed corrections unless force. */
  force?: boolean;
}

export interface TeacherRunResult {
  memory: MemoryDoc;
  state: TeacherState;
  newRuleIds: string[];
  processedCorrectionIndexes: number[];
}

const DEFAULT_STATE: TeacherState = {
  status: "active",
  lastCheckAt: new Date(0).toISOString(),
  correctionRatePer100: 100,
  weeksBelowThreshold: 0,
  sleepBelowPer100: 5,
  weeksToSleep: 3,
};

/**
 * Teacher agent: corrections → human-readable rules + examples.
 * Sleeps when correction rate stays low for several weekly checks.
 */
export function runTeacher(input: TeacherRunInput): TeacherRunResult {
  const now = input.now ?? new Date();
  const prev = input.prev ?? { ...DEFAULT_STATE, lastCheckAt: now.toISOString() };
  const pending = input.corrections
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => input.force || !c.processedByTeacher);

  // Weekly check bookkeeping (caller may invoke nightly; we only bump week on Mondays-ish)
  const rate =
    input.corrections.length === 0
      ? 0
      : (pending.length / Math.max(1, input.corrections.length)) * 100;

  let weeksBelow = prev.weeksBelowThreshold;
  if (rate < prev.sleepBelowPer100) weeksBelow += 1;
  else weeksBelow = 0;

  let status: TeacherStatus = prev.status;
  if (weeksBelow >= prev.weeksToSleep) status = "sleeping";
  if (rate >= prev.sleepBelowPer100 * 2) status = "active";

  const state: TeacherState = {
    ...prev,
    status,
    lastCheckAt: now.toISOString(),
    correctionRatePer100: Math.round(rate * 10) / 10,
    weeksBelowThreshold: weeksBelow,
  };

  if (status === "sleeping" && !input.force) {
    return {
      memory: input.memory,
      state,
      newRuleIds: [],
      processedCorrectionIndexes: [],
    };
  }

  const rules = [...input.memory.rules];
  const examples = [...input.memory.examples];
  const newRuleIds: string[] = [];
  const processedCorrectionIndexes: number[] = [];

  for (const { c, i } of pending) {
    processedCorrectionIndexes.push(i);
    const example: MemoryExample = {
      messageId: c.messageId,
      decision: c.to,
      note: c.reason ?? `Moved ${c.from} → ${c.to}`,
    };
    // Upsert example by messageId
    const exIdx = examples.findIndex((e) => e.messageId === c.messageId);
    if (exIdx >= 0) examples[exIdx] = example;
    else examples.push(example);

    const sender = c.features?.sender?.split("@")[1] ?? c.features?.sender;
    const keyword = c.features?.keywords?.[0];
    const ruleText = buildRuleText(c, sender, keyword);
    if (!ruleText) continue;

    const dup = rules.find((r) => r.text.toLowerCase() === ruleText.toLowerCase());
    if (dup) {
      if (!dup.exampleMessageIds.includes(c.messageId)) {
        dup.exampleMessageIds = [...dup.exampleMessageIds, c.messageId].slice(0, 5);
      }
      continue;
    }

    const id = `rule_${now.getTime().toString(36)}_${i}`;
    const rule: MemoryRule = {
      id,
      text: ruleText,
      exampleMessageIds: [c.messageId],
      createdAt: now.toISOString(),
    };
    rules.push(rule);
    newRuleIds.push(id);
  }

  // Keep rules lean
  const pruned = pruneRules(rules);

  return {
    memory: {
      ...input.memory,
      rules: pruned,
      examples: examples.slice(-50),
    },
    state,
    newRuleIds,
    processedCorrectionIndexes,
  };
}

function buildRuleText(c: CorrectionDoc, domain?: string, keyword?: string): string | undefined {
  if (domain && domain.length > 3) {
    return `Emails from ${domain} → ${label(c.to)}`;
  }
  if (keyword && keyword.length > 3) {
    return `${keyword} → ${label(c.to)}`;
  }
  if (c.from !== c.to) {
    return `When tempted to keep as ${label(c.from)}, prefer ${label(c.to)} (learned)`;
  }
  return undefined;
}

function label(b: CorrectionDoc["to"]): string {
  switch (b) {
    case "needs_you":
      return "Needs you";
    case "needs_manager":
      return "Needs manager";
    case "quick_reply":
      return "Quick reply";
    default:
      return "No action";
  }
}

function pruneRules(rules: MemoryRule[]): MemoryRule[] {
  // Drop near-duplicates keeping newest
  const seen = new Set<string>();
  const out: MemoryRule[] = [];
  for (const r of [...rules].reverse()) {
    const key = r.text.toLowerCase().replace(/\s+/g, " ");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out.reverse().slice(-40);
}

export function teacherStatusLabel(state: TeacherState): string {
  if (state.status === "sleeping") {
    return `Learning: sleeping (last check ${state.lastCheckAt.slice(0, 10)})`;
  }
  return `Learning: active (${state.correctionRatePer100}/100 corrections)`;
}
