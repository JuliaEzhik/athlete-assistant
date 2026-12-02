import type { TriageResult } from "../schemas.ts";

export interface SelfCheckResult {
  ok: boolean;
  unsupportedClaims: string[];
  cleanedSummary: string;
}

/** Tokenize for loose support checks (never invent dates/people). */
function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}@./:-]+/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length > 2);
}

/**
 * Verify the summary is grounded in source text (snippet and/or body).
 * Drops unsupported sentence fragments; marks unknown rather than inventing.
 */
export function selfCheckTriage(
  result: TriageResult,
  sourceText: string,
): SelfCheckResult {
  const corpus = sourceText.toLowerCase();
  const corpusTokens = new Set(tokens(sourceText));
  const sentences = result.summary
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const unsupported: string[] = [];
  const kept: string[] = [];

  for (const sentence of sentences) {
    const meaningful = tokens(sentence).filter((t) => !STOP.has(t));
    if (meaningful.length === 0) {
      kept.push(sentence);
      continue;
    }
    const hit = meaningful.filter((t) => corpusTokens.has(t) || corpus.includes(t)).length;
    const ratio = hit / meaningful.length;
    // Dates / emails must appear verbatim-ish
    const dateLike = sentence.match(/\b\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?\b|\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag)\b/gi) ?? [];
    const datesOk = dateLike.every((d) => corpus.includes(d.toLowerCase()));
    if (ratio >= 0.45 && datesOk) kept.push(sentence);
    else unsupported.push(sentence);
  }

  let cleanedSummary = kept.join(" ").trim();
  if (!cleanedSummary) {
    // Fall back to a grounded one-liner from the first corpus sentence
    cleanedSummary = "Unknown — needs review against the original email.";
  }
  // Clamp to ~2 lines / 160 chars for UI cards
  if (cleanedSummary.length > 160) cleanedSummary = `${cleanedSummary.slice(0, 157)}…`;

  // Deadlines must appear in source
  const deadlines = result.deadlines.filter((d) => corpus.includes(d.toLowerCase()) || corpus.includes(d));

  void deadlines; // caller re-applies via applySelfCheck

  return {
    ok: unsupported.length === 0,
    unsupportedClaims: unsupported,
    cleanedSummary,
  };
}

export function applySelfCheck(result: TriageResult, sourceText: string): TriageResult {
  const check = selfCheckTriage(result, sourceText);
  const corpus = sourceText.toLowerCase();
  return {
    ...result,
    summary: check.cleanedSummary,
    deadlines: result.deadlines.filter((d) => corpus.includes(d.toLowerCase()) || corpus.includes(d)),
    sources: result.sources.length > 0 ? result.sources : [],
  };
}

const STOP = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "your",
  "have",
  "will",
  "please",
  "about",
  "ihre",
  "einen",
  "nicht",
  "eine",
  "oder",
  "auch",
  "noch",
  "sich",
  "dass",
  "kein",
  "keine",
]);
