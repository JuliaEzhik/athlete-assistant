import type { SpecialistId } from "../agents/types.ts";

/** Includes `style` for users/{uid}/agentMemory/style (phase h). */
export type AgentMemoryAgent = SpecialistId | "iselle" | "style";

export interface AgentMemoryRule {
  id: string;
  text: string;
  createdAt: string;
  /** Feedback ids that produced this rule. */
  sourceFeedbackIds?: string[];
}

export interface AgentMemoryExample {
  input: string;
  output: string;
  note?: string;
}

/** users/{uid}/agentMemory/{agent} */
export interface AgentMemoryDoc {
  agent: AgentMemoryAgent;
  rules: AgentMemoryRule[];
  examples: AgentMemoryExample[];
  updatedAt: string;
}

export type AgentFeedbackKind =
  | "reject"
  | "edit"
  | "chat_correction"
  | "bucket_move"
  | "slot_reject";

/** users/{uid}/feedback/{id} */
export interface AgentFeedbackDoc {
  id: string;
  agent: AgentMemoryAgent;
  input: string;
  output: string;
  correction: string;
  kind: AgentFeedbackKind;
  createdAt: string;
  processedByTeacher: boolean;
}

export type AgentMemoryMap = Partial<Record<AgentMemoryAgent, AgentMemoryDoc>>;

export function emptyAgentMemory(agent: AgentMemoryAgent, now = new Date()): AgentMemoryDoc {
  return { agent, rules: [], examples: [], updatedAt: now.toISOString() };
}

/**
 * Turn raw feedback into a short specialist rule.
 * Deterministic for demos / unit tests.
 */
export function feedbackToRuleText(f: AgentFeedbackDoc): string | undefined {
  const c = f.correction.trim();
  if (!c) return undefined;
  if (/afternoon|arvo|nachmittag/i.test(c)) {
    return "Prefer afternoon slots when proposing times.";
  }
  if (/morning|vormittag|am\b/i.test(c)) {
    return "Prefer morning slots when proposing times.";
  }
  if (/short|kürzer|brief/i.test(c)) {
    return "Keep draft replies short and direct.";
  }
  if (/no,? i meant|meant|not that|wrong/i.test(c)) {
    return `When unsure, clarify: ${c.slice(0, 80)}`;
  }
  if (f.kind === "reject" || f.kind === "slot_reject") {
    return `Avoid repeating rejected proposals: ${c.slice(0, 100)}`;
  }
  if (f.kind === "edit") {
    return `Honor edits like: ${c.slice(0, 100)}`;
  }
  return c.length > 120 ? `${c.slice(0, 117)}…` : c;
}

/**
 * Absorb unprocessed feedback into per-agent memory (Teacher background step).
 * After ≥5 new items (or force), writes rules then marks feedback processed.
 */
export function absorbFeedbackIntoAgentMemory(input: {
  feedback: AgentFeedbackDoc[];
  memory: AgentMemoryMap;
  now?: Date;
  /** Process even if fewer than threshold. */
  force?: boolean;
  threshold?: number;
}): {
  memory: AgentMemoryMap;
  feedback: AgentFeedbackDoc[];
  newRuleIds: string[];
  processedFeedbackIds: string[];
} {
  const now = input.now ?? new Date();
  const threshold = input.threshold ?? 5;
  const pending = input.feedback.filter((f) => !f.processedByTeacher);
  if (pending.length === 0) {
    return {
      memory: input.memory,
      feedback: input.feedback,
      newRuleIds: [],
      processedFeedbackIds: [],
    };
  }
  if (!input.force && pending.length < threshold) {
    return {
      memory: { ...input.memory },
      feedback: input.feedback,
      newRuleIds: [],
      processedFeedbackIds: [],
    };
  }

  const memory: AgentMemoryMap = { ...input.memory };
  const newRuleIds: string[] = [];
  const processedFeedbackIds: string[] = [];

  for (const f of pending) {
    processedFeedbackIds.push(f.id);
    const ruleText = feedbackToRuleText(f);
    const doc = memory[f.agent] ?? emptyAgentMemory(f.agent, now);
    const examples = [
      ...doc.examples,
      { input: f.input, output: f.output, note: f.correction },
    ].slice(-20);

    let rules = [...doc.rules];
    if (ruleText) {
      const dup = rules.find((r) => r.text.toLowerCase() === ruleText.toLowerCase());
      if (dup) {
        dup.sourceFeedbackIds = [...new Set([...(dup.sourceFeedbackIds ?? []), f.id])].slice(0, 8);
      } else {
        const id = `amrule_${now.getTime().toString(36)}_${f.id.slice(-4)}`;
        rules.push({
          id,
          text: ruleText,
          createdAt: now.toISOString(),
          sourceFeedbackIds: [f.id],
        });
        newRuleIds.push(id);
      }
    }
    rules = rules.slice(-40);
    memory[f.agent] = {
      agent: f.agent,
      rules,
      examples,
      updatedAt: now.toISOString(),
    };
  }

  const feedback = input.feedback.map((f) =>
    processedFeedbackIds.includes(f.id) ? { ...f, processedByTeacher: true } : f,
  );

  return { memory, feedback, newRuleIds, processedFeedbackIds };
}

/** Append learned hints so specialist replies visibly change after Teacher runs. */
export function applyAgentMemoryToReply(
  agent: AgentMemoryAgent,
  text: string,
  memory?: AgentMemoryMap | null,
): string {
  const rules = memory?.[agent]?.rules ?? [];
  if (rules.length === 0) return text;
  const preferAfternoon = rules.some((r) => /afternoon/i.test(r.text));
  const preferMorning = rules.some((r) => /morning/i.test(r.text));
  const preferShort = rules.some((r) => /short/i.test(r.text));

  let next = text;
  if (preferAfternoon && /morning|09:|10:|11:/i.test(text) && !/prefer afternoon/i.test(text)) {
    next = `${next}\n\nPreferring afternoon windows (Iselle learned).`;
  }
  if (preferMorning && /afternoon|14:|15:|16:/i.test(text) && !/prefer morning/i.test(text)) {
    next = `${next}\n\nPreferring morning windows (Iselle learned).`;
  }
  if (preferShort && next.length > 280) {
    next = `${next.slice(0, 240).trim()}…\n\n(Kept shorter — Iselle learned.)`;
  }

  const latest = rules[rules.length - 1];
  if (latest && !next.includes("Iselle learned")) {
    next = `${next}\n\nIselle learned: ${latest.text}`;
  }
  return next;
}

export function deleteAgentMemoryRule(
  memory: AgentMemoryMap,
  agent: AgentMemoryAgent,
  ruleId: string,
): AgentMemoryMap {
  const doc = memory[agent];
  if (!doc) return memory;
  return {
    ...memory,
    [agent]: {
      ...doc,
      rules: doc.rules.filter((r) => r.id !== ruleId),
      updatedAt: new Date().toISOString(),
    },
  };
}

export function flattenLearnedRules(
  memory: AgentMemoryMap,
): Array<{ agent: AgentMemoryAgent; rule: AgentMemoryRule }> {
  const out: Array<{ agent: AgentMemoryAgent; rule: AgentMemoryRule }> = [];
  for (const agent of Object.keys(memory) as AgentMemoryAgent[]) {
    for (const rule of memory[agent]?.rules ?? []) {
      out.push({ agent, rule });
    }
  }
  return out.sort((a, b) => b.rule.createdAt.localeCompare(a.rule.createdAt));
}
