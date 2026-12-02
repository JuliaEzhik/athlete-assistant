import type { ToolName } from "./registry.ts";

export interface IntentLogEntry {
  at: string;
  userText: string;
  tool: ToolName | null;
  args?: Record<string, unknown>;
  source: "llm" | "regex" | "clarify";
  /** User later corrected routing (teacher few-shot signal). */
  corrected?: boolean;
  expectedTool?: ToolName;
  clarifyQuestion?: string;
}

const log: IntentLogEntry[] = [];
const listeners = new Set<(e: IntentLogEntry) => void>();

export function logIntentRoute(entry: Omit<IntentLogEntry, "at"> & { at?: string }): IntentLogEntry {
  const full: IntentLogEntry = {
    ...entry,
    at: entry.at ?? new Date().toISOString(),
  };
  log.unshift(full);
  if (log.length > 200) log.length = 200;
  for (const l of listeners) l(full);
  return full;
}

/** Mark the latest matching route as corrected (feeds teacher few-shots). */
export function markIntentCorrected(userText: string, expectedTool: ToolName): IntentLogEntry | null {
  const hit = log.find((e) => e.userText === userText && !e.corrected);
  if (!hit) return null;
  hit.corrected = true;
  hit.expectedTool = expectedTool;
  for (const l of listeners) l(hit);
  return hit;
}

export function getIntentLog(): IntentLogEntry[] {
  return [...log];
}

export function clearIntentLog(): void {
  log.length = 0;
}

export function onIntentLog(listener: (e: IntentLogEntry) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Few-shot lines for the system prompt from corrected misroutes. */
export function fewShotFromIntentLog(limit = 8): string[] {
  return log
    .filter((e) => e.corrected && e.expectedTool)
    .slice(0, limit)
    .map(
      (e) =>
        `User said “${e.userText}” → use tool ${e.expectedTool} (was wrongly ${e.tool ?? "none"}).`,
    );
}
