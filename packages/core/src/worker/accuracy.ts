import type { MessageBucket } from "../schemas.ts";
import type { TriageOutcome } from "./hybrid.ts";

export interface AccuracyReport {
  total: number;
  correct: number;
  accuracy: number;
  byBucket: Record<MessageBucket, { expected: number; correct: number }>;
  misses: Array<{ id: string; expected: MessageBucket; got: MessageBucket }>;
}

export function measureTriageAccuracy(
  results: Array<{ id: string; expected: MessageBucket; got: TriageOutcome }>,
): AccuracyReport {
  const byBucket = {
    needs_you: { expected: 0, correct: 0 },
    needs_manager: { expected: 0, correct: 0 },
    quick_reply: { expected: 0, correct: 0 },
    no_action: { expected: 0, correct: 0 },
  } satisfies AccuracyReport["byBucket"];

  const misses: AccuracyReport["misses"] = [];
  let correct = 0;

  for (const r of results) {
    byBucket[r.expected].expected += 1;
    if (r.got.bucket === r.expected) {
      correct += 1;
      byBucket[r.expected].correct += 1;
    } else {
      misses.push({ id: r.id, expected: r.expected, got: r.got.bucket });
    }
  }

  const total = results.length;
  return {
    total,
    correct,
    accuracy: total === 0 ? 0 : correct / total,
    byBucket,
    misses,
  };
}
