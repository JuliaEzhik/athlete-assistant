import {
  composeIselleReply,
  runSpecialist,
  specialistForTool,
  type AgentTraceStep,
  type OrchestratorResult,
  type SpecialistId,
  type SpecialistResult,
} from "../agents/index.ts";
import type { AssistantContext } from "./assistantTypes.ts";
import { clarifyingQuestion, runToolHandler } from "./tools/handlers.ts";
import { resolveBriefingFollowUp } from "./tools/briefingFollowUp.ts";
import { resolveContextRoute } from "./tools/contextRoute.ts";
import { logIntentRoute } from "./tools/intentLog.ts";
import { buildIntentSystemPrompt, type IntentLlm } from "./tools/intentRouter.ts";
import {
  briefingDateFromText,
  normalizeIntentText,
  regexRouteIntent,
  wantsDailyBriefing,
} from "./tools/regexFallback.ts";
import type { ToolName } from "./tools/registry.ts";
import { validateToolArgs } from "./tools/zodSchemas.ts";
import {
  isManagerToolName,
  toManagerGeminiDeclarations,
  type ManagerToolName,
} from "./managerTools.ts";
import { appendAgentLog } from "./agentLogs.ts";

const SPECIALIST_TIMEOUT_MS = 8_000;

export interface OrchestrateOptions {
  intentLlm?: IntentLlm | null;
  uid?: string;
  recentTurns?: Array<{ role: string; text: string; sources?: string[] }>;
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

function briefingToolFromHint(hint?: string): ToolName {
  if (hint === "meeting_prep") return "general_chat";
  return "daily_briefing";
}

function resolveSpecialistTool(
  agent: SpecialistId,
  toolHint: string | undefined,
  fallbackTool: ToolName,
): ToolName {
  if (agent === "briefing") return briefingToolFromHint(toolHint);
  if (toolHint && specialistForTool(toolHint as ToolName) === agent) {
    return toolHint as ToolName;
  }
  return fallbackTool;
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

function managerGoalToSpecialist(
  manager: ManagerToolName,
  args: Record<string, unknown>,
  userText: string,
): { agent: SpecialistId | "iselle"; tool: ToolName; args: Record<string, unknown> } {
  if (manager === "answer_directly") {
    return {
      agent: "iselle",
      tool: "general_chat",
      args: { replyHint: String(args.replyHint ?? "greeting") },
    };
  }
  if (manager === "delegate_scheduler") {
    const hint = args.toolHint ? String(args.toolHint) : undefined;
    const fallback = regexRouteIntent(String(args.goal ?? userText));
    const tool = resolveSpecialistTool(
      "scheduler",
      hint,
      specialistForTool(fallback.tool, userText) === "scheduler" ? fallback.tool : "find_free_slots",
    );
    // Prefer explicit specialist args from the manager when present (e.g. incomplete create_meeting).
    const { goal: _g, toolHint: _t, ...rest } = args;
    const hasExplicit = Object.keys(rest).length > 0;
    return {
      agent: "scheduler",
      tool,
      args: hasExplicit ? (rest as Record<string, unknown>) : fallback.args,
    };
  }
  if (manager === "delegate_mail") {
    const hint = args.toolHint ? String(args.toolHint) : undefined;
    const fallback = regexRouteIntent(String(args.goal ?? userText));
    const tool = resolveSpecialistTool(
      "mail",
      hint,
      specialistForTool(fallback.tool, userText) === "mail" ? fallback.tool : "search_email",
    );
    const { goal: _g, toolHint: _t, ...rest } = args;
    const hasExplicit = Object.keys(rest).length > 0;
    return {
      agent: "mail",
      tool,
      args: hasExplicit ? (rest as Record<string, unknown>) : fallback.args,
    };
  }
  const hint = args.toolHint ? String(args.toolHint) : undefined;
  const tool = resolveSpecialistTool("briefing", hint, "daily_briefing");
  const date = /\btomorrow\b|\bmorgen\b/i.test(userText) ? "tomorrow" : "today";
  return {
    agent: "briefing",
    tool,
    args: tool === "daily_briefing" ? { date } : { replyHint: "meeting_prep" },
  };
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
  runRetry: (
    agent: SpecialistId,
    tool: ToolName,
    args: unknown,
    ctx: AssistantContext,
    userText: string,
  ) => { results: SpecialistResult[]; steps: AgentTraceStep[] };
}): OrchestratorResult {
  const { text, ctx, uid, specialistPlan, trace, runRetry } = input;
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
    return {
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
    };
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
    const out: OrchestratorResult = {
      ...direct,
      toolUsed: specialistPlan.tool,
      viaAgent: "iselle",
      routeSource,
      routeTrace: [...trace],
    };
    appendAgentLog(uid, out);
    return out;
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
    const out: OrchestratorResult = {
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
    };
    appendAgentLog(uid, out);
    return out;
  }

  const composed = composeIselleReply(results, ctx);
  const out: OrchestratorResult = {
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
  };
  appendAgentLog(uid, out);
  return out;
}

function runMulti(
  text: string,
  ctx: AssistantContext,
  uid: string | undefined,
  multi: NonNullable<ReturnType<typeof detectMultiDelegate>>,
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
  const out: OrchestratorResult = {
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
  };
  appendAgentLog(uid, out);
  return out;
}

/** Sync orchestrator (regex only). */
export function orchestrateAssistantTurnSync(
  userText: string,
  ctx: AssistantContext,
  opts?: Omit<OrchestrateOptions, "intentLlm">,
): OrchestratorResult {
  const text = userText.trim();
  const multi = detectMultiDelegate(text);
  if (multi) return runMulti(text, ctx, opts?.uid, multi, runSpecialistWithRetrySync);

  const routeStarted = Date.now();
  const contextual =
    resolveBriefingFollowUp(text, opts?.recentTurns, ctx.now ?? new Date()) ??
    resolveContextRoute(text, ctx, opts?.recentTurns);
  const lower = normalizeIntentText(text);
  const dayPlan =
    !contextual && wantsDailyBriefing(lower)
      ? ({
          tool: "daily_briefing" as const,
          args: { date: briefingDateFromText(lower) },
        } satisfies ReturnType<typeof regexRouteIntent>)
      : null;
  const fallback = contextual ?? dayPlan ?? regexRouteIntent(text, { contextRef: ctx.contextRef });
  const agent = specialistForTool(fallback.tool, text) ?? "iselle";
  return finishPlan({
    text,
    ctx,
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
    runRetry: runSpecialistWithRetrySync,
  });
}

/**
 * Iselle orchestrator: route → specialist(s) (max 1 hop) → validate → action cards → reply.
 */
export async function orchestrateAssistantTurn(
  userText: string,
  ctx: AssistantContext,
  opts?: OrchestrateOptions,
): Promise<OrchestratorResult> {
  const text = userText.trim();
  const multi = detectMultiDelegate(text);
  if (multi) {
    // Async path still uses sync specialists under the hood with timeout wrappers.
    const results: SpecialistResult[] = [];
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
    for (const job of multi) {
      const { results: r, steps } = await runSpecialistWithRetryAsync(
        job.agent,
        job.tool,
        job.args,
        ctx,
        text,
      );
      trace.push(...steps);
      results.push(...r);
    }
    trace[0]!.latencyMs = Date.now() - routeStarted;
    const composed = composeIselleReply(results, ctx);
    const out: OrchestratorResult = {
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
    };
    appendAgentLog(opts?.uid, out);
    return out;
  }

  const routeStarted = Date.now();
  const trace: AgentTraceStep[] = [];
  let specialistPlan: {
    agent: SpecialistId | "iselle";
    tool: ToolName;
    args: Record<string, unknown>;
    source: "llm" | "regex" | "clarify" | "orchestrator";
  } | null = null;

  const lower = normalizeIntentText(text);

  // Prefer chat history + inbox context over LLM misfires (incl. “and for Dec 5?” after a briefing).
  const contextual =
    resolveBriefingFollowUp(text, opts?.recentTurns, ctx.now ?? new Date()) ??
    resolveContextRoute(text, ctx, opts?.recentTurns);
  if (contextual) {
    const agent = specialistForTool(contextual.tool, text) ?? "iselle";
    specialistPlan = {
      agent,
      tool: contextual.tool,
      args: contextual.args,
      source: "orchestrator",
    };
    trace.push({
      agent: "iselle",
      tool: contextual.tool === "daily_briefing" ? "briefing_followup" : "context_route",
      ok: true,
      latencyMs: Date.now() - routeStarted,
      note: `${agent}:${contextual.tool}`,
    });
  }

  // Day-plan asks: route deterministically BEFORE Gemini — models often answer_directly with a help blurb.
  if (!specialistPlan && wantsDailyBriefing(lower)) {
    specialistPlan = {
      agent: "briefing",
      tool: "daily_briefing",
      args: { date: briefingDateFromText(lower) },
      source: "orchestrator",
    };
    trace.push({
      agent: "iselle",
      tool: "day_plan_route",
      ok: true,
      latencyMs: Date.now() - routeStarted,
      note: `briefing:daily_briefing:${briefingDateFromText(lower)}`,
    });
  }

  const llm = opts?.intentLlm;
  if (!specialistPlan && llm) {
    try {
      const historyBits = (opts?.recentTurns ?? [])
        .slice(-6)
        .map((t) => `${t.role}: ${t.text.slice(0, 220)}`)
        .join("\n");
      const decision = await llm.route({
        userText: text,
        systemPrompt: [
          buildIntentSystemPrompt({
            now: ctx.now ?? new Date(),
            timeZone: ctx.timeZone ?? "Europe/Berlin",
          }),
          `You are the Iselle manager. Call exactly one tool:`,
          `delegate_scheduler, delegate_mail, delegate_briefing, or answer_directly.`,
          `Never call calendar/mail tools yourself — specialists do that.`,
          `For day plans / agendas / “what’s on tomorrow” always delegate_briefing — never answer_directly.`,
          `Short follow-ups that only change the day (“and for 5th of December”, “what about Monday”) continue the previous briefing via delegate_briefing.`,
          `EN/DE/RU casual phrasing is fine.`,
          historyBits ? `Recent chat:\n${historyBits}` : null,
        ]
          .filter(Boolean)
          .join("\n"),
        tools: toManagerGeminiDeclarations(),
      });
      if (decision.kind === "text") {
        const blurb =
          /i can brief|here — i can|what should we tackle|try:|chief of staff/i.test(
            decision.text,
          );
        // Capability blurbs are not real answers — fall through to regex.
        if (!blurb) {
          const composed = composeIselleReply([], ctx, { directText: decision.text });
          const out: OrchestratorResult = {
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
                tool: "answer_directly",
                ok: true,
                latencyMs: Date.now() - routeStarted,
              },
            ],
          };
          appendAgentLog(opts?.uid, out);
          return out;
        }
        trace.push({
          agent: "iselle",
          tool: "answer_directly",
          ok: false,
          latencyMs: Date.now() - routeStarted,
          note: "ignored_capability_blurb",
        });
      }
      if (!specialistPlan && decision.kind === "tool_call" && isManagerToolName(decision.name)) {
        const mapped = managerGoalToSpecialist(decision.name, decision.args, text);
        specialistPlan = { ...mapped, source: "llm" };
        trace.push({
          agent: "iselle",
          tool: decision.name,
          ok: true,
          latencyMs: Date.now() - routeStarted,
          note: mapped.agent,
        });
      }
    } catch (e) {
      trace.push({
        agent: "iselle",
        ok: false,
        latencyMs: Date.now() - routeStarted,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  if (!specialistPlan) {
    const fallback = regexRouteIntent(text, { contextRef: ctx.contextRef });
    const agent = specialistForTool(fallback.tool, text) ?? "iselle";
    specialistPlan = {
      agent,
      tool: fallback.tool,
      args: fallback.args,
      source: "regex",
    };
    trace.push({
      agent: "iselle",
      tool: "regex_route",
      ok: true,
      latencyMs: Date.now() - routeStarted,
      note: `${specialistPlan.agent}:${specialistPlan.tool}`,
    });
  }

  // Use async retry wrapper so timeouts apply when LLM path is active.
  const validated = validateToolArgs(specialistPlan.tool, specialistPlan.args);
  if (!validated.ok) {
    const q = clarifyingQuestion(specialistPlan.tool, validated.missing);
    return {
      message: { role: "assistant", text: q, sources: [], contextRef: ctx.contextRef },
      actionCards: [],
      toolUsed: specialistPlan.tool,
      viaAgent: specialistPlan.agent === "iselle" ? "iselle" : specialistPlan.agent,
      routeSource: "clarify",
      routeTrace: trace,
    };
  }

  if (specialistPlan.agent === "iselle") {
    return finishPlan({
      text,
      ctx,
      uid: opts?.uid,
      specialistPlan,
      trace,
      runRetry: runSpecialistWithRetrySync,
    });
  }

  logIntentRoute({
    userText: text,
    tool: specialistPlan.tool,
    args: validated.data as Record<string, unknown>,
    source: specialistPlan.source === "llm" ? "llm" : "regex",
  });

  const { results, steps } = await runSpecialistWithRetryAsync(
    specialistPlan.agent,
    specialistPlan.tool,
    validated.data,
    ctx,
    text,
  );
  trace.push(...steps);
  if (results.length === 0) {
    const out: OrchestratorResult = {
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
      routeTrace: trace,
    };
    appendAgentLog(opts?.uid, out);
    return out;
  }
  const composed = composeIselleReply(results, ctx);
  const asyncRouteSource: OrchestratorResult["routeSource"] =
    specialistPlan.source === "llm"
      ? "llm"
      : specialistPlan.source === "orchestrator"
        ? "orchestrator"
        : "regex";
  const out: OrchestratorResult = {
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
    routeSource: asyncRouteSource,
    routeTrace: trace,
  };
  appendAgentLog(opts?.uid, out);
  return out;
}
