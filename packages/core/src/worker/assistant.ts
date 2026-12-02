import type { AssistantContext, AssistantTurnResult } from "./assistantTypes.ts";
import { clarifyingQuestion, runToolHandler } from "./tools/handlers.ts";
import { logIntentRoute } from "./tools/intentLog.ts";
import {
  routeAndRunAssistantTurn,
  type IntentLlm,
} from "./tools/intentRouter.ts";
import { regexRouteIntent } from "./tools/regexFallback.ts";
import { validateToolArgs } from "./tools/zodSchemas.ts";

export type { AssistantContext, AssistantTurnResult } from "./assistantTypes.ts";
export type { IntentLlm, IntentLlmDecision } from "./tools/intentRouter.ts";

export interface RunAssistantOptions {
  /** Gemini / Firebase AI Logic router. If omitted or fails → regex fallback. */
  intentLlm?: IntentLlm | null;
}

/**
 * Assistant turn with LLM tool routing (AUTO function calling).
 * Write tools only propose approval cards — never execute outbound.
 */
export async function runAssistantTurn(
  userText: string,
  ctx: AssistantContext,
  opts?: RunAssistantOptions,
): Promise<AssistantTurnResult> {
  return routeAndRunAssistantTurn(userText, ctx, opts?.intentLlm ?? null);
}

/**
 * Sync path — regex fallback only (tests / offline). Prefer async runAssistantTurn.
 */
export function runAssistantTurnSync(
  userText: string,
  ctx: AssistantContext,
): AssistantTurnResult {
  const text = userText.trim();
  const fallback = regexRouteIntent(text, { contextRef: ctx.contextRef });
  const validated = validateToolArgs(fallback.tool, fallback.args);
  if (!validated.ok) {
    const q = clarifyingQuestion(fallback.tool, validated.missing);
    logIntentRoute({
      userText: text,
      tool: fallback.tool,
      args: fallback.args,
      source: "clarify",
      clarifyQuestion: q,
    });
    return {
      message: {
        role: "assistant",
        text: q,
        sources: [],
        contextRef: ctx.contextRef,
      },
      actionCards: [],
      toolUsed: fallback.tool,
      routeSource: "clarify",
    };
  }
  logIntentRoute({
    userText: text,
    tool: fallback.tool,
    args: validated.data as Record<string, unknown>,
    source: "regex",
  });
  const result = runToolHandler(fallback.tool, validated.data, ctx, text);
  return { ...result, toolUsed: fallback.tool, routeSource: "regex" };
}
