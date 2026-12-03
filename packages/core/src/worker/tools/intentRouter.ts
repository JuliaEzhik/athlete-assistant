import { fewShotFromIntentLog, logIntentRoute } from "./intentLog.ts";
import { TOOL_NAMES, TOOL_REGISTRY, type ToolName, toGeminiFunctionDeclarations } from "./registry.ts";
import { clarifyingQuestion, runToolHandler } from "./handlers.ts";
import { regexRouteIntent } from "./regexFallback.ts";
import { validateToolArgs } from "./zodSchemas.ts";
import type { AssistantContext, AssistantTurnResult } from "../assistantTypes.ts";

export type IntentLlmDecision =
  | { kind: "tool_call"; name: string; args: Record<string, unknown> }
  | { kind: "text"; text: string }
  | { kind: "failed"; error: string };

export interface IntentLlm {
  /** Call Gemini (or a stub) with tools + system prompt; AUTO function calling. */
  route(input: {
    userText: string;
    systemPrompt: string;
    tools: Array<{
      name: string;
      description: string;
      parameters: { type: "object"; properties: Record<string, unknown>; required?: string[] };
    }>;
  }): Promise<IntentLlmDecision>;
}

export function buildIntentSystemPrompt(opts: {
  now: Date;
  timeZone?: string;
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
    `You are Iselle, an athlete chief-of-staff router.`,
    `Today's date: ${today}. User timezone: ${tz}.`,
    `Interpret casual, short, misspelled or mixed-language (EN/DE) requests.`,
    `Resolve relative dates (tomorrow, next week, morgen, arvo = afternoon).`,
    `Pick exactly one tool. If a write tool (create_meeting, set_reminder, track_reply, draft_reply) is missing required fields, still call it only with what you know — the app will ask ONE clarifying question.`,
    `As manager Iselle you only call: delegate_scheduler, delegate_mail, delegate_briefing, answer_directly.`,
    `Scheduler: free slots, meetings, conflicts, reminders. Mail: search/draft_reply/track. Briefing: daily plan or meeting prep.`,
    `For draft/email asks: delegate_mail with toolHint draft_reply. Pass fromHint/topic/query when known; if unknown the mail specialist asks who + topic.`,
    `If contextRef/activeEmail is set (Ask opened from a topic), prefer delegate_mail draft_reply with that messageId.`,
    `Tone/style follow-ups are rarely canned — infer intent from paraphrase (“too blunt”, “soften it”, “a bit nicer”, “kürzer”) and still call draft_reply with the user’s words as intent.`,
    `Use answer_directly only for greetings and vague help — never for day plans, agendas, or "what's on tomorrow/today" (use delegate_briefing).`,
    shots.length ? `Corrected examples:\n${shots.map((s) => `- ${s}`).join("\n")}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

function isToolName(name: string): name is ToolName {
  return (TOOL_NAMES as readonly string[]).includes(name);
}

/**
 * Route user text via LLM tool calling; fall back to regex if the model call fails.
 * Write tools always produce approval cards via handlers — never execute outbound.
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

  if (decision.kind === "tool_call" && isToolName(decision.name)) {
    const validated = validateToolArgs(decision.name, decision.args);
    if (!validated.ok) {
      const q = clarifyingQuestion(decision.name, validated.missing);
      logIntentRoute({
        userText: text,
        tool: decision.name,
        args: decision.args,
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
        toolUsed: decision.name,
        routeSource: "clarify",
      };
    }
    logIntentRoute({
      userText: text,
      tool: decision.name,
      args: validated.data as Record<string, unknown>,
      source: "llm",
    });
    const result = runToolHandler(decision.name, validated.data, ctx, text);
    return { ...result, toolUsed: decision.name, routeSource: "llm" };
  }

  // Offline regex fallback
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

export { TOOL_REGISTRY, toGeminiFunctionDeclarations };
