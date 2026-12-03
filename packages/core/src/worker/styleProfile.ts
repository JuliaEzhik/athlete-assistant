/**
 * Style profile at users/{uid}/agentMemory/style (phase h).
 * 3–5 example messages + short rules for LLM drafts / few-shots.
 */

import type { AgentMemoryDoc, AgentMemoryExample, AgentMemoryMap, AgentMemoryRule } from "./agentMemory.ts";
import { emptyAgentMemory } from "./agentMemory.ts";

export type StyleProfile = AgentMemoryDoc & { agent: "style" };

export function emptyStyleProfile(now = new Date()): StyleProfile {
  return { ...emptyAgentMemory("style", now), agent: "style" };
}

export function getStyleProfile(memory: AgentMemoryMap | null | undefined): StyleProfile | null {
  const doc = memory?.style;
  if (!doc) return null;
  return { ...doc, agent: "style" };
}

/** Absorb a draft edit into the style profile (keep last 5 examples + short rules). */
export function absorbEditIntoStyleProfile(input: {
  memory: AgentMemoryMap;
  before: string;
  after: string;
  note?: string;
  now?: Date;
}): AgentMemoryMap {
  const now = input.now ?? new Date();
  const prev = input.memory.style ?? emptyStyleProfile(now);
  const example: AgentMemoryExample = {
    input: input.before.slice(0, 500),
    output: input.after.slice(0, 500),
    note: input.note?.slice(0, 160),
  };
  const examples = [...prev.examples, example].slice(-5);

  let rules = [...prev.rules];
  const note = (input.note ?? "").trim();
  if (note) {
    const text =
      note.length > 100 ? `Prefer draft edits like: ${note.slice(0, 97)}…` : `Prefer: ${note}`;
    if (!rules.some((r) => r.text.toLowerCase() === text.toLowerCase())) {
      const rule: AgentMemoryRule = {
        id: `style_${now.getTime().toString(36)}`,
        text,
        createdAt: now.toISOString(),
      };
      rules = [...rules, rule].slice(-8);
    }
  } else if (input.after.length < input.before.length * 0.85) {
    const text = "Keep draft replies shorter when she edits them down.";
    if (!rules.some((r) => r.text === text)) {
      rules = [
        ...rules,
        { id: `style_short_${now.getTime().toString(36)}`, text, createdAt: now.toISOString() },
      ].slice(-8);
    }
  }

  return {
    ...input.memory,
    style: {
      agent: "style",
      examples,
      rules,
      updatedAt: now.toISOString(),
    },
  };
}

/** Lines for the system / turn context prompt. */
export function styleProfileToPromptLines(style: StyleProfile | null | undefined): string[] {
  if (!style) return ["(none yet)"];
  const lines: string[] = [];
  for (const r of style.rules.slice(0, 5)) {
    lines.push(`- Rule: ${r.text}`);
  }
  for (const ex of style.examples.slice(-3)) {
    lines.push(`- Example: “${clip(ex.input, 70)}” → “${clip(ex.output, 70)}”${ex.note ? ` (${ex.note})` : ""}`);
  }
  return lines.length ? lines : ["(none yet)"];
}

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}
