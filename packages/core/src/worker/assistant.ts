import type { AssistantContext, AssistantTurnResult } from "./assistantTypes.ts";
import {
  orchestrateAssistantTurn,
  orchestrateAssistantTurnSync,
  type OrchestrateOptions,
} from "./orchestrator.ts";
import type { IntentLlm, IntentLlmDecision } from "./tools/intentRouter.ts";

export type { AssistantContext, AssistantTurnResult } from "./assistantTypes.ts";
export type { IntentLlm, IntentLlmDecision };
export type { OrchestrateOptions };

export interface RunAssistantOptions {
  /** Gemini / Firebase AI Logic router. If omitted or fails → regex fallback. */
  intentLlm?: IntentLlm | null;
  /** Optional uid for agentLogs. */
  uid?: string;
  recentTurns?: Array<{ role: string; text: string; sources?: string[] }>;
  /** Optional conversation focus for the turn-context builder (phase f persists this). */
  focus?: OrchestrateOptions["focus"];
  people?: OrchestrateOptions["people"];
  contacts?: OrchestrateOptions["contacts"];
  lessons?: OrchestrateOptions["lessons"];
  lessonStore?: OrchestrateOptions["lessonStore"];
}

/**
 * Assistant turn via Iselle orchestrator (manager → specialist, max 1 hop).
 * Write tools only propose approval cards — never execute outbound.
 */
export async function runAssistantTurn(
  userText: string,
  ctx: AssistantContext,
  opts?: RunAssistantOptions,
): Promise<AssistantTurnResult> {
  return orchestrateAssistantTurn(userText, ctx, {
    intentLlm: opts?.intentLlm ?? null,
    uid: opts?.uid,
    recentTurns: opts?.recentTurns,
    focus: opts?.focus,
    people: opts?.people,
    contacts: opts?.contacts,
    lessons: opts?.lessons,
    lessonStore: opts?.lessonStore,
  });
}

/**
 * Sync path — regex → specialist (no LLM). Prefer async runAssistantTurn in the app.
 */
export function runAssistantTurnSync(
  userText: string,
  ctx: AssistantContext,
  opts?: Omit<RunAssistantOptions, "intentLlm">,
): AssistantTurnResult {
  return orchestrateAssistantTurnSync(userText, ctx, {
    uid: opts?.uid,
    recentTurns: opts?.recentTurns,
    focus: opts?.focus,
    people: opts?.people,
    contacts: opts?.contacts,
    lessons: opts?.lessons,
    lessonStore: opts?.lessonStore,
  });
}
