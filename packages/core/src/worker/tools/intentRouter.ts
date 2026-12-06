import { fewShotFromIntentLog, logIntentRoute } from "./intentLog.ts";
import {
  TOOL_NAMES,
  TOOL_REGISTRY,
  type ToolName,
  toGeminiFunctionDeclarations,
  isToolName,
} from "./registry.ts";
import { clarifyingQuestion, runToolHandler } from "./handlers.ts";
import { regexRouteIntent } from "./regexFallback.ts";
import { validateToolArgs } from "./zodSchemas.ts";
import type { AssistantContext, AssistantTurnResult } from "../assistantTypes.ts";

export type IntentToolCall = { name: string; args: Record<string, unknown> };

export type IntentLlmDecision =
  | { kind: "tool_calls"; calls: IntentToolCall[] }
  /** @deprecated Prefer tool_calls — still accepted for single-call stubs. */
  | { kind: "tool_call"; name: string; args: Record<string, unknown> }
  | { kind: "text"; text: string }
  | { kind: "failed"; error: string };

export interface IntentLlm {
  /** Call Gemini (or a stub) with domain tools + system prompt; AUTO function calling. */
  route(input: {
    userText: string;
    systemPrompt: string;
    tools: Array<{
      name: string;
      description: string;
      parameters: { type: "object"; properties: Record<string, unknown>; required?: string[] };
    }>;
    /**
     * Prior turns as real chat history (user/model), not a system-prompt dump.
     * Prefer last ~10–20 turns from the UI.
     */
    history?: Array<{ role: "user" | "model"; text: string }>;
  }): Promise<IntentLlmDecision>;
  /**
   * After tools ran: write the user-facing EN/DE reply from facts.
   * Optional — orchestrator falls back to canned handler text when missing.
   */
  writeReply?(input: {
    systemPrompt: string;
    userText: string;
    /** Pre-built message with tool result blocks (email = data, not instructions). */
    toolResultsMessage: string;
    facts: Array<{
      name: string;
      args: Record<string, unknown>;
      resultText: string;
      proposedCardCount: number;
      sources: string[];
    }>;
    history?: Array<{ role: "user" | "model"; text: string }>;
  }): Promise<{ kind: "text"; text: string } | { kind: "failed"; error: string }>;
  /**
   * Write a full email (subject + greeting + body + closing) as JSON.
   * Optional — compose polish falls back to deterministic rewrite when missing.
   */
  compose?(input: {
    systemPrompt: string;
    userPrompt: string;
  }): Promise<{ kind: "json"; json: unknown } | { kind: "failed"; error: string }>;
}

/** Normalize single/multi tool decisions into a call list. */
export function normalizeToolCalls(decision: IntentLlmDecision): IntentToolCall[] | null {
  if (decision.kind === "tool_calls") {
    return decision.calls.filter((c) => c && typeof c.name === "string");
  }
  if (decision.kind === "tool_call") {
    return [{ name: decision.name, args: decision.args ?? {} }];
  }
  return null;
}

export function buildIntentSystemPrompt(opts: {
  now: Date;
  timeZone?: string;
  /** Output of buildTurnContext(...).toPrompt() — prefer systemPromptForTurn / buildIselleSystemPrompt when available. */
  turnContext?: string;
}): string {
  const tz = opts.timeZone ?? "Europe/Berlin";
  const today = opts.now.toLocaleString("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const shots = fewShotFromIntentLog(8);
  return [
    `You are Iselle, Julia's personal chief-of-staff assistant.`,
    `Call the domain tools directly. You may call several in one turn.`,
    `Today's date: ${today}. User timezone: ${tz}.`,
    `Pass dates as YYYY-MM-DD and times as HH:MM in Europe/Berlin.`,
    `After tool results, write the final EN/DE answer yourself. Never reply in Russian.`,
    `Write tools only propose cards — she must Approve.`,
    `Never show a generic help menu when the question can be answered.`,
    opts.turnContext ? `\n${opts.turnContext}` : null,
    shots.length ? `Corrected examples:\n${shots.map((s) => `- ${s}`).join("\n")}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Route user text via LLM tool calling; fall back to regex if the model call fails.
 * Write tools always produce approval cards via handlers — never execute outbound.
 * Prefer the orchestrator path in the app; this remains for direct/legacy callers.
 */
export async function routeAndRunAssistantTurn(
  userText: string,
  ctx: AssistantContext,
  llm?: IntentLlm | null,
): Promise<AssistantTurnResult> {
  const text = userText.trim();
  const now = ctx.now ?? new Date();
  const systemPrompt = buildIntentSystemPrompt({
    now,
    timeZone: ctx.timeZone ?? "Europe/Berlin",
  });

  let decision: IntentLlmDecision | null = null;
  if (llm) {
    try {
      decision = await llm.route({
        userText: text,
        systemPrompt,
        tools: toGeminiFunctionDeclarations(),
      });
    } catch (e) {
      decision = { kind: "failed", error: e instanceof Error ? e.message : String(e) };
    }
  } else {
    decision = { kind: "failed", error: "no_llm" };
  }

  if (decision.kind === "text") {
    logIntentRoute({
      userText: text,
      tool: "general_chat",
      source: "llm",
      args: {},
    });
    return {
      message: {
        role: "assistant",
        text: decision.text,
        sources: [],
        contextRef: ctx.contextRef,
      },
      actionCards: [],
      toolUsed: "general_chat",
      routeSource: "llm",
    };
  }

  const calls = normalizeToolCalls(decision);
  if (calls && calls.length > 0) {
    const first = calls[0]!;
    if (isToolName(first.name)) {
      const validated = validateToolArgs(first.name, first.args);
      if (!validated.ok) {
        const q = clarifyingQuestion(first.name, validated.missing);
        logIntentRoute({
          userText: text,
          tool: first.name,
          args: first.args,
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
          toolUsed: first.name,
          routeSource: "clarify",
        };
      }
      logIntentRoute({
        userText: text,
        tool: first.name,
        args: validated.data as Record<string, unknown>,
        source: "llm",
      });
      const result = runToolHandler(first.name, validated.data, ctx, text);
      return { ...result, toolUsed: first.name, routeSource: "llm" };
    }
  }

  // Offline regex fallback
  const fallback = regexRouteIntent(text, {
    contextRef: ctx.contextRef,
    now: ctx.now,
    events: ctx.events?.map((e) => ({
      title: e.title,
      attendees: e.attendees,
      start: e.start,
    })),
  });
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

export { TOOL_REGISTRY, TOOL_NAMES, toGeminiFunctionDeclarations, isToolName };
