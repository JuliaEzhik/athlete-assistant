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
import {
  parseBriefingDateArg,
  resolveBriefingFollowUp,
  resolveRelativeDayFollowUp,
} from "./tools/briefingFollowUp.ts";
import { resolvePendingClarification } from "./tools/resolvePendingClarification.ts";
import type { PendingClarification } from "./context/clarifyTypes.ts";
import { retrieveLessons } from "./lessons.ts";
import { makeAskClarification } from "./context/buildClarifyOptions.ts";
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
  resolveRecapArgs,
  wantsDailyBriefing,
} from "./tools/regexFallback.ts";
import {
  isMeetingBookingIntent,
  runMeetingFlow,
  shouldContinueMeetingFlow,
  type MeetingDraft,
} from "./meetingFlow.ts";
import { isToolName, toGeminiFunctionDeclarations, type ToolName } from "./tools/registry.ts";
import { validateToolArgs } from "./tools/zodSchemas.ts";
import { appendAgentLog } from "./agentLogs.ts";

const MEETING_REROUTE_FROM = new Set<ToolName>([
  "draft_reply",
  "search_email",
  "daily_briefing",
]);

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

/** Detect “find a slot … and draft an email …” style dual asks (1 hop, two specialists). */
export function detectMultiDelegate(userText: string): Array<{
  agent: SpecialistId;
  tool: ToolName;
  args: Record<string, unknown>;
}> | null {
  const lower = userText.toLowerCase();
  const wantsSlot =
    /\b(slot|free|availability|termin|schedule|meeting)\b/i.test(lower) &&
    /\b(tomorrow|heute|morgen|tuesday|monday|week|arvo|afternoon)\b/i.test(lower);
  // Only pair Mail when she explicitly asked for an email / Einladungsmail
  const wantsDraft =
    /\b(and|und|plus|,).{0,40}\b(draft|schreib).{0,20}\b(email|mail|einladungs?mail)\b/i.test(
      lower,
    ) ||
    /\b(draft|schreib).{0,20}\b(email|mail|einladungs?mail).{0,20}\b(and|und)\b/i.test(lower);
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
    briefingDate?: string;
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
    let callArgs = { ...(call.args ?? {}) } as Record<string, unknown>;
    // ask_clarification must always carry best_guess + 2–3 real options.
    if (tool === "ask_clarification") {
      const opts = Array.isArray(callArgs.options) ? callArgs.options : [];
      if (opts.length < 2 || !callArgs.best_guess) {
        const built = makeAskClarification({
          question: String(callArgs.question ?? "Which one did you mean?"),
          slot: String(callArgs.missing_slot ?? "intent"),
          ctx,
          forTool: callArgs.for_tool ? String(callArgs.for_tool) : undefined,
          bestGuess: callArgs.best_guess ? String(callArgs.best_guess) : undefined,
          utterance: text,
        });
        if (built.options.length >= 2) {
          callArgs = {
            question: built.question,
            options: built.options,
            best_guess: built.best_guess,
            missing_slot: built.missing_slot,
            for_tool: built.for_tool,
          };
        } else {
          // Still empty → most likely read-only fallback
          callArgs = { from: "yesterday" };
          const fallback = runToolHandler("recap", callArgs, ctx, text);
          return finalizeTurn(
            {
              ...fallback,
              toolUsed: "recap",
              viaAgent: "briefing",
              routeSource: "orchestrator",
              routeTrace: [
                ...trace,
                {
                  agent: "iselle",
                  tool: "ask_clarification_fallback_recap",
                  ok: true,
                  latencyMs: 0,
                },
              ],
            },
            turnCtx,
            turnCtxMs,
            uid,
          );
        }
      }
    }
    const validated = validateToolArgs(tool === "ask_clarification" ? "ask_clarification" : tool, callArgs);
    if (!validated.ok) {
      if (calls.length === 1 && tool === "ask_clarification") {
        const fallback = runToolHandler("recap", { from: "yesterday" }, ctx, text);
        return finalizeTurn(
          {
            ...fallback,
            toolUsed: "recap",
            viaAgent: "briefing",
            routeSource: "orchestrator",
            routeTrace: trace,
          },
          turnCtx,
          turnCtxMs,
          uid,
        );
      }
      if (calls.length === 1) {
        const q = clarifyingQuestion(tool, validated.missing);
        logIntentRoute({
          userText: text,
          tool,
          args: callArgs,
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
        briefingDate: direct.briefingDate,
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
  const briefingDate =
    results.find((r) => r.briefingDate)?.briefingDate ??
    directParts.find((p) => p.briefingDate)?.briefingDate;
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
      briefingDate,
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
  const briefingDate = results.find((r) => r.briefingDate)?.briefingDate;
  const lastResult = results.find((r) => r.lastResult)?.lastResult;
  const pending = results.find((r) => r.pendingClarification)?.pendingClarification;
  const clarifyOptions =
    results.find((r) => r.clarifyOptions?.length)?.clarifyOptions ??
    pending?.options;
  const resolvedTool = results[0]?.tool ?? specialistPlan.tool;
  return finalizeTurn(
    {
      message: {
        role: "assistant",
        text: composed.text,
        sources: composed.sources,
        actionCards: composed.actionCards,
        contextRef: ctx.contextRef,
        clarifyOptions,
      },
      actionCards: composed.actionCards,
      meetingIntake: composed.meetingIntake,
      toolUsed: resolvedTool,
      viaAgent: specialistPlan.agent,
      specialists: [specialistPlan.agent],
      routeSource: pending ? "clarify" : routeSource,
      routeTrace: [...trace],
      briefingDate,
      lastResult,
      pendingClarification: pending,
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

function pendingFromFocus(
  focus: OrchestrateOptions["focus"],
): PendingClarification | undefined {
  const p = focus?.pendingClarification;
  if (!p || typeof p === "string") return undefined;
  return p;
}

function bestGuessReadOnlyRoute(
  text: string,
  now: Date,
): { tool: ToolName; args: Record<string, unknown> } {
  const lower = normalizeIntentText(text);
  const wantsPast =
    /\b(yesterday|gestern|miss|missed|verpasst|deadline|frist|fällig|due|recap|catch me up|what happened)\b/i.test(
      lower,
    );
  if (wantsPast) {
    return {
      tool: "recap",
      args: {
        ...resolveRecapArgs(lower, now),
        focus: /\bdeadline|frist|fällig|due\b/i.test(lower) ? "deadlines" : undefined,
      },
    };
  }
  return { tool: "daily_briefing", args: { date: "today" } };
}

function tryPendingRoute(
  text: string,
  ctx: AssistantContext,
  opts: OrchestrateOptions | Omit<OrchestrateOptions, "intentLlm"> | undefined,
  turnCtx: TurnContext,
  turnCtxMs: number,
): OrchestratorResult | null {
  const pending = pendingFromFocus(opts?.focus);
  if (!pending) return null;
  const resolved = resolvePendingClarification(text, pending);
  if (!resolved) return null;
  // Rephrase / topic change: clear pending, route the new text normally first.
  // Only fall back to best-guess read-only if that would clarify again.
  if (resolved.kind === "clear" || resolved.kind === "rephrase") {
    const now = ctx.now ?? new Date();
    const clearedFocus = { ...(opts?.focus ?? {}), pendingClarification: undefined };
    const clearedCtx = { ...ctx, focus: clearedFocus };
    const normal = regexRouteIntent(text, {
      contextRef: ctx.contextRef,
      now,
    });
    const fellBack =
      normal.tool === "ask_clarification" || normal.tool === "general_chat";
    const route = fellBack
      ? bestGuessReadOnlyRoute(text, now)
      : { tool: normal.tool, args: normal.args as Record<string, unknown> };
    const agent = specialistForTool(route.tool, text) ?? "iselle";
    return finishPlan({
      text,
      ctx: clearedCtx,
      uid: opts?.uid,
      specialistPlan: {
        agent,
        tool: route.tool,
        args: route.args,
        source: "orchestrator",
      },
      trace: [
        {
          agent: "iselle",
          tool: fellBack ? "pending_rephrase_best_guess" : "pending_rephrase_route",
          ok: true,
          latencyMs: 0,
          note: `${route.tool}:${JSON.stringify(route.args)}`,
        },
      ],
      turnCtx,
      turnCtxMs,
      runRetry: runSpecialistWithRetrySync,
    });
  }
  if (resolved.kind === "intent_shortcut") {
    const route =
      resolved.intent === "recap_yesterday"
        ? ({ tool: "recap" as const, args: { from: "yesterday" } })
        : resolved.intent === "brief_today"
          ? ({ tool: "daily_briefing" as const, args: { date: "today" } })
          : resolved.intent === "check_mail"
            ? ({ tool: "search_email" as const, args: { query: "needs you" } })
            : ({ tool: "find_free_slots" as const, args: { date: "tomorrow" } });
    const agent = specialistForTool(route.tool, text) ?? "iselle";
    return finishPlan({
      text,
      ctx,
      uid: opts?.uid,
      specialistPlan: { agent, tool: route.tool, args: route.args, source: "orchestrator" },
      trace: [
        {
          agent: "iselle",
          tool: "pending_resolve",
          ok: true,
          latencyMs: 0,
          note: resolved.intent,
        },
      ],
      turnCtx,
      turnCtxMs,
      runRetry: runSpecialistWithRetrySync,
    });
  }
  const agent = specialistForTool(resolved.route.tool, text) ?? "iselle";
  const out = finishPlan({
    text,
    ctx,
    uid: opts?.uid,
    specialistPlan: {
      agent,
      tool: resolved.route.tool,
      args: resolved.route.args,
      source: "orchestrator",
    },
    trace: [
      {
        agent: "iselle",
        tool: "pending_resolve",
        ok: true,
        latencyMs: 0,
        note: `${resolved.route.tool}`,
      },
    ],
    turnCtx,
    turnCtxMs,
    runRetry: runSpecialistWithRetrySync,
  });
  if (resolved.lessonUtterance) {
    return {
      ...out,
      lessonToRecord: {
        utterance: resolved.lessonUtterance,
        wrongOrAmbiguous: "ambiguous",
        resolvedTool: resolved.route.tool,
        resolvedArgs: resolved.filled,
        kind: "clarify",
        note: `Resolved via clarification → ${resolved.route.tool}`,
      },
    };
  }
  return out;
}

function tryLessonShortcut(
  text: string,
  ctx: AssistantContext,
  opts: OrchestrateOptions | Omit<OrchestrateOptions, "intentLlm"> | undefined,
  turnCtx: TurnContext,
  turnCtxMs: number,
): OrchestratorResult | null {
  const store = opts?.lessonStore;
  if (!store?.length) return null;
  const exact = store.find(
    (l) =>
      l.utterance.trim().toLowerCase() === text.toLowerCase() &&
      l.rightTool &&
      isToolName(l.rightTool) &&
      l.rightTool !== "ask_clarification",
  );
  const hit =
    exact ??
    retrieveLessons(store, text, { limit: 1 }).find(
      (l) =>
        l.rightTool &&
        isToolName(l.rightTool) &&
        l.rightTool !== "ask_clarification" &&
        l.kind === "clarify" &&
        l.utterance.trim().toLowerCase() === text.toLowerCase(),
    );
  if (!hit?.rightTool || !isToolName(hit.rightTool)) return null;
  // Meeting booking never follows a draft_reply lesson
  if (isMeetingBookingIntent(text) && hit.rightTool === "draft_reply") return null;
  const agent = specialistForTool(hit.rightTool, text) ?? "iselle";
  return finishPlan({
    text,
    ctx,
    uid: opts?.uid,
    specialistPlan: {
      agent,
      tool: hit.rightTool,
      args: (hit.rightArgs as Record<string, unknown>) ?? {},
      source: "orchestrator",
    },
    trace: [
      {
        agent: "iselle",
        tool: "lesson_shortcut",
        ok: true,
        latencyMs: 0,
        note: hit.id,
      },
    ],
    turnCtx,
    turnCtxMs,
    runRetry: runSpecialistWithRetrySync,
  });
}

function meetingFlowToOrchestrator(
  flow: ReturnType<typeof runMeetingFlow>,
  turnCtx: TurnContext,
  turnCtxMs: number,
  uid: string | undefined,
  extraTrace: AgentTraceStep[] = [],
): OrchestratorResult {
  return finalizeTurn(
    {
      message: flow.message,
      actionCards: flow.actionCards,
      toolUsed: flow.toolUsed,
      viaAgent: "scheduler",
      specialists: ["scheduler"],
      routeSource: flow.routeSource ?? "orchestrator",
      meetingDraft: flow.meetingDraft,
      pendingClarification: flow.pendingClarification,
      routeTrace: [
        ...extraTrace,
        {
          agent: "scheduler",
          tool: flow.toolUsed ?? "create_meeting",
          ok: true,
          latencyMs: 0,
          note: flow.meetingDraft?.step
            ? `meeting_flow:${flow.meetingDraft.step}`
            : "meeting_flow",
        },
      ],
    },
    turnCtx,
    turnCtxMs,
    uid,
  );
}

/** Active meeting draft answers, or new booking intents → Scheduler guided flow. */
function tryMeetingFlowRoute(
  text: string,
  ctx: AssistantContext,
  opts: OrchestrateOptions | Omit<OrchestrateOptions, "intentLlm"> | undefined,
  turnCtx: TurnContext,
  turnCtxMs: number,
  extraTrace: AgentTraceStep[] = [],
): OrchestratorResult | null {
  const draft = opts?.focus?.meetingDraft as MeetingDraft | null | undefined;
  if (shouldContinueMeetingFlow(text, draft)) {
    return meetingFlowToOrchestrator(
      runMeetingFlow(text, ctx, draft),
      turnCtx,
      turnCtxMs,
      opts?.uid,
      extraTrace,
    );
  }
  if (isMeetingBookingIntent(text)) {
    return meetingFlowToOrchestrator(
      runMeetingFlow(text, ctx, null),
      turnCtx,
      turnCtxMs,
      opts?.uid,
      extraTrace,
    );
  }
  return null;
}

/** Sync orchestrator (regex only). */
export function orchestrateAssistantTurnSync(
  userText: string,
  ctx: AssistantContext,
  opts?: Omit<OrchestrateOptions, "intentLlm">,
): OrchestratorResult {
  const text = userText.trim();
  const { turnCtx, buildMs: turnCtxMs } = makeTurnContext(text, ctx, opts);
  const ctxFocused: AssistantContext = opts?.focus ? { ...ctx, focus: opts.focus } : ctx;

  // Active meeting draft answers beat pending clarify / lessons / mail.
  const meetingFirst = tryMeetingFlowRoute(text, ctxFocused, opts, turnCtx, turnCtxMs);
  if (
    meetingFirst &&
    (opts?.focus?.meetingDraft?.status === "collecting" ||
      opts?.focus?.meetingDraft?.status === "summary" ||
      isMeetingBookingIntent(text))
  ) {
    return meetingFirst;
  }

  const pendingHit = tryPendingRoute(text, ctxFocused, opts, turnCtx, turnCtxMs);
  if (pendingHit) return pendingHit;

  const lessonHit = tryLessonShortcut(text, ctxFocused, opts, turnCtx, turnCtxMs);
  if (lessonHit) return lessonHit;

  const multi = detectMultiDelegate(text);
  if (multi) {
    return runMulti(text, ctxFocused, opts?.uid, multi, turnCtx, turnCtxMs, runSpecialistWithRetrySync);
  }

  const focusRef = opts?.focus?.focusedMessageId || ctx.activeEmail?.messageId || ctx.contextRef;
  const ctxWithFocus: AssistantContext = {
    ...ctxFocused,
    ...(focusRef && !ctx.contextRef ? { contextRef: focusRef } : {}),
  };

  const routeStarted = Date.now();
  const now = ctx.now ?? new Date();
  const contextual =
    resolveRelativeDayFollowUp(text, opts?.recentTurns, opts?.focus?.lastDate, now) ??
    resolveBriefingFollowUp(text, opts?.recentTurns, now) ??
    resolveContextRoute(text, ctxWithFocus, opts?.recentTurns);
  const lower = normalizeIntentText(text);
  const dayPlan =
    !contextual && wantsDailyBriefing(lower)
      ? ({
          tool: "daily_briefing" as const,
          args: {
            date: parseBriefingDateArg(lower, now) ?? briefingDateFromText(lower),
          },
        } satisfies ReturnType<typeof regexRouteIntent>)
      : null;
  const fallback =
    contextual ?? dayPlan ?? regexRouteIntent(text, { contextRef: focusRef, now });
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
        tool:
          fallback.tool === "recap"
            ? "offline_recap"
            : contextual
              ? contextual.tool === "daily_briefing"
                ? "relative_day"
                : "context_route"
              : dayPlan
                ? "day_plan_route"
                : "regex_route",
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

  // Merge focus into ctx so handlers see clarifyCount / pending.
  const ctxFocused: AssistantContext = opts?.focus ? { ...ctx, focus: opts.focus } : ctx;

  // Continue an open meeting draft before pending/Gemini (answers are not mail).
  const meetingContinue = tryMeetingFlowRoute(
    text,
    ctxFocused,
    opts,
    turnCtx,
    turnCtxMs,
    [{ agent: "iselle", tool: "meeting_flow_continue", ok: true, latencyMs: 0 }],
  );
  if (
    meetingContinue &&
    (opts?.focus?.meetingDraft?.status === "collecting" ||
      opts?.focus?.meetingDraft?.status === "summary")
  ) {
    return meetingContinue;
  }
  if (!opts?.intentLlm && meetingContinue && isMeetingBookingIntent(text)) {
    return meetingContinue;
  }

  const pendingHit = tryPendingRoute(text, ctxFocused, opts, turnCtx, turnCtxMs);
  if (pendingHit) return pendingHit;

  const lessonHit = tryLessonShortcut(text, ctxFocused, opts, turnCtx, turnCtxMs);
  if (lessonHit) return lessonHit;

  const routeStarted = Date.now();
  const llm = opts?.intentLlm;
  const baseTrace: AgentTraceStep[] = [];
  if (!llm) {
    baseTrace.push({
      agent: "iselle",
      tool: "llm_available",
      ok: false,
      latencyMs: 0,
      note: "false",
    });
  }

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
      baseTrace.push({
        agent: "iselle",
        tool: "llm_route",
        ok: decision.kind !== "failed",
        latencyMs: Date.now() - routeStarted,
        note: decision.kind === "failed" ? decision.error : decision.kind,
      });

      if (decision.kind === "text") {
        const blurb =
          /i can brief|here — i can|what should we tackle|try:|i can help with|what would you like to do\??$/i.test(
            decision.text.trim(),
          );
        // Blurb after a briefing/list → fall through to offline last-result route
        const hasList = Boolean(
          opts?.focus?.lastResult?.emails?.length || opts?.focus?.lastResult?.events?.length,
        );
        if (!blurb || !hasList) {
          if (!blurb) {
            const composed = composeIselleReply([], ctxFocused, { directText: decision.text });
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
                  ...baseTrace,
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
        }
      } else if (decision.kind !== "failed") {
        let calls = normalizeToolCalls(decision);
        // Never serve generic clarify/chat when a last list exists — rank instead.
        if (
          calls?.length &&
          (opts?.focus?.lastResult?.emails?.length || opts?.focus?.lastResult?.events?.length) &&
          calls.every((c) => c.name === "general_chat" || c.name === "ask_clarification")
        ) {
          calls = [{ name: "prioritize_emails", args: { focus: "emails" } }];
        }
        if (calls && calls.length > 0) {
          // Meeting booking → never Mail / briefing; start guided Scheduler flow.
          if (
            isMeetingBookingIntent(text) &&
            calls.some((c) => isToolName(c.name) && MEETING_REROUTE_FROM.has(c.name))
          ) {
            const from = calls
              .filter((c) => isToolName(c.name) && MEETING_REROUTE_FROM.has(c.name))
              .map((c) => c.name)
              .join("+");
            return meetingFlowToOrchestrator(
              runMeetingFlow(text, ctxFocused, opts?.focus?.meetingDraft ?? null),
              turnCtx,
              turnCtxMs,
              opts?.uid,
              [
                ...baseTrace,
                {
                  agent: "iselle",
                  tool: "meeting_intent_reroute",
                  ok: true,
                  latencyMs: Date.now() - routeStarted,
                  note: `from:${from}`,
                },
              ],
            );
          }
          // Bare "schedule a meeting" with no day/time → guided flow even if model
          // picked create_meeting/find_free_slots without enough slots.
          if (
            isMeetingBookingIntent(text) &&
            !/\b(today|tomorrow|heute|morgen|monday|tuesday|wednesday|thursday|friday|\d{1,2}[:.]\d{2})\b/i.test(
              text,
            ) &&
            calls.every(
              (c) =>
                c.name === "create_meeting" ||
                c.name === "find_free_slots" ||
                c.name === "ask_clarification",
            )
          ) {
            return meetingFlowToOrchestrator(
              runMeetingFlow(text, ctxFocused, opts?.focus?.meetingDraft ?? null),
              turnCtx,
              turnCtxMs,
              opts?.uid,
              [
                ...baseTrace,
                {
                  agent: "iselle",
                  tool: "meeting_intent_reroute",
                  ok: true,
                  latencyMs: Date.now() - routeStarted,
                  note: `from:${calls.map((c) => c.name).join("+")}`,
                },
              ],
            );
          }
          return executeLlmDomainCalls({
            text,
            ctx: ctxFocused,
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
    } catch (e) {
      baseTrace.push({
        agent: "iselle",
        tool: "llm_failed_fallback",
        ok: false,
        latencyMs: Date.now() - routeStarted,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  // Offline / LLM-fail path: meeting flow, multi-delegate, briefing follow-up, context, day-plan, regex.
  const meetingOffline = tryMeetingFlowRoute(text, ctxFocused, opts, turnCtx, turnCtxMs, baseTrace);
  if (meetingOffline) return meetingOffline;

  const multi = detectMultiDelegate(text);
  if (multi) {
    return runMulti(text, ctxFocused, opts?.uid, multi, turnCtx, turnCtxMs, runSpecialistWithRetrySync);
  }

  const focusRef = opts?.focus?.focusedMessageId || ctx.activeEmail?.messageId || ctx.contextRef;
  const ctxWithFocus: AssistantContext = {
    ...ctxFocused,
    ...(focusRef && !ctx.contextRef ? { contextRef: focusRef } : {}),
  };

  const trace: AgentTraceStep[] = [...baseTrace];
  const lower = normalizeIntentText(text);
  const now = ctx.now ?? new Date();
  const contextual =
    resolveRelativeDayFollowUp(text, opts?.recentTurns, opts?.focus?.lastDate, now) ??
    resolveBriefingFollowUp(text, opts?.recentTurns, now) ??
    resolveContextRoute(text, ctxWithFocus, opts?.recentTurns);
  const dayPlan =
    !contextual && wantsDailyBriefing(lower)
      ? ({
          tool: "daily_briefing" as const,
          args: {
            date: parseBriefingDateArg(lower, now) ?? briefingDateFromText(lower),
          },
        } satisfies ReturnType<typeof regexRouteIntent>)
      : null;
  const fallback =
    contextual ??
    dayPlan ??
    regexRouteIntent(text, { contextRef: focusRef, now });
  const agent = specialistForTool(fallback.tool, text) ?? "iselle";
  const routeTool =
    fallback.tool === "recap"
      ? "offline_recap"
      : contextual
        ? contextual.tool === "daily_briefing"
          ? "relative_day"
          : "context_route"
        : dayPlan
          ? "day_plan_route"
          : "regex_route";
  trace.push({
    agent: "iselle",
    tool: routeTool,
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
