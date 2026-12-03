import {
  composeIselleReply,
  runSpecialist,
  specialistForTool,
  type AgentTraceStep,
  type OrchestratorResult,
  type SpecialistId,
  type SpecialistResult,
} from "../agents/index.ts";
import type { PersonDoc } from "../model.ts";
import type { AssistantContext } from "./assistantTypes.ts";
import {
  buildTurnContextFromAssistant,
  type ConversationFocus,
  type TurnContext,
  type TurnContextContact,
  type TurnContextLesson,
} from "./context/buildTurnContext.ts";
import type { LessonDoc } from "./lessons.ts";
import { clarifyingQuestion, runToolHandler } from "./tools/handlers.ts";
import { resolveBriefingFollowUp, parseBriefingDateArg } from "./tools/briefingFollowUp.ts";
import { resolveContextRoute } from "./tools/contextRoute.ts";
import { logIntentRoute } from "./tools/intentLog.ts";
import { toModelHistory } from "./conversationState.ts";
import {
  factsFromToolOutputs,
  systemPromptForTurn,
  writeFinalReply,
} from "./llmTurn.ts";
import {
  normalizeToolCalls,
  type IntentLlm,
  type IntentToolCall,
} from "./tools/intentRouter.ts";
import {
  briefingDateFromText,
  normalizeIntentText,
  regexRouteIntent,
  wantsDailyBriefing,
} from "./tools/regexFallback.ts";
import { isToolName, toGeminiFunctionDeclarations, type ToolName } from "./tools/registry.ts";
import { validateToolArgs } from "./tools/zodSchemas.ts";
import { appendAgentLog } from "./agentLogs.ts";

const SPECIALIST_TIMEOUT_MS = 8_000;

export interface OrchestrateOptions {
  intentLlm?: IntentLlm | null;
  uid?: string;
  recentTurns?: Array<{ role: string; text: string; sources?: string[] }>;
  /** Optional conversation focus (phase f will persist this). */
  focus?: ConversationFocus;
  /** Optional people store for cheap name matches in context. */
  people?: PersonDoc[];
  contacts?: TurnContextContact[];
  lessons?: TurnContextLesson[];
  /** Persisted lessons store — retrieved into turn context. */
  lessonStore?: LessonDoc[];
}

/** Attach turn context to the result and prepend a route-trace step (no routing change). */
function stampTurnContext(
  out: OrchestratorResult,
  turnCtx: TurnContext,
  buildMs: number,
): OrchestratorResult {
  const prompt = turnCtx.toPrompt();
  return {
    ...out,
    turnContext: prompt,
    routeTrace: [
      {
        agent: "iselle",
        tool: "turn_context",
        ok: true,
        latencyMs: buildMs,
        note: prompt,
      },
      ...(out.routeTrace ?? []),
    ],
  };
}

function makeTurnContext(
  text: string,
  ctx: AssistantContext,
  opts?: OrchestrateOptions,
): { turnCtx: TurnContext; buildMs: number } {
  const started = Date.now();
  const turnCtx = buildTurnContextFromAssistant(ctx, {
    userText: text,
    focus: opts?.focus,
    people: opts?.people,
    contacts: opts?.contacts,
    lessons: opts?.lessons,
    lessonStore: opts?.lessonStore,
  });
  return { turnCtx, buildMs: Date.now() - started };
}

function finalizeTurn(
  out: OrchestratorResult,
  turnCtx: TurnContext,
  buildMs: number,
  uid?: string,
): OrchestratorResult {
  const stamped = stampTurnContext(out, turnCtx, buildMs);
  appendAgentLog(uid, stamped);
  return stamped;
}

function runSpecialistOnceSync(
  agent: SpecialistId,
  tool: ToolName,
  args: unknown,
  ctx: AssistantContext,
  userText: string,
): { result?: SpecialistResult; step: AgentTraceStep } {
  const started = Date.now();
  try {
    const result = runSpecialist(agent, tool, args, ctx, userText);
    return {
      result,
      step: { agent, tool, ok: true, latencyMs: Date.now() - started },
    };
  } catch (e) {
    return {
      step: {
        agent,
        tool,
        ok: false,
        latencyMs: Date.now() - started,
        error: e instanceof Error ? e.message : String(e),
      },
    };
  }
}

function runSpecialistWithRetrySync(
  agent: SpecialistId,
  tool: ToolName,
  args: unknown,
  ctx: AssistantContext,
  userText: string,
): { results: SpecialistResult[]; steps: AgentTraceStep[] } {
  const first = runSpecialistOnceSync(agent, tool, args, ctx, userText);
  if (first.result) return { results: [first.result], steps: [first.step] };
  const second = runSpecialistOnceSync(agent, tool, args, ctx, userText);
  if (second.result) return { results: [second.result], steps: [first.step, second.step] };
  return { results: [], steps: [first.step, second.step] };
}

async function runSpecialistOnceAsync(
  agent: SpecialistId,
  tool: ToolName,
  args: unknown,
  ctx: AssistantContext,
  userText: string,
): Promise<{ result?: SpecialistResult; step: AgentTraceStep }> {
  const started = Date.now();
  try {
    const result = await new Promise<SpecialistResult>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout after ${SPECIALIST_TIMEOUT_MS}ms`)), SPECIALIST_TIMEOUT_MS);
      try {
        const r = runSpecialist(agent, tool, args, ctx, userText);
        clearTimeout(t);
        resolve(r);
      } catch (e) {
        clearTimeout(t);
        reject(e);
      }
    });
    return { result, step: { agent, tool, ok: true, latencyMs: Date.now() - started } };
  } catch (e) {
    return {
      step: {
        agent,
        tool,
        ok: false,
        latencyMs: Date.now() - started,
        error: e instanceof Error ? e.message : String(e),
      },
    };
  }
}

async function runSpecialistWithRetryAsync(
  agent: SpecialistId,
  tool: ToolName,
  args: unknown,
  ctx: AssistantContext,
  userText: string,
): Promise<{ results: SpecialistResult[]; steps: AgentTraceStep[] }> {
  const first = await runSpecialistOnceAsync(agent, tool, args, ctx, userText);
  if (first.result) return { results: [first.result], steps: [first.step] };
  const second = await runSpecialistOnceAsync(agent, tool, args, ctx, userText);
  if (second.result) return { results: [second.result], steps: [first.step, second.step] };
  return { results: [], steps: [first.step, second.step] };
}

/** Detect “find a slot … and draft …” style dual asks (1 hop, two specialists). */
export function detectMultiDelegate(userText: string): Array<{
  agent: SpecialistId;
  tool: ToolName;
  args: Record<string, unknown>;
}> | null {
  const lower = userText.toLowerCase();
  const wantsSlot =
    /\b(slot|free|availability|termin|schedule|meeting)\b/i.test(lower) &&
    /\b(tomorrow|heute|morgen|tuesday|monday|week|arvo|afternoon)\b/i.test(lower);
  const wantsDraft =
    /\b(draft|invite|einladung)\b/i.test(lower) &&
    /\b(and|und|plus|,)\b/i.test(lower);
  if (!(wantsSlot && wantsDraft)) return null;

  const date = /\btomorrow\b|\bmorgen\b/i.test(lower)
    ? "tomorrow"
    : /\btuesday\b|\btue\b/i.test(lower)
      ? "tuesday"
      : "tomorrow";
  return [
    {
      agent: "scheduler",
      tool: "find_free_slots",
      args: {
        date,
        partOfDay: /\bafternoon\b|\barvo\b/i.test(lower) ? "afternoon" : undefined,
      },
    },
    {
      agent: "mail",
      tool: "draft_reply",
      args: { query: "invite", topic: "invite", intent: userText },
    },
  ];
}

/** Run one or more domain tool calls from the LLM (specialist allowlists enforced). */
async function executeLlmDomainCalls(input: {
  text: string;
  ctx: AssistantContext;
  uid?: string;
  llm?: IntentLlm | null;
  calls: IntentToolCall[];
  turnCtx: TurnContext;
  turnCtxMs: number;
  routeStarted: number;
  systemPrompt: string;
  history?: Array<{ role: "user" | "model"; text: string }>;
}): Promise<OrchestratorResult> {
  const { text, ctx, uid, llm, calls, turnCtx, turnCtxMs, routeStarted, systemPrompt, history } =
    input;
  const trace: AgentTraceStep[] = [
    {
      agent: "iselle",
      tool: "llm_tools",
      ok: true,
      latencyMs: Date.now() - routeStarted,
      note: calls.map((c) => c.name).join("+"),
    },
  ];

  const results: SpecialistResult[] = [];
  const directParts: Array<{
    tool: ToolName;
    args: Record<string, unknown>;
    text: string;
    sources: string[];
    actionCards: SpecialistResult["actionCards"];
    meetingIntake?: SpecialistResult["meetingIntake"];
  }> = [];
  const specialistArgs: Record<string, unknown>[] = [];
  let firstTool: ToolName | null = null;
  let firstAgent: SpecialistId | "iselle" | null = null;

  for (const call of calls) {
    if (!isToolName(call.name)) {
      trace.push({
        agent: "iselle",
        tool: call.name,
        ok: false,
        latencyMs: 0,
        error: `unknown_domain_tool:${call.name}`,
      });
      continue;
    }
    const tool = call.name;
    const validated = validateToolArgs(tool, call.args ?? {});
    if (!validated.ok) {
      if (calls.length === 1) {
        const q = clarifyingQuestion(tool, validated.missing);
        logIntentRoute({
          userText: text,
          tool,
          args: call.args ?? {},
          source: "clarify",
          clarifyQuestion: q,
        });
        return finalizeTurn(
          {
            message: {
              role: "assistant",
              text: q,
              sources: [],
              contextRef: ctx.contextRef,
            },
            actionCards: [],
            toolUsed: tool,
            viaAgent: specialistForTool(tool, text) ?? "iselle",
            routeSource: "clarify",
            routeTrace: trace,
          },
          turnCtx,
          turnCtxMs,
          uid,
        );
      }
      trace.push({
        agent: "iselle",
        tool,
        ok: false,
        latencyMs: 0,
        error: `missing:${validated.missing.join(",")}`,
      });
      continue;
    }

    logIntentRoute({
      userText: text,
      tool,
      args: validated.data as Record<string, unknown>,
      source: "llm",
    });

    const agent = specialistForTool(tool, text);
    if (!firstTool) {
      firstTool = tool;
      firstAgent = agent ?? "iselle";
    }

    if (!agent) {
      const started = Date.now();
      const direct = runToolHandler(tool, validated.data, ctx, text);
      trace.push({
        agent: "iselle",
        tool,
        ok: true,
        latencyMs: Date.now() - started,
      });
      directParts.push({
        tool,
        args: validated.data as Record<string, unknown>,
        text: direct.message.text,
        sources: direct.message.sources ?? [],
        actionCards: direct.actionCards,
        meetingIntake: direct.meetingIntake,
      });
      continue;
    }

    const { results: r, steps } = await runSpecialistWithRetryAsync(
      agent,
      tool,
      validated.data,
      ctx,
      text,
    );
    trace.push(...steps);
    for (const row of r) {
      specialistArgs.push(validated.data as Record<string, unknown>);
      results.push(row);
    }
  }

  if (results.length === 0 && directParts.length === 0) {
    return finalizeTurn(
      {
        message: {
          role: "assistant",
          text: "I hit a snag with that request — try again, or rephrase in one short sentence.",
          sources: [],
          contextRef: ctx.contextRef,
        },
        actionCards: [],
        toolUsed: firstTool ?? "general_chat",
        viaAgent: firstAgent ?? "iselle",
        routeSource: "orchestrator",
        routeTrace: trace,
      },
      turnCtx,
      turnCtxMs,
      uid,
    );
  }

  const composed =
    results.length === 0
      ? {
          text: directParts.map((p) => p.text).join("\n\n"),
          sources: [...new Set(directParts.flatMap((p) => p.sources))],
          actionCards: directParts.flatMap((p) => p.actionCards),
          meetingIntake: directParts.find((p) => p.meetingIntake)?.meetingIntake,
        }
      : composeIselleReply(results, ctx);

  if (results.length > 0 && directParts.length) {
    composed.text = [...directParts.map((p) => p.text), composed.text].join("\n\n");
    composed.sources = [...new Set([...directParts.flatMap((p) => p.sources), ...composed.sources])];
    composed.actionCards = [...directParts.flatMap((p) => p.actionCards), ...composed.actionCards];
  }

  const factParts = [
    ...directParts.map((p) => ({
      tool: p.tool,
      args: p.args,
      text: p.text,
      sources: p.sources,
      actionCards: p.actionCards,
    })),
    ...results.map((r, i) => ({
      tool: r.tool,
      args: specialistArgs[i] ?? {},
      text: r.text,
      sources: r.sources,
      actionCards: r.actionCards,
    })),
  ];
  const facts = factsFromToolOutputs(factParts);
  const written = llm
    ? await writeFinalReply({
        llm,
        systemPrompt,
        userText: text,
        facts,
        cannedText: composed.text,
        history,
      })
    : { text: composed.text, source: "canned_fallback" as const };

  if (written.source === "llm_write") {
    trace.push({
      agent: "iselle",
      tool: "llm_write",
      ok: true,
      latencyMs: 0,
      note: "final_reply",
    });
  }

  const specialists = [...new Set(results.map((r) => r.agent))];
  return finalizeTurn(
    {
      message: {
        role: "assistant",
        text: written.text,
        sources: composed.sources,
        actionCards: composed.actionCards,
        contextRef: ctx.contextRef,
      },
      actionCards: composed.actionCards,
      meetingIntake: composed.meetingIntake,
      toolUsed: firstTool ?? results[0]?.tool ?? directParts[0]?.tool ?? "general_chat",
      viaAgent: firstAgent ?? results[0]?.agent ?? "iselle",
      specialists: specialists.length ? specialists : undefined,
      routeSource: "llm",
      routeTrace: trace,
    },
    turnCtx,
    turnCtxMs,
    uid,
  );
}

function finishPlan(input: {
  text: string;
  ctx: AssistantContext;
  uid?: string;
  specialistPlan: {
    agent: SpecialistId | "iselle";
    tool: ToolName;
    args: Record<string, unknown>;
    source: "llm" | "regex" | "clarify" | "orchestrator";
  };
  trace: AgentTraceStep[];
  turnCtx: TurnContext;
  turnCtxMs: number;
  runRetry: (
    agent: SpecialistId,
    tool: ToolName,
    args: unknown,
    ctx: AssistantContext,
    userText: string,
  ) => { results: SpecialistResult[]; steps: AgentTraceStep[] };
}): OrchestratorResult {
  const { text, ctx, uid, specialistPlan, trace, turnCtx, turnCtxMs, runRetry } = input;
  const routeSource: OrchestratorResult["routeSource"] =
    specialistPlan.source === "llm"
      ? "llm"
      : specialistPlan.source === "clarify"
        ? "clarify"
        : specialistPlan.source === "orchestrator"
          ? "orchestrator"
          : "regex";
  const validated = validateToolArgs(specialistPlan.tool, specialistPlan.args);
  if (!validated.ok) {
    const q = clarifyingQuestion(specialistPlan.tool, validated.missing);
    logIntentRoute({
      userText: text,
      tool: specialistPlan.tool,
      args: specialistPlan.args,
      source: "clarify",
      clarifyQuestion: q,
    });
    return finalizeTurn(
      {
        message: {
          role: "assistant",
          text: q,
          sources: [],
          contextRef: ctx.contextRef,
        },
        actionCards: [],
        toolUsed: specialistPlan.tool,
        viaAgent: specialistPlan.agent === "iselle" ? "iselle" : specialistPlan.agent,
        routeSource: "clarify",
        routeTrace: trace,
      },
      turnCtx,
      turnCtxMs,
      uid,
    );
  }

  logIntentRoute({
    userText: text,
    tool: specialistPlan.tool,
    args: validated.data as Record<string, unknown>,
    source: specialistPlan.source === "llm" ? "llm" : "regex",
  });

  if (specialistPlan.agent === "iselle") {
    const started = Date.now();
    const direct = runToolHandler(specialistPlan.tool, validated.data, ctx, text);
    trace.push({
      agent: "iselle",
      tool: specialistPlan.tool,
      ok: true,
      latencyMs: Date.now() - started,
    });
    return finalizeTurn(
      {
        ...direct,
        toolUsed: specialistPlan.tool,
        viaAgent: "iselle",
        routeSource,
        routeTrace: [...trace],
      },
      turnCtx,
      turnCtxMs,
      uid,
    );
  }

  const { results, steps } = runRetry(
    specialistPlan.agent,
    specialistPlan.tool,
    validated.data,
    ctx,
    text,
  );
  trace.push(...steps);

  if (results.length === 0) {
    return finalizeTurn(
      {
        message: {
          role: "assistant",
          text: "I hit a snag with that specialist — try again, or rephrase in one short sentence.",
          sources: [],
          contextRef: ctx.contextRef,
        },
        actionCards: [],
        toolUsed: specialistPlan.tool,
        viaAgent: specialistPlan.agent,
        routeSource: "orchestrator",
        routeTrace: [...trace],
      },
      turnCtx,
      turnCtxMs,
      uid,
    );
  }

  const composed = composeIselleReply(results, ctx);
  return finalizeTurn(
    {
      message: {
        role: "assistant",
        text: composed.text,
        sources: composed.sources,
        actionCards: composed.actionCards,
        contextRef: ctx.contextRef,
      },
      actionCards: composed.actionCards,
      meetingIntake: composed.meetingIntake,
      toolUsed: specialistPlan.tool,
      viaAgent: specialistPlan.agent,
      specialists: [specialistPlan.agent],
      routeSource,
      routeTrace: [...trace],
    },
    turnCtx,
    turnCtxMs,
    uid,
  );
}

function runMulti(
  text: string,
  ctx: AssistantContext,
  uid: string | undefined,
  multi: NonNullable<ReturnType<typeof detectMultiDelegate>>,
  turnCtx: TurnContext,
  turnCtxMs: number,
  runRetry: (
    agent: SpecialistId,
    tool: ToolName,
    args: unknown,
    ctx: AssistantContext,
    userText: string,
  ) => { results: SpecialistResult[]; steps: AgentTraceStep[] },
): OrchestratorResult {
  const routeStarted = Date.now();
  const trace: AgentTraceStep[] = [
    {
      agent: "iselle",
      tool: "multi_delegate",
      ok: true,
      latencyMs: 0,
      note: multi.map((m) => m.agent).join("+"),
    },
  ];
  const results: SpecialistResult[] = [];
  for (const job of multi) {
    const { results: r, steps } = runRetry(job.agent, job.tool, job.args, ctx, text);
    trace.push(...steps);
    results.push(...r);
  }
  trace[0]!.latencyMs = Date.now() - routeStarted;
  const composed = composeIselleReply(results, ctx);
  return finalizeTurn(
    {
      message: {
        role: "assistant",
        text: composed.text,
        sources: composed.sources,
        actionCards: composed.actionCards,
        contextRef: ctx.contextRef,
      },
      actionCards: composed.actionCards,
      meetingIntake: composed.meetingIntake,
      toolUsed: results[0]?.tool ?? "general_chat",
      viaAgent: results[0]?.agent,
      specialists: [...new Set(results.map((r) => r.agent))],
      routeSource: "orchestrator",
      routeTrace: trace,
    },
    turnCtx,
    turnCtxMs,
    uid,
  );
}

/** Sync orchestrator (regex only). */
export function orchestrateAssistantTurnSync(
  userText: string,
  ctx: AssistantContext,
  opts?: Omit<OrchestrateOptions, "intentLlm">,
): OrchestratorResult {
  const text = userText.trim();
  const { turnCtx, buildMs: turnCtxMs } = makeTurnContext(text, ctx, opts);
  const multi = detectMultiDelegate(text);
  if (multi) {
    return runMulti(text, ctx, opts?.uid, multi, turnCtx, turnCtxMs, runSpecialistWithRetrySync);
  }

  const focusRef = opts?.focus?.focusedMessageId || ctx.activeEmail?.messageId || ctx.contextRef;
  const ctxWithFocus: AssistantContext =
    focusRef && !ctx.contextRef ? { ...ctx, contextRef: focusRef } : ctx;

  const routeStarted = Date.now();
  const contextual =
    resolveBriefingFollowUp(text, opts?.recentTurns, ctx.now ?? new Date()) ??
    resolveContextRoute(text, ctxWithFocus, opts?.recentTurns);
  const lower = normalizeIntentText(text);
  const dayPlan =
    !contextual && wantsDailyBriefing(lower)
      ? ({
          tool: "daily_briefing" as const,
          args: {
            date:
              parseBriefingDateArg(lower, ctx.now ?? new Date()) ??
              briefingDateFromText(lower),
          },
        } satisfies ReturnType<typeof regexRouteIntent>)
      : null;
  const fallback =
    contextual ?? dayPlan ?? regexRouteIntent(text, { contextRef: focusRef });
  const agent = specialistForTool(fallback.tool, text) ?? "iselle";
  return finishPlan({
    text,
    ctx: ctxWithFocus,
    uid: opts?.uid,
    specialistPlan: {
      agent,
      tool: fallback.tool,
      args: fallback.args,
      source: contextual || dayPlan ? "orchestrator" : "regex",
    },
    trace: [
      {
        agent: "iselle",
        tool: contextual ? "context_route" : dayPlan ? "day_plan_route" : "regex_route",
        ok: true,
        latencyMs: Date.now() - routeStarted,
        note: `${agent}:${fallback.tool}`,
      },
    ],
    turnCtx,
    turnCtxMs,
    runRetry: runSpecialistWithRetrySync,
  });
}

/**
 * Iselle orchestrator: LLM domain tools (when available) → else regex / deterministic routes.
 * Specialists still enforce allowlists. Writes only propose approval cards.
 */
export async function orchestrateAssistantTurn(
  userText: string,
  ctx: AssistantContext,
  opts?: OrchestrateOptions,
): Promise<OrchestratorResult> {
  const text = userText.trim();
  const { turnCtx, buildMs: turnCtxMs } = makeTurnContext(text, ctx, opts);
  const routeStarted = Date.now();
  const llm = opts?.intentLlm;

  const chatHistory = toModelHistory(opts?.recentTurns, 16);

  // LLM path: domain tools + turn context + real chat history → handlers → model writes reply.
  // Do not pre-empt with briefing/context/day-plan regex.
  if (llm) {
    try {
      const systemPrompt = systemPromptForTurn(turnCtx, ctx.timeZone);
      const decision = await llm.route({
        userText: text,
        systemPrompt,
        tools: toGeminiFunctionDeclarations(),
        history: chatHistory,
      });

      if (decision.kind === "text") {
        const blurb = /i can brief|here — i can|what should we tackle|try:|i can help with/i.test(
          decision.text,
        );
        if (!blurb) {
          const composed = composeIselleReply([], ctx, { directText: decision.text });
          return finalizeTurn(
            {
              message: {
                role: "assistant",
                text: composed.text,
                sources: [],
                contextRef: ctx.contextRef,
              },
              actionCards: [],
              toolUsed: "general_chat",
              viaAgent: "iselle",
              routeSource: "llm",
              routeTrace: [
                {
                  agent: "iselle",
                  tool: "llm_text",
                  ok: true,
                  latencyMs: Date.now() - routeStarted,
                },
              ],
            },
            turnCtx,
            turnCtxMs,
            opts?.uid,
          );
        }
      } else if (decision.kind !== "failed") {
        const calls = normalizeToolCalls(decision);
        if (calls && calls.length > 0) {
          return executeLlmDomainCalls({
            text,
            ctx,
            uid: opts?.uid,
            llm,
            calls,
            turnCtx,
            turnCtxMs,
            routeStarted,
            systemPrompt,
            history: chatHistory,
          });
        }
      }
    } catch {
      // Fall through to offline regex path.
    }
  }

  // Offline / LLM-fail path: multi-delegate, briefing follow-up, context, day-plan, regex.
  const multi = detectMultiDelegate(text);
  if (multi) {
    return runMulti(text, ctx, opts?.uid, multi, turnCtx, turnCtxMs, runSpecialistWithRetrySync);
  }

  const focusRef = opts?.focus?.focusedMessageId || ctx.activeEmail?.messageId || ctx.contextRef;
  const ctxWithFocus: AssistantContext =
    focusRef && !ctx.contextRef ? { ...ctx, contextRef: focusRef } : ctx;

  const trace: AgentTraceStep[] = [];
  const lower = normalizeIntentText(text);
  const contextual =
    resolveBriefingFollowUp(text, opts?.recentTurns, ctx.now ?? new Date()) ??
    resolveContextRoute(text, ctxWithFocus, opts?.recentTurns);
  const dayPlan =
    !contextual && wantsDailyBriefing(lower)
      ? ({
          tool: "daily_briefing" as const,
          args: {
            date:
              parseBriefingDateArg(lower, ctx.now ?? new Date()) ??
              briefingDateFromText(lower),
          },
        } satisfies ReturnType<typeof regexRouteIntent>)
      : null;
  const fallback =
    contextual ??
    dayPlan ??
    regexRouteIntent(text, { contextRef: focusRef });
  const agent = specialistForTool(fallback.tool, text) ?? "iselle";
  trace.push({
    agent: "iselle",
    tool: contextual
      ? contextual.tool === "daily_briefing"
        ? "briefing_followup"
        : "context_route"
      : dayPlan
        ? "day_plan_route"
        : "regex_route",
    ok: true,
    latencyMs: Date.now() - routeStarted,
    note: `${agent}:${fallback.tool}`,
  });

  return finishPlan({
    text,
    ctx: ctxWithFocus,
    uid: opts?.uid,
    specialistPlan: {
      agent,
      tool: fallback.tool,
      args: fallback.args,
      source: contextual || dayPlan ? "orchestrator" : "regex",
    },
    trace,
    turnCtx,
    turnCtxMs,
    runRetry: runSpecialistWithRetrySync,
  });
}
