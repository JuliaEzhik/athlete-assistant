import type { TriageResult } from "../schemas.ts";
import { parseTriageResult } from "../validate.ts";
import { triageLocal, type LocalTriageMeta, type TriageInput } from "./triageLocal.ts";

/** Optional strong cloud model for hard triage (spec §7.1 item 6). */
export interface TriageModel {
  triage(input: TriageInput): Promise<unknown>;
}

export interface HybridTriageOptions {
  /** Force on-device only (default for private/quick sorting). */
  localOnly?: boolean;
  /** Confidence below this → try cloud if provided. */
  cloudBelow?: number;
  cloud?: TriageModel;
}

export type TriageOutcome = TriageResult & {
  meta: LocalTriageMeta | { confidence: number; modelUsed: "cloud" | "local"; matchedRuleIds: string[] };
};

/**
 * Hybrid routing: local heuristics first; cloud only when confidence is low
 * and a TriageModel is configured (Firebase AI Logic later).
 */
export async function triageMessage(
  input: TriageInput,
  opts: HybridTriageOptions = {},
): Promise<TriageOutcome> {
  const local = triageLocal(input);
  const threshold = opts.cloudBelow ?? 0.62;

  if (opts.localOnly || !opts.cloud || local.meta.confidence >= threshold) {
    return local;
  }

  try {
    const raw = await opts.cloud.triage(input);
    const parsed = parseTriageResult(raw);
    return {
      ...parsed,
      sources: parsed.sources.length ? parsed.sources : [input.message.sourceMessageId],
      meta: { confidence: 0.8, modelUsed: "cloud", matchedRuleIds: local.meta.matchedRuleIds },
    };
  } catch {
    return local;
  }
}

export function triageMessageSync(input: TriageInput): TriageOutcome {
  return triageLocal(input);
}
