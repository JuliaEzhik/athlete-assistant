/**
 * Lessons store (phase g) — real corrections as few-shots for buildTurnContext.
 * Shape mirrors users/{uid}/lessons/{id}. Retrieval is cheap token overlap.
 */

export type LessonKind = "routing" | "style" | "edit" | "reject" | "clarify";

export interface LessonDoc {
  id: string;
  utterance: string;
  historySnippet?: string;
  wrongTool?: string;
  rightTool?: string;
  rightArgs?: Record<string, unknown>;
  /** User's actual correction words — never a hard-coded fake. */
  note?: string;
  kind?: LessonKind;
  before?: string;
  after?: string;
  createdAt: string;
}

export type NewLessonInput = Omit<LessonDoc, "id" | "createdAt"> & {
  id?: string;
  createdAt?: string;
};

export function createLesson(input: NewLessonInput, now = new Date()): LessonDoc {
  return {
    id: input.id ?? `lesson_${now.getTime().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    utterance: input.utterance.trim(),
    historySnippet: input.historySnippet,
    wrongTool: input.wrongTool,
    rightTool: input.rightTool,
    rightArgs: input.rightArgs,
    note: input.note?.trim() || undefined,
    kind: input.kind,
    before: input.before,
    after: input.after,
    createdAt: input.createdAt ?? now.toISOString(),
  };
}

/** Prompt line for context builder. */
export function lessonToPromptLine(lesson: LessonDoc): string {
  if (lesson.kind === "style" || lesson.kind === "edit") {
    const note = lesson.note ? ` (${lesson.note})` : "";
    if (lesson.before && lesson.after) {
      return `When drafting, prefer edits like: “${clip(lesson.before, 60)}” → “${clip(lesson.after, 60)}”${note}`;
    }
    return lesson.note
      ? `Style: ${lesson.note}`
      : `Honor edit on “${clip(lesson.utterance, 80)}”`;
  }
  if (lesson.kind === "reject" || lesson.kind === "routing") {
    const bits: string[] = [];
    if (lesson.utterance) bits.push(`When she says “${clip(lesson.utterance, 80)}”`);
    if (lesson.wrongTool && lesson.rightTool) {
      bits.push(`not ${lesson.wrongTool} → use ${lesson.rightTool}`);
    } else if (lesson.rightTool) {
      bits.push(`use ${lesson.rightTool}`);
    }
    if (lesson.note) bits.push(`she meant: ${clip(lesson.note, 100)}`);
    return bits.join(" — ") || clip(lesson.note ?? lesson.utterance, 120);
  }
  return lesson.note
    ? `When she says “${clip(lesson.utterance, 60)}” → ${clip(lesson.note, 80)}`
    : clip(lesson.utterance, 120);
}

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

const STOP = new Set([
  "a",
  "an",
  "the",
  "to",
  "for",
  "of",
  "and",
  "or",
  "i",
  "me",
  "my",
  "is",
  "it",
  "in",
  "on",
  "at",
  "with",
  "please",
  "can",
  "you",
  "we",
  "und",
  "der",
  "die",
  "das",
  "ich",
  "mir",
  "bitte",
]);

export function tokenizeLessonQuery(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9äöüß@.]+/i)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP.has(t));
}

function lessonBlob(l: LessonDoc): string {
  return [l.utterance, l.note, l.wrongTool, l.rightTool, l.before, l.after, l.historySnippet]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

/**
 * Top-k lessons by keyword overlap with the current utterance (+ optional history).
 */
export function retrieveLessons(
  lessons: LessonDoc[],
  query: string,
  opts?: { limit?: number; historySnippet?: string },
): LessonDoc[] {
  const limit = opts?.limit ?? 5;
  if (!lessons.length) return [];
  const tokens = tokenizeLessonQuery([query, opts?.historySnippet ?? ""].join(" "));
  if (tokens.length === 0) {
    return [...lessons]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  const scored = lessons.map((l) => {
    const blob = lessonBlob(l);
    let score = 0;
    for (const t of tokens) {
      if (blob.includes(t)) score += t.length >= 4 ? 2 : 1;
    }
    // Prefer exact-ish utterance overlap
    const u = l.utterance.toLowerCase();
    if (u && query.toLowerCase().includes(u.slice(0, Math.min(20, u.length)))) score += 3;
    return { l, score };
  });

  return scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.l.createdAt.localeCompare(a.l.createdAt))
    .slice(0, limit)
    .map((x) => x.l);
}

/** Detect “no, I meant…” style chat corrections. */
export function isChatCorrectionUtterance(text: string): boolean {
  const t = text.trim().toLowerCase();
  return (
    /^no,?\s*i meant\b/.test(t) ||
    /^no,?\s*i mean\b/.test(t) ||
    /^actually\b/.test(t) ||
    /^i meant\b/.test(t) ||
    /^nicht[,.]?\s*ich meinte\b/.test(t) ||
    /^ich meinte\b/.test(t) ||
    /^nee,?\s*ich meinte\b/.test(t)
  );
}

export function extractCorrectionNote(text: string): string {
  const t = text.trim();
  const m = t.match(
    /^(?:no,?\s*i meant|no,?\s*i mean|actually|i meant|nicht[,.]?\s*ich meinte|ich meinte|nee,?\s*ich meinte)\s*[:,-]?\s*(.+)$/i,
  );
  return (m?.[1] ?? t).trim();
}
