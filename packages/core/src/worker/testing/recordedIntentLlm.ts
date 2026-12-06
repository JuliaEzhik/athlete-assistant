/**
 * Deterministic IntentLlm for CI: hash prompt+history+user+tools → replay JSON.
 * RECORD=1 writes recordings via liveLlm or synthesize (no Gemini key needed).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { IntentLlm, IntentLlmDecision } from "../tools/intentRouter.ts";

const DEFAULT_RECORDINGS_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "__recordings__",
);

export type RouteInput = Parameters<IntentLlm["route"]>[0];
export type WriteReplyInput = NonNullable<IntentLlm["writeReply"]> extends (
  input: infer I,
) => unknown
  ? I
  : never;
export type ComposeInput = NonNullable<IntentLlm["compose"]> extends (
  input: infer I,
) => unknown
  ? I
  : never;

export type RecordingPayload = {
  kind: "route" | "writeReply" | "compose";
  hash: string;
  decision: IntentLlmDecision | { kind: "text"; text: string } | { kind: "json"; json: unknown } | { kind: "failed"; error: string };
  meta?: {
    userText?: string;
    toolNames?: string[];
  };
};

export type CreateRecordedIntentLlmOpts = {
  recordingsDir?: string;
  /** Default: process.env.RECORD === "1" */
  record?: boolean;
  liveLlm?: IntentLlm | null;
  /**
   * When RECORD=1 and no live LLM is available, synthesize a decision so CI
   * can bootstrap recordings without GEMINI_API_KEY.
   */
  synthesize?: (input: RouteInput) => IntentLlmDecision;
};

/** Drop volatile prompt lines so hashes stay stable across clock/calendar churn. */
export function stripVolatilePrompt(systemPrompt: string): string {
  let s = systemPrompt;

  // Drop upcoming-events block (ids/times change as the clock moves).
  s = s.replace(
    /## Upcoming events \(next 14 days\)[\s\S]*?(?=\n## |\n*$)/g,
    "## Upcoming events (next 14 days)\n<EVENTS>\n",
  );

  // Date table rows: keep header, replace dated lines.
  s = s.replace(
    /(Date table[^\n]*:\n)([\s\S]*?)(?=\n## |\n\n|$)/i,
    (_m, header: string) => `${header}<DATE_TABLE>\n`,
  );

  // ISO timestamps (with optional fractional seconds / Z / offset).
  s = s.replace(
    /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g,
    "<ISO>",
  );

  // Calendar dates.
  s = s.replace(/\b\d{4}-\d{2}-\d{2}\b/g, "<DATE>");

  // "Today's date: …" / "now …" style clock lines.
  s = s.replace(/^.*\bToday'?s date\b.*$/gim, "<TODAY>");
  s = s.replace(/^.*\b(?:current time|wall clock|now is|as of now)\b.*$/gim, "<NOW>");
  // Inline " now " / "now:" tokens that are not part of natural language "know".
  s = s.replace(/\bnow:\s*[^\n]+/gi, "now: <NOW>");

  return s.replace(/\n{3,}/g, "\n\n").trim();
}

export function recordingHash(parts: {
  systemPrompt: string;
  historyTexts?: string[];
  userText: string;
  toolNames?: string[];
  /** Distinguishes route / writeReply / compose recordings. */
  channel?: "route" | "writeReply" | "compose";
}): string {
  const stripped = stripVolatilePrompt(parts.systemPrompt ?? "");
  const history = (parts.historyTexts ?? []).join("\n---\n");
  const tools = [...(parts.toolNames ?? [])].sort().join(",");
  const channel = parts.channel ?? "route";
  const payload = [channel, stripped, history, parts.userText ?? "", tools].join(
    "\n||\n",
  );
  return createHash("sha256").update(payload, "utf8").digest("hex").slice(0, 32);
}

function recordingPath(dir: string, hash: string): string {
  return join(dir, `${hash}.json`);
}

function ensureDir(dir: string): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function loadRecording(dir: string, hash: string): RecordingPayload | null {
  const path = recordingPath(dir, hash);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as RecordingPayload;
  } catch (err) {
    throw new Error(
      `Corrupt recording ${path}: ${err instanceof Error ? err.message : String(err)}. Delete it and re-record with RECORD=1.`,
    );
  }
}

function saveRecording(dir: string, payload: RecordingPayload): void {
  ensureDir(dir);
  writeFileSync(recordingPath(dir, payload.hash), JSON.stringify(payload, null, 2), "utf8");
}

function missingRecordingError(hash: string, dir: string, userText: string): Error {
  return new Error(
    `Missing IntentLlm recording ${hash} for "${userText.slice(0, 80)}" in ${dir}. ` +
      `Re-record with RECORD=1 (live Gemini or synthesize bootstrap).`,
  );
}

function toolNamesFrom(
  tools: RouteInput["tools"] | undefined,
): string[] {
  return (tools ?? []).map((t) => t.name).filter(Boolean);
}

function historyTexts(
  history: Array<{ role: string; text: string }> | undefined,
): string[] {
  return (history ?? []).map((h) => `${h.role}:${h.text}`);
}

/**
 * IntentLlm that replays committed JSON under `__recordings__/`, or records
 * via liveLlm / synthesize when RECORD=1.
 */
export function createRecordedIntentLlm(
  opts: CreateRecordedIntentLlmOpts = {},
): IntentLlm {
  const recordingsDir = opts.recordingsDir ?? DEFAULT_RECORDINGS_DIR;
  const record =
    opts.record ??
    (process.env.RECORD === "1" || process.env.RECORD === "true");
  const liveLlm = opts.liveLlm ?? null;
  const synthesize = opts.synthesize;

  const llm: IntentLlm = {
    async route(input) {
      const tools = toolNamesFrom(input.tools);
      const hash = recordingHash({
        systemPrompt: input.systemPrompt,
        historyTexts: historyTexts(input.history),
        userText: input.userText,
        toolNames: tools,
        channel: "route",
      });

      const existing = loadRecording(recordingsDir, hash);
      if (existing && !record) {
        return existing.decision as IntentLlmDecision;
      }
      if (existing && record) {
        // Allow overwrite when explicitly recording.
      } else if (!record) {
        throw missingRecordingError(hash, recordingsDir, input.userText);
      }

      let decision: IntentLlmDecision;
      if (liveLlm) {
        decision = await liveLlm.route(input);
      } else if (synthesize) {
        decision = synthesize(input);
      } else if (existing) {
        return existing.decision as IntentLlmDecision;
      } else {
        throw new Error(
          `RECORD=1 but no liveLlm or synthesize provided for "${input.userText.slice(0, 80)}". ` +
            `Pass opts.liveLlm or opts.synthesize to bootstrap recordings.`,
        );
      }

      saveRecording(recordingsDir, {
        kind: "route",
        hash,
        decision,
        meta: { userText: input.userText, toolNames: tools },
      });
      return decision;
    },

    async writeReply(input) {
      const hash = recordingHash({
        systemPrompt: input.systemPrompt,
        historyTexts: historyTexts(input.history),
        userText: input.userText + "\n" + input.toolResultsMessage,
        toolNames: input.facts.map((f) => f.name),
        channel: "writeReply",
      });

      const existing = loadRecording(recordingsDir, hash);
      if (existing && !record) {
        const d = existing.decision;
        if (d.kind === "text" || d.kind === "failed") return d;
        return { kind: "failed", error: "unexpected recording kind for writeReply" };
      }
      if (!record && !existing) {
        throw missingRecordingError(hash, recordingsDir, input.userText);
      }

      let decision: { kind: "text"; text: string } | { kind: "failed"; error: string };
      if (liveLlm?.writeReply) {
        decision = await liveLlm.writeReply(input);
      } else if (existing && (existing.decision.kind === "text" || existing.decision.kind === "failed")) {
        decision = existing.decision;
      } else {
        decision = {
          kind: "text",
          text: input.facts.map((f) => f.resultText).filter(Boolean).join("\n") || "OK",
        };
      }

      if (record) {
        saveRecording(recordingsDir, {
          kind: "writeReply",
          hash,
          decision,
          meta: { userText: input.userText },
        });
      }
      return decision;
    },

    async compose(input) {
      const hash = recordingHash({
        systemPrompt: input.systemPrompt,
        userText: input.userPrompt,
        channel: "compose",
      });

      const existing = loadRecording(recordingsDir, hash);
      if (existing && !record) {
        const d = existing.decision;
        if (d.kind === "json" || d.kind === "failed") return d;
        return { kind: "failed", error: "unexpected recording kind for compose" };
      }
      if (!record && !existing) {
        throw missingRecordingError(hash, recordingsDir, input.userPrompt);
      }

      let decision: { kind: "json"; json: unknown } | { kind: "failed"; error: string };
      if (liveLlm?.compose) {
        decision = await liveLlm.compose(input);
      } else if (existing && (existing.decision.kind === "json" || existing.decision.kind === "failed")) {
        decision = existing.decision;
      } else {
        decision = {
          kind: "json",
          json: { subject: "Recorded", body: "Synthetic compose body." },
        };
      }

      if (record) {
        saveRecording(recordingsDir, {
          kind: "compose",
          hash,
          decision,
          meta: { userText: input.userPrompt },
        });
      }
      return decision;
    },
  };

  return llm;
}

/** Default recordings directory next to this module. */
export function defaultRecordingsDir(): string {
  return DEFAULT_RECORDINGS_DIR;
}
