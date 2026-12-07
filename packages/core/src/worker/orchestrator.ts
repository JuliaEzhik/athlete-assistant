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
  isAmbiguousPlanChangeAsk,
  parseBriefingDateArg,
  resolveBriefingFollowUp,
  resolveRelativeDayFollowUp,
  wasBriefingContext,
} from "./tools/briefingFollowUp.ts";
import { lastAssistantText } from "./tools/contextRoute.ts";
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
import { isDraftRefineRequest } from "./draftReply.ts";
import {
  briefingDateFromText,
  isSlotDurationAsk,
  normalizeIntentText,
  parseDurationMinutes,
  regexRouteIntent,
  resolveRecapArgs,
  wantsDailyBriefing,
  type RegexEventHint,
} from "./tools/regexFallback.ts";

function eventHintsForRoute(ctx: { events?: Array<{ title: string; attendees?: string[]; start?: string }> }): RegexEventHint[] | undefined {
  if (!ctx.events?.length) return undefined;
  return ctx.events.map((e) => ({
    title: e.title,
    attendees: e.attendees,
    start: e.start,
  }));
}
import {
  isMeetingBookingIntent,
  isMeetingConfirmSkip,
  isMeetingFlowCancel,
  isMeetingRebookAsk,
  isMeetingTopicSwitch,
  meetingDraftFromLastCreated,
  resumeMeetingDraft,
  runMeetingFlow,
  shouldContinueMeetingFlow,
  type MeetingDraft,
} from "./meetingFlow.ts";
import {
  isPostCreateEditAsk,
  parseEditEventIntent,
  runEditEvent,
  type LastCreatedEvent,
} from "./editEvent.ts";
import {
  isCalendarOrientedFollowUp,
  parseListOrdinal,
  resolveOrdinalTarget,
  wantsNextMeetingBrief,
} from "./context/lastResult.ts";
import {
  shouldContinueTrackReply,
  trackReplyQuery,
  wantsTrackReply,
} from "./trackReply.ts";
import {
  isOpenComposeAsk,
  isBareComposePrompt,
  isComposeCancel,
  isOtherDomainIntent,
  parseComposeSlots,
  shouldContinueCompose,
  wantsComposeEmail,
  wantsReuseLastEmail,
  type ComposeDraft,
} from "./composeEmail.ts";
import { isToolName, toGeminiFunctionDeclarations, type ToolName } from "./tools/registry.ts";
import { validateToolArgs } from "./tools/zodSchemas.ts";
import { appendAgentLog } from "./agentLogs.ts";
import { isUnderstandV2Enabled } from "./understandV2.ts";
import { freshFocusForStarter, matchStarterPrompt } from "./starterPrompts.ts";
import { hasPinnedEmail, runEmailStarter, runReminderChip } from "./emailStarters.ts";
import {
  planFromUnderstanding,
  planToToolCall,
  type Understanding,
} from "./tools/planFromUnderstanding.ts";
import { regexUnderstand } from "./tools/regexUnderstand.ts";

/** ≤3 words / yes-no / ordinals / times — continue open state under understand_v2. */
function isV2ShortFastPathAnswer(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  const words = t.split(/\s+/).filter(Boolean).length;
  if (words <= 3) return true;
  if (
    /^(yes|yep|yeah|y|ja|jo|ok|okay|no|nope|nein|confirm|bestätigen|bestaetigen|passt(?:\s+so)?|book it|yes,?\s*book it|looks good|sounds good|ja,?\s*so passt das|perfekt,?\s*so|sieht gut aus|buchen|nimm(?:\s+das)?|take it|cancel|absagen|abbrechen|never ?mind|doch nicht|nö)[.!]*$/i.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /^(the\s+)?(first|second|third|1st|2nd|3rd|erste[rn]?|zweite[rn]?|dritte[rn]?|erste|zweite|dritte)(\s+one)?[.!]*$/i.test(
      t,
    )
  ) {
    return true;
  }
  if (/^([01]?\d|2[0-3])([:.][0-5]\d)?\s*(uhr|am|pm)?$/i.test(t)) return true;
  if (/^\d+$/.test(t)) return true;
  return false;
}

function isV2BackCommand(text: string): boolean {
  return /^(back to the meeting|zurück zum meeting|zurueck zum meeting|back_to_meeting|back to the draft|zurück zum entwurf|zurueck zum entwurf|back_to_draft)[.!]*$/i.test(
    text.trim(),
  );
}

function isV2CommandOrFiller(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (/^\/\w+/.test(t)) return true;
  if (
    /^(hi|hey|hello|hallo|moin|servus|hiya|good (morning|afternoon|evening)|guten (morgen|tag|abend))[.!]*$/i.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /^(thanks|thank you|thx|ty|danke|dankeschön|merci|super|perfekt|cool|nice|ok|okay|passt|👍|👌|✅|🙏|❤️|❤)[.!]*$/iu.test(
      t,
    )
  ) {
    return true;
  }
  return false;
}

/** Park open compose/meeting/pending when understand says new_request. */
function parkOpenStateForNewRequest(
  understanding: Understanding,
  focus: ConversationFocus | undefined,
): {
  parkedComposeDraft?: ComposeDraft | null;
  parkedMeetingDraft?: MeetingDraft | null;
  parkedPending?: PendingClarification | string | null;
  composeDraft?: null;
  meetingDraft?: null;
  backChip?: { label: string; value: string };
  clearedFocus?: ConversationFocus;
} {
  if (understanding.continuation !== "new_request" || !focus) return {};
  const langDe = understanding.language === "de";
  const out: {
    parkedComposeDraft?: ComposeDraft | null;
    parkedMeetingDraft?: MeetingDraft | null;
    parkedPending?: PendingClarification | string | null;
    composeDraft?: null;
    meetingDraft?: null;
    backChip?: { label: string; value: string };
    clearedFocus?: ConversationFocus;
  } = {};
  let cleared: ConversationFocus = { ...focus };

  if (focus.composeDraft) {
    out.parkedComposeDraft = focus.composeDraft;
    out.composeDraft = null;
    cleared = { ...cleared, composeDraft: undefined };
    out.backChip = {
      label: langDe ? "Zurück zum Entwurf" : "Back to the draft",
      value: "back_to_draft",
    };
  }
  const openMeeting =
    focus.meetingDraft &&
    (focus.meetingDraft.status === "collecting" || focus.meetingDraft.status === "summary")
      ? focus.meetingDraft
      : null;
  if (openMeeting) {
    out.parkedMeetingDraft = openMeeting;
    out.meetingDraft = null;
    cleared = { ...cleared, meetingDraft: undefined };
    if (!out.backChip) {
      out.backChip = {
        label: langDe ? "Zurück zum Meeting" : "Back to the meeting",
        value: "back_to_meeting",
      };
    }
  }
  if (focus.pendingClarification) {
    out.parkedPending = focus.pendingClarification;
    cleared = { ...cleared, pendingClarification: undefined };
  }
  out.clearedFocus = cleared;
  return out;
}

function attachParkAndChip(
  result: OrchestratorResult,
  park: ReturnType<typeof parkOpenStateForNewRequest>,
): OrchestratorResult {
  if (!park.backChip && park.parkedComposeDraft === undefined && park.parkedMeetingDraft === undefined) {
    return {
      ...result,
      ...(park.parkedPending !== undefined ? { parkedPending: park.parkedPending } : {}),
      ...(park.composeDraft === null ? { composeDraft: null } : {}),
      ...(park.meetingDraft === null ? { meetingDraft: null } : {}),
    };
  }
  const chips = [
    ...(result.message.clarifyOptions ?? []),
    ...(park.backChip ? [park.backChip] : []),
  ];
  return {
    ...result,
    ...(park.parkedComposeDraft !== undefined
      ? { parkedComposeDraft: park.parkedComposeDraft }
      : {}),
    ...(park.parkedMeetingDraft !== undefined
      ? { parkedMeetingDraft: park.parkedMeetingDraft }
      : {}),
    ...(park.parkedPending !== undefined ? { parkedPending: park.parkedPending } : {}),
    ...(park.composeDraft === null ? { composeDraft: null } : {}),
    ...(park.meetingDraft === null ? { meetingDraft: null } : {}),
    message: {
      ...result.message,
      clarifyOptions: chips.length ? chips : result.message.clarifyOptions,
    },
  };
}

/**
 * understand_v2 fast-path only: short continues, confirm/cancel, back commands, filler.
 * Full utterances return null so regexUnderstand / Gemini decide.
 */
function tryUnderstandV2FastPath(
  text: string,
  ctx: AssistantContext,
  opts: OrchestrateOptions | Omit<OrchestrateOptions, "intentLlm"> | undefined,
  turnCtx: TurnContext,
  turnCtxMs: number,
): OrchestratorResult | null {
  const focus = opts?.focus;
  const parkedMeeting = focus?.parkedMeetingDraft as MeetingDraft | null | undefined;
  const parkedCompose = focus?.parkedComposeDraft;

  // Restore parked meeting / compose
  if (isV2BackCommand(text)) {
    if (
      parkedMeeting &&
      /^(back to the meeting|zurück zum meeting|zurueck zum meeting|back_to_meeting)[.!]*$/i.test(
        text.trim(),
      )
    ) {
      return tryMeetingFlowRoute(text, ctx, opts, turnCtx, turnCtxMs, [
        { agent: "iselle", tool: "back_to_meeting", ok: true, latencyMs: 0 },
      ]);
    }
    if (
      parkedCompose &&
      /^(back to the draft|zurück zum entwurf|zurueck zum entwurf|back_to_draft)[.!]*$/i.test(
        text.trim(),
      )
    ) {
      const langDe = /\b(zurück|entwurf)\b/i.test(text);
      const askWho = !parkedCompose.to;
      const askWhat = Boolean(parkedCompose.to) && !parkedCompose.intent && !parkedCompose.body;
      const prompt = askWho
        ? langDe
          ? "Weiter mit dem Entwurf — an wen soll die Mail?"
          : "Back to the draft — who should it go to?"
        : askWhat
          ? langDe
            ? `Weiter mit dem Entwurf an ${parkedCompose.toName ?? parkedCompose.to} — was soll drinstehen?`
            : `Back to the draft to ${parkedCompose.toName ?? parkedCompose.to} — what should it say?`
          : langDe
            ? "Weiter mit dem Entwurf."
            : "Back to the draft.";
      return finalizeTurn(
        {
          message: { role: "assistant", text: prompt },
          actionCards: [],
          toolUsed: "compose_email",
          viaAgent: "mail",
          specialists: ["mail"],
          routeSource: "orchestrator",
          routeTrace: [{ agent: "iselle", tool: "back_to_draft", ok: true, latencyMs: 0 }],
          composeDraft: parkedCompose,
          parkedComposeDraft: null,
        },
        turnCtx,
        turnCtxMs,
        opts?.uid,
      );
    }
  }

  const allowContinue =
    isV2ShortFastPathAnswer(text) ||
    isComposeCancel(text) ||
    isMeetingConfirmSkip(text) ||
    isMeetingFlowCancel(text) ||
    isV2CommandOrFiller(text);

  // Open meeting draft: any reply that isn't a clear topic switch is a step answer or edit.
  const openMeeting = focus?.meetingDraft as MeetingDraft | null | undefined;
  if (
    openMeeting &&
    (openMeeting.status === "collecting" || openMeeting.status === "summary") &&
    !isV2CommandOrFiller(text) &&
    shouldContinueMeetingFlow(text, openMeeting)
  ) {
    const hit = tryMeetingFlowRoute(text, ctx, opts, turnCtx, turnCtxMs, [
      { agent: "iselle", tool: "meeting_flow_continue", ok: true, latencyMs: 0 },
    ]);
    if (hit) return hit;
  }

  // "Who should it go to / what should it say?" — any length of reply fills the draft.
  if (
    isOpenComposeAsk(focus?.composeDraft) &&
    !isV2CommandOrFiller(text) &&
    shouldContinueCompose(text, focus?.composeDraft)
  ) {
    const hit = tryComposeEmailRoute(text, ctx, opts, turnCtx, turnCtxMs, [
      { agent: "iselle", tool: "compose_content", ok: true, latencyMs: 0 },
    ]);
    if (hit) return hit;
  }

  if (!allowContinue) return null;

  // Confirm/cancel / short answer while meeting draft open
  const draft = focus?.meetingDraft as MeetingDraft | null | undefined;
  if (
    draft &&
    (draft.status === "collecting" || draft.status === "summary") &&
    (isV2ShortFastPathAnswer(text) ||
      isMeetingConfirmSkip(text) ||
      isMeetingFlowCancel(text)) &&
    shouldContinueMeetingFlow(text, draft)
  ) {
    const hit = tryMeetingFlowRoute(text, ctx, opts, turnCtx, turnCtxMs, [
      { agent: "iselle", tool: "meeting_flow_fastpath", ok: true, latencyMs: 0 },
    ]);
    if (hit) return hit;
  }

  // Short compose continues / cancel
  if (
    focus?.composeDraft &&
    (isComposeCancel(text) ||
      (shouldContinueCompose(text, focus.composeDraft) && isV2ShortFastPathAnswer(text)))
  ) {
    const hit = tryComposeEmailRoute(text, ctx, opts, turnCtx, turnCtxMs, [
      { agent: "iselle", tool: "compose_fastpath", ok: true, latencyMs: 0 },
    ]);
    if (hit) return hit;
  }

  // Chip / ordinal / yes-no while pendingClarification or lastResult list on screen
  if (
    (focus?.pendingClarification ||
      focus?.lastResult?.emails?.length ||
      focus?.lastResult?.events?.length) &&
    isV2ShortFastPathAnswer(text)
  ) {
    if (focus?.pendingClarification) {
      const hit = tryPendingRoute(text, ctx, opts, turnCtx, turnCtxMs);
      if (hit) return hit;
    }
    const cal = tryCalendarFollowUpRoute(text, ctx, opts, turnCtx, turnCtxMs, [
      { agent: "iselle", tool: "calendar_fastpath", ok: true, latencyMs: 0 },
    ]);
    if (cal) return cal;
  }

  // Filler / greetings / commands — leave for regexUnderstand (confidence 1)
  return null;
}

/** Offline understand_v2: regexUnderstand → park → plan → finish. */
function runUnderstandV2Offline(
  text: string,
  ctx: AssistantContext,
  opts: OrchestrateOptions | Omit<OrchestrateOptions, "intentLlm"> | undefined,
  turnCtx: TurnContext,
  turnCtxMs: number,
  extraTrace: AgentTraceStep[] = [],
): OrchestratorResult {
  const now = ctx.now ?? new Date();
  const routeStarted = Date.now();
  const understanding = regexUnderstand(text, opts?.focus, now);
  const park = parkOpenStateForNewRequest(understanding, opts?.focus);
  const focusForPlan = park.clearedFocus ?? opts?.focus;
  const ctxWithFocus: AssistantContext = {
    ...ctx,
    focus: focusForPlan,
  };
  const planned = planToToolCall(
    planFromUnderstanding(understanding, {
      focus: focusForPlan,
      now,
      userText: text,
    }),
  );

  // Fast-path confirm/cancel of open card that slipped through as smalltalk → meeting continue
  if (
    understanding.confidence >= 1 &&
    understanding.continuation === "answers_open_question" &&
    opts?.focus?.meetingDraft &&
    (isMeetingConfirmSkip(text) || isMeetingFlowCancel(text) || isV2ShortFastPathAnswer(text))
  ) {
    const hit = tryMeetingFlowRoute(text, ctx, opts, turnCtx, turnCtxMs, [
      { agent: "iselle", tool: "meeting_confirm_fastpath", ok: true, latencyMs: 0 },
    ]);
    if (hit) return hit;
  }

  const agent = specialistForTool(planned.tool, text) ?? "iselle";
  const v2Trace: AgentTraceStep[] = [
    ...extraTrace,
    {
      agent: "iselle",
      tool: "understand_v2_offline",
      ok: true,
      latencyMs: Date.now() - routeStarted,
      note: `${agent}:${planned.tool}:${understanding.intent}:${understanding.continuation}`,
    },
  ];

  // Guided meeting flow still owns booking under v2 (not the bare create_meeting card).
  if (planned.tool === "create_meeting" || understanding.intent === "book_meeting") {
    const meetingOut = meetingFlowToOrchestrator(
      runMeetingFlow(text, ctxWithFocus, null),
      turnCtx,
      turnCtxMs,
      opts?.uid,
      v2Trace,
      { userText: text, recentTurns: opts?.recentTurns },
    );
    return attachParkAndChip(meetingOut, park);
  }

  const result = finishPlan({
    text,
    ctx: ctxWithFocus,
    uid: opts?.uid,
    specialistPlan: {
      agent,
      tool: planned.tool,
      args: planned.args,
      source: "regex",
    },
    trace: v2Trace,
    turnCtx,
    turnCtxMs,
    runRetry: runSpecialistWithRetrySync,
  });
  return attachParkAndChip(result, park);
}

/**
 * Suggestion chips skip Gemini and open-state shortcuts: a chip is always a
 * fresh request with a known meaning, so route it offline with a clean focus.
 */
function tryStarterPromptRoute(
  text: string,
  ctx: AssistantContext,
  opts: OrchestrateOptions | Omit<OrchestrateOptions, "intentLlm"> | undefined,
): OrchestratorResult | null {
  const reminderChip = runReminderChip(text, ctx);
  if (reminderChip) {
    const { turnCtx, buildMs } = makeTurnContext(text, ctx, opts);
    return finalizeTurn(
      {
        ...reminderChip,
        viaAgent: "scheduler",
        routeSource: "orchestrator",
        routeTrace: [{ agent: "iselle", tool: "reminder_chip", ok: true, latencyMs: 0 }],
      },
      turnCtx,
      buildMs,
      opts?.uid,
    );
  }
  const kind = matchStarterPrompt(text);
  if (!kind) return null;
  if (kind === "email" && !hasPinnedEmail(ctx, opts?.focus)) return null;
  const focus = freshFocusForStarter(opts?.focus, kind);
  const starterOpts = { ...opts, focus };
  const starterCtx: AssistantContext = { ...ctx, focus };
  const { turnCtx, buildMs } = makeTurnContext(text, starterCtx, starterOpts);
  const trace: AgentTraceStep[] = [
    { agent: "iselle", tool: "starter_chip", ok: true, latencyMs: 0, note: kind },
  ];
  if (kind === "email") {
    const direct = runEmailStarter(text, starterCtx);
    if (direct) {
      return finalizeTurn(
        {
          ...direct,
          viaAgent: direct.toolUsed === "set_reminder" ? "scheduler" : "mail",
          routeSource: "orchestrator",
          routeTrace: trace,
        },
        turnCtx,
        buildMs,
        opts?.uid,
      );
    }
  }
  return runUnderstandV2Offline(text, starterCtx, starterOpts, turnCtx, buildMs, trace);
}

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

function normalizeReplyText(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Never send the same assistant reply twice — ask a short follow-up instead. */
function guardIdenticalReply(
  out: OrchestratorResult,
  userText: string,
  recentTurns?: Array<{ role: string; text: string; sources?: string[] }>,
): OrchestratorResult {
  const prev = lastAssistantText(recentTurns);
  if (!prev) return out;
  if (normalizeReplyText(out.message.text) !== normalizeReplyText(prev)) return out;
  const dur = parseDurationMinutes(userText);
  const langDe =
    /\b(ich|eine|stunde|termin|ändern|brauche|nicht|sicher)\b/i.test(userText) ||
    /\b(nicht sicher|tagesplan|posteingang)\b/i.test(prev);
  const hmmish = /^(hmm|hm+|äh+|eh+|asdf)/i.test(userText.trim());
  const slotAsk = isSlotDurationAsk(userText) || dur != null;
  const text = hmmish
    ? langDe
      ? "Noch unklar — Kalender, Posteingang oder eine E-Mail?"
      : "Still not clear — calendar, inbox, or compose an email?"
    : slotAsk
      ? langDe
        ? `Soll ich heute ein ${dur ?? 60}-Minuten-Fenster für ein Meeting oder Fokuszeit suchen?`
        : `Do you want me to find a ${dur ?? 60}-minute slot today for a meeting or focus time?`
      : langDe
        ? "Was soll ich ändern — Dauer, Zeit oder Teilnehmer?"
        : "What should I change — duration, time, or attendees?";
  const clarifyOptions = hmmish
    ? langDe
      ? [
          { label: "Tagesplan", value: "Was ist heute wichtig?" },
          { label: "Posteingang", value: "Welche Mails brauchen mich?" },
          { label: "E-Mail schreiben", value: "E-Mail schreiben" },
        ]
      : [
          { label: "Today's plan", value: "What's urgent today?" },
          { label: "Inbox", value: "what needs me in my inbox?" },
          { label: "Write an email", value: "Write an email" },
        ]
    : slotAsk
      ? langDe
        ? [
            { label: "Meeting", value: "schedule a meeting" },
            { label: "Fokuszeit", value: "Focus time" },
          ]
        : [
            { label: "Meeting", value: "schedule a meeting" },
            { label: "Focus time", value: "Focus time" },
          ]
      : langDe
        ? [
            { label: "Ändern", value: "change" },
            { label: "Bestätigen", value: "confirm" },
          ]
        : [
            { label: "Change", value: "change" },
            { label: "Confirm", value: "confirm" },
          ];
  return {
    ...out,
    message: {
      role: "assistant",
      text,
      clarifyOptions,
      sources: out.message.sources,
      contextRef: out.message.contextRef,
    },
    toolUsed: "ask_clarification",
    routeSource: "orchestrator",
  };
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

  // "move training … and tell Markus" → scheduler move + mail compose
  const moveAndTell =
    /\b(move|verschieb|reschedule|push|shift)\b.{0,80}\b(training|workout|session|termin)\b/i.test(
      lower,
    ) &&
    /\b(and|und)\b.{0,40}\b(tell|email|message|schreib|sag|mail|inform)\b.{0,30}\b(markus|manager|\w+)/i.test(
      lower,
    );
  if (moveAndTell) {
    const who =
      lower.match(/\b(?:tell|email|message|schreib|sag|mail)\s+(?:an\s+)?(markus|manager|[a-zäöü]+)/i)?.[1] ??
      "Markus";
    return [
      {
        agent: "scheduler",
        tool: "move_meeting",
        args: {
          titleHint: "training",
          newTime: /\bafternoon\b|\bnachmittag\b/i.test(lower)
            ? "afternoon"
            : /\btomorrow\b|\bmorgen\b/i.test(lower)
              ? "tomorrow"
              : undefined,
        },
      },
      {
        agent: "mail",
        tool: "compose_email",
        args: {
          to: who[0]!.toUpperCase() + who.slice(1),
          // Keep intent about the move — never re-parse “to the afternoon” as a recipient
          intent: "Training moved to the afternoon — please note.",
        },
      },
    ];
  }

  const wantsSlot =
    /\b(slot|free|availability|termin|schedule|meeting|invite)\b/i.test(lower) &&
    /\b(tomorrow|heute|morgen|tuesday|monday|week|arvo|afternoon)\b/i.test(lower);
  // Pair Scheduler + create_event invite (not email search for "invite")
  const wantsInvite =
    /\b(and|und|plus|,).{0,40}\b(draft|schreib).{0,24}\b(invite|einladung|einladungs?mail)\b/i.test(
      lower,
    ) ||
    /\b(draft|schreib).{0,24}\b(invite|einladung).{0,20}\b(and|und)\b/i.test(lower) ||
    /\b(and|und).{0,20}\bdraft an invite\b/i.test(lower);
  const wantsDraftEmail =
    /\b(and|und|plus|,).{0,40}\b(draft|schreib).{0,20}\b(email|mail)\b/i.test(lower) &&
    !/\binvite|einladung\b/i.test(lower);

  if (wantsSlot && wantsInvite) {
    // Slots first; picking a slot should propose create_event (not an email search for "invite").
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
          partOfDay: /\bafternoon\b|\barvo\b|\bnachmittag\b/i.test(lower) ? "afternoon" : undefined,
        },
      },
    ];
  }

  if (!(wantsSlot && wantsDraftEmail)) return null;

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
      tool: "compose_email",
      args: { intent: userText },
    },
  ];
}

/**
 * Split a long multi-question message into up to 3 known intents (manager fan-out).
 */
export function splitMultiQuestionIntents(
  userText: string,
  now: Date,
): Array<{ tool: ToolName; args: Record<string, unknown> }> | null {
  // Strip politeness wrappers on long asks
  let t = userText
    .trim()
    .replace(/^(could you please|can you please|kannst du bitte|würdest du bitte)\s+/i, "")
    .replace(/\bschauen,?\s*ob\b/gi, "ob")
    .trim();
  if (t.length < 80) return null;

  // "draft a note to X saying…" is a single compose — never split/search
  if (
    /\b(draft|write|send)\s+(a\s+)?(short\s+)?(note|message)\s+to\s+/i.test(t) ||
    wantsComposeEmail(t)
  ) {
    if (
      /\b(draft|write|send)\s+(a\s+)?(short\s+)?(note|message|mail|e-?mail)\s+to\s+/i.test(t)
    ) {
      return [{ tool: "compose_email", args: { intent: t } }];
    }
  }

  // Long manager-style asks: day plan + conflicts + urgent mail (cap 3)
  const hasDay =
    /\b(wednesday|thursday|friday|monday|tuesday|mittwoch|donnerstag|freitag|montag|dienstag|tomorrow|morgen|today|heute)\b/i.test(
      t,
    ) && /\b(looks like|what's on|was steht|day|plan|an|zeit habe|free|busy)\b/i.test(t);
  const hasConflict = /\b(clash|clashes|conflict|konflikt|überschneid|overlap)\b/i.test(t);
  const hasMail =
    /\b(email|mail|e-?mail)\b/i.test(t) &&
    /\b(answer|reply|need|urgent|wichtig|antwort|markus)\b/i.test(t) &&
    !/\bgeschrieben\b/i.test(t);

  if (hasDay || hasConflict || hasMail) {
    const routes: Array<{ tool: ToolName; args: Record<string, unknown> }> = [];
    if (hasDay) {
      const day =
        /\btomorrow\b|\bmorgen\b/i.test(t)
          ? "tomorrow"
          : /\bwednesday\b|\bmittwoch\b/i.test(t)
            ? "wednesday"
            : /\bthursday\b|\bdonnerstag\b/i.test(t)
              ? "thursday"
              : /\bfriday\b|\bfreitag\b/i.test(t)
                ? "friday"
                : /\btuesday\b|\bdienstag\b/i.test(t)
                  ? "tuesday"
                  : "today";
      routes.push({ tool: "daily_briefing", args: { date: day } });
    }
    if (hasConflict) {
      routes.push({ tool: "list_conflicts", args: { range: "all" } });
    }
    if (hasMail) {
      routes.push({ tool: "search_email", args: { query: "needs_you" } });
    }
    if (routes.length >= 2) return routes.slice(0, 3);
  }

  // Split on clause boundaries (", and", "und falls ja", "and if") — up to 3 parts
  const chunks = t
    .split(
      /\?\s*|,\s*(?=(?:and|und|whether|ob|if|falls)\b)|\band\b(?=\s+(?:whether|if|can|what|ob|falls))\s+|\bund\b(?=\s+(?:ob|was|kann|falls))\s+|\bfalls\s+ja[, ]*/i,
    )
    .map((c) => c.trim())
    .filter((c) => c.length > 8)
    .slice(0, 3);
  if (chunks.length < 2) return null;

  const routes: Array<{ tool: ToolName; args: Record<string, unknown> }> = [];
  for (const chunk of chunks) {
    // Strip leftover greeting / politeness crumbs
    const cleaned = chunk
      .replace(/^(hi|hello|hey|hallo|iselle)\b[,!\s]*/i, "")
      .replace(/^(could you please|can you please|kannst du bitte)\s+/i, "")
      .trim();
    if (!cleaned) continue;
    const r = regexRouteIntent(cleaned, { now });
    if (
      r.tool === "general_chat" &&
      !["when_is_event"].includes(String((r.args as { replyHint?: string }).replyHint ?? ""))
    ) {
      continue;
    }
    if (routes.some((x) => x.tool === r.tool && JSON.stringify(x.args) === JSON.stringify(r.args))) {
      continue;
    }
    routes.push({ tool: r.tool, args: r.args as Record<string, unknown> });
  }
  return routes.length >= 2 ? routes.slice(0, 3) : null;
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
  const pendingTrackReply = results.find((r) => r.pendingTrackReply !== undefined)
    ?.pendingTrackReply;
  const replyWatches = results.find((r) => r.replyWatches !== undefined)?.replyWatches;
  const composeDraft = results.find((r) => r.composeDraft !== undefined)?.composeDraft;
  const openReplyDraft = results.find((r) => r.openReplyDraft !== undefined)?.openReplyDraft;
  const clarifyOptions =
    results.find((r) => r.clarifyOptions?.length)?.clarifyOptions ??
    pending?.options;
  const focusedEventId = results
    .map((r) => r.meta?.focusedEventId)
    .find((id): id is string => typeof id === "string" && id.length > 0);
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
      ...(pendingTrackReply !== undefined ? { pendingTrackReply } : {}),
      ...(replyWatches !== undefined ? { replyWatches } : {}),
      ...(composeDraft !== undefined ? { composeDraft } : {}),
      ...(openReplyDraft !== undefined ? { openReplyDraft } : {}),
      ...(focusedEventId ? { focusedEventId } : {}),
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
  const pending = results.find((r) => r.pendingClarification)?.pendingClarification;
  const clarifyOptions =
    composed.clarifyOptions ??
    results.find((r) => r.clarifyOptions?.length)?.clarifyOptions ??
    pending?.options;
  const focusedEventId = results
    .map((r) => r.meta?.focusedEventId)
    .find((id): id is string => typeof id === "string" && id.length > 0);
  const composeDraft = results.find((r) => r.composeDraft !== undefined)?.composeDraft;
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
      toolUsed: results[0]?.tool ?? "general_chat",
      viaAgent: results[0]?.agent,
      specialists: [...new Set(results.map((r) => r.agent))],
      routeSource: "orchestrator",
      routeTrace: trace,
      pendingClarification: pending,
      ...(composeDraft !== undefined ? { composeDraft } : {}),
      ...(focusedEventId ? { focusedEventId } : {}),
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

function hasReadOnlyCue(text: string, now: Date = new Date()): boolean {
  const lower = normalizeIntentText(text);
  return (
    /\b(yesterday|gestern|miss|missed|verpasst|deadline|frist|fällig|due|recap|catch me up|what happened|urgent|wichtig|inbox|mails?|emails?|today|heute|tomorrow|morgen|übermorgen|week|woche|plan|agenda|calendar|termin)\b/i.test(
      lower,
    ) || wantsDailyBriefing(lower, now)
  );
}

function bestGuessReadOnlyRoute(
  text: string,
  now: Date,
): { tool: ToolName; args: Record<string, unknown> } | null {
  const lower = normalizeIntentText(text);
  if (!hasReadOnlyCue(text, now)) return null;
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
    // Refine while email picker is open → keep pending in focus so draft_reply can pick #1
    if (
      resolved.kind === "rephrase" &&
      isDraftRefineRequest(text) &&
      pending.forTool === "draft_reply" &&
      pending.options?.length
    ) {
      const pick = pending.bestGuess || pending.options[0]?.value;
      return finishPlan({
        text,
        ctx: { ...ctx, focus: opts?.focus },
        uid: opts?.uid,
        specialistPlan: {
          agent: "mail",
          tool: "draft_reply",
          args: {
            ...(pick ? { messageId: pick } : {}),
            intent: text,
          },
          source: "orchestrator",
        },
        trace: [
          {
            agent: "iselle",
            tool: "pending_refine_pick",
            ok: true,
            latencyMs: 0,
            note: String(pick ?? "none"),
          },
        ],
        turnCtx,
        turnCtxMs,
        runRetry: runSpecialistWithRetrySync,
      });
    }
    const clearedFocus = { ...(opts?.focus ?? {}), pendingClarification: undefined };
    const clearedCtx = { ...ctx, focus: clearedFocus };
    const normal = regexRouteIntent(text, {
      contextRef: ctx.contextRef,
      now,
      events: eventHintsForRoute(ctx),
    });
    // Prefer the normal route (help, greeting, small talk, free-time…).
    // Best-guess briefing/recap only when the new text has a real read-only cue.
    const softChat =
      normal.tool === "ask_clarification" ||
      (normal.tool === "general_chat" &&
        !["help", "greeting", "thanks", "hmm", "smalltalk"].includes(
          String((normal.args as { replyHint?: string }).replyHint ?? ""),
        ));
    const guess = softChat ? bestGuessReadOnlyRoute(text, now) : null;
    const route = guess
      ? guess
      : softChat
        ? { tool: "general_chat" as const, args: { replyHint: "hmm" } }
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
          tool: guess ? "pending_rephrase_best_guess" : "pending_rephrase_route",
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
  opts?: { userText?: string; recentTurns?: Array<{ role: string; text: string }> },
): OrchestratorResult {
  const raw: OrchestratorResult = {
    message: flow.message,
    actionCards: flow.actionCards,
    toolUsed: flow.toolUsed,
    viaAgent: "scheduler",
    specialists: ["scheduler"],
    routeSource: flow.routeSource ?? "orchestrator",
    meetingDraft: flow.meetingDraft,
    pendingClarification: flow.pendingClarification,
    lastCreatedEvent: flow.lastCreatedEvent,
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
  };
  // Meeting flow owns its own re-asks — never replace with generic change/confirm.
  return finalizeTurn(raw, turnCtx, turnCtxMs, uid);
}

/** Post-create edits when lastCreatedEvent exists (“make a duration 1 hour”). */
function tryPostCreateEditRoute(
  text: string,
  ctx: AssistantContext,
  opts: OrchestrateOptions | Omit<OrchestrateOptions, "intentLlm"> | undefined,
  turnCtx: TurnContext,
  turnCtxMs: number,
  extraTrace: AgentTraceStep[] = [],
): OrchestratorResult | null {
  const created = opts?.focus?.lastCreatedEvent as LastCreatedEvent | null | undefined;
  if (!created) return null;
  if (!isPostCreateEditAsk(text) && !parseEditEventIntent(text)) return null;
  // Don't steal a brand-new booking
  if (isMeetingBookingIntent(text) && !isPostCreateEditAsk(text)) return null;
  const out = runEditEvent(text, ctx, created);
  const guarded = guardIdenticalReply(
    {
      message: out.message,
      actionCards: out.actionCards,
      toolUsed: out.toolUsed ?? "edit_event",
      viaAgent: "scheduler",
      specialists: ["scheduler"],
      routeSource: out.routeSource ?? "orchestrator",
      lastCreatedEvent: out.lastCreatedEvent ?? created,
      pendingClarification: out.pendingClarification,
      routeTrace: [
        ...extraTrace,
        {
          agent: "scheduler",
          tool: "edit_event",
          ok: true,
          latencyMs: 0,
          note: "post_create_edit",
        },
      ],
    },
    text,
    opts?.recentTurns,
  );
  return finalizeTurn(guarded, turnCtx, turnCtxMs, opts?.uid);
}

/** Track-reply must win over draft_reply / prioritize_emails. */
function tryTrackReplyRoute(
  text: string,
  ctx: AssistantContext,
  opts: OrchestrateOptions | Omit<OrchestrateOptions, "intentLlm"> | undefined,
  turnCtx: TurnContext,
  turnCtxMs: number,
  extraTrace: AgentTraceStep[] = [],
): OrchestratorResult | null {
  const pending = opts?.focus?.pendingTrackReply;
  const cont =
    shouldContinueTrackReply(text, pending, opts?.focus?.lastResult) &&
    (pending || opts?.focus?.lastTool === "track_reply");
  if (!wantsTrackReply(text) && !cont) return null;
  const out = runToolHandler(
    "track_reply",
    {
      messageId: opts?.focus?.focusedMessageId || ctx.contextRef,
      query: trackReplyQuery(text),
    },
    ctx,
    text,
  );
  return finalizeTurn(
    {
      ...out,
      toolUsed: "track_reply",
      viaAgent: "mail",
      specialists: ["mail"],
      routeSource: "orchestrator",
      routeTrace: [
        ...extraTrace,
        { agent: "mail", tool: "track_reply", ok: true, latencyMs: 0 },
      ],
    },
    turnCtx,
    turnCtxMs,
    opts?.uid,
  );
}

/** New compose email (not a thread reply). */
function tryComposeEmailRoute(
  text: string,
  ctx: AssistantContext,
  opts: OrchestrateOptions | Omit<OrchestrateOptions, "intentLlm"> | undefined,
  turnCtx: TurnContext,
  turnCtxMs: number,
  extraTrace: AgentTraceStep[] = [],
): OrchestratorResult | null {
  const draft = opts?.focus?.composeDraft;
  const openMeeting = opts?.focus?.meetingDraft as MeetingDraft | null | undefined;
  // Pending compose must not swallow conflicts / briefing / meetings / track.
  if (
    draft &&
    !wantsComposeEmail(text) &&
    !wantsReuseLastEmail(text) &&
    isOtherDomainIntent(text, { awaitingContent: isOpenComposeAsk(draft) })
  ) {
    return null;
  }
  const cont = shouldContinueCompose(text, draft);
  if (!wantsComposeEmail(text) && !wantsReuseLastEmail(text) && !cont) return null;
  const slots = parseComposeSlots(text);
  const bare = isBareComposePrompt(text);
  const fresh =
    bare || wantsComposeEmail(text) || wantsReuseLastEmail(text) || !cont;
  // Bare / new phrasing must not forward a finished draft’s to/intent/body.
  const out = runToolHandler(
    "compose_email",
    bare || wantsReuseLastEmail(text)
      ? {}
      : {
          ...(slots.recipientHint || (cont ? draft?.to || draft?.recipientHint : undefined)
            ? {
                to:
                  slots.recipientHint ||
                  (cont ? draft?.to || draft?.recipientHint : undefined),
              }
            : {}),
          ...(slots.intent || (cont ? draft?.intent : undefined)
            ? { intent: slots.intent || (cont ? draft?.intent : undefined) }
            : {}),
        },
    fresh && draft
      ? { ...ctx, focus: { ...ctx.focus, composeDraft: undefined } }
      : ctx,
    text,
  );
  // Open meeting draft + compose phrasing → park meeting, offer resume chip.
  const parkMeeting =
    openMeeting &&
    (openMeeting.status === "collecting" || openMeeting.status === "summary") &&
    isMeetingTopicSwitch(text) &&
    wantsComposeEmail(text);
  const langDe = openMeeting?.lang === "de" || /\b(schreib|mail an|an )\b/i.test(text);
  const backChip = parkMeeting
    ? {
        label: langDe ? "Zurück zum Meeting" : "Back to the meeting",
        value: "back_to_meeting",
      }
    : null;
  const clarifyOptions = [
    ...(out.message.clarifyOptions ?? []),
    ...(backChip ? [backChip] : []),
  ];
  return finalizeTurn(
    {
      ...out,
      toolUsed: "compose_email",
      viaAgent: "mail",
      specialists: ["mail"],
      routeSource: "orchestrator",
      routeTrace: [
        ...extraTrace,
        { agent: "mail", tool: "compose_email", ok: true, latencyMs: 0 },
      ],
      ...(parkMeeting
        ? {
            meetingDraft: null,
            parkedMeetingDraft: openMeeting,
            message: {
              ...out.message,
              clarifyOptions: clarifyOptions.length ? clarifyOptions : undefined,
            },
          }
        : {}),
    },
    turnCtx,
    turnCtxMs,
    opts?.uid,
  );
}

/** Conflict questions stay fully local — never call Gemini. */
function tryListConflictsRoute(
  text: string,
  ctx: AssistantContext,
  opts: OrchestrateOptions | Omit<OrchestrateOptions, "intentLlm"> | undefined,
  turnCtx: TurnContext,
  turnCtxMs: number,
  extraTrace: AgentTraceStep[] = [],
): OrchestratorResult | null {
  const now = ctx.now ?? new Date();
  const route = regexRouteIntent(text, {
    contextRef: ctx.contextRef,
    now,
    events: eventHintsForRoute(ctx),
  });
  if (route.tool !== "list_conflicts") return null;
  const out = runToolHandler("list_conflicts", route.args, ctx, text);
  return finalizeTurn(
    {
      ...out,
      toolUsed: "list_conflicts",
      viaAgent: "scheduler",
      specialists: ["scheduler"],
      routeSource: "orchestrator",
      routeTrace: [
        ...extraTrace,
        { agent: "scheduler", tool: "list_conflicts", ok: true, latencyMs: 0 },
      ],
    },
    turnCtx,
    turnCtxMs,
    opts?.uid,
  );
}

/** Next-meeting brief + ordinal calendar follow-ups (never email rank). */
function tryCalendarFollowUpRoute(
  text: string,
  ctx: AssistantContext,
  opts: OrchestrateOptions | Omit<OrchestrateOptions, "intentLlm"> | undefined,
  turnCtx: TurnContext,
  turnCtxMs: number,
  extraTrace: AgentTraceStep[] = [],
): OrchestratorResult | null {
  if (wantsNextMeetingBrief(text)) {
    const out = runToolHandler("prep_next_meeting", {}, ctx, text);
    return finalizeTurn(
      {
        ...out,
        toolUsed: "prep_next_meeting",
        viaAgent: "briefing",
        specialists: ["briefing"],
        routeSource: "orchestrator",
        routeTrace: [
          ...extraTrace,
          { agent: "briefing", tool: "prep_next_meeting", ok: true, latencyMs: 0 },
        ],
      },
      turnCtx,
      turnCtxMs,
      opts?.uid,
    );
  }

  const last = opts?.focus?.lastResult;
  if (!last) return null;

  if (isCalendarOrientedFollowUp(text, last)) {
    const target = resolveOrdinalTarget(text, last);
    if (target.kind === "ambiguous") {
      const langDe = /\b(der|die|das|termin|zweite|erste)\b/i.test(text);
      return finalizeTurn(
        {
          message: {
            role: "assistant",
            text: langDe
              ? "Meinst du den Termin oder die E-Mail?"
              : "Do you mean the meeting or the email?",
            clarifyOptions: [
              {
                label: langDe ? "Termin" : "Meeting",
                value: langDe
                  ? `der ${target.ordinal === 1 ? "erste" : target.ordinal === 2 ? "zweite" : "dritte"} Termin`
                  : `the ${target.ordinal === 1 ? "first" : target.ordinal === 2 ? "second" : "third"} meeting`,
              },
              {
                label: langDe ? "E-Mail" : "Email",
                value: langDe
                  ? `die ${target.ordinal === 1 ? "erste" : target.ordinal === 2 ? "zweite" : "dritte"} Mail`
                  : `the ${target.ordinal === 1 ? "first" : target.ordinal === 2 ? "second" : "third"} email`,
              },
            ],
          },
          actionCards: [],
          toolUsed: "ask_clarification",
          viaAgent: "iselle",
          routeSource: "orchestrator",
          routeTrace: [
            ...extraTrace,
            { agent: "iselle", tool: "ordinal_ambiguous", ok: true, latencyMs: 0 },
          ],
        },
        turnCtx,
        turnCtxMs,
        opts?.uid,
      );
    }
    if (target.kind === "event") {
      // Numbered free-slot starts from find_free_slots
      if (/^slot_/.test(target.event.id) || last.kind === "calendar") {
        if (/^slot_/.test(target.event.id)) {
          const langDe = /\b(der|die|zweite|erste)\b/i.test(text);
          const ord = target.event.ordinal;
          return finalizeTurn(
            {
              message: {
                role: "assistant",
                text: langDe
                  ? `Der ${ord === 1 ? "erste" : ord === 2 ? "zweite" : `${ord}.`} Slot ist ${target.event.start}. Soll ich ihn buchen?`
                  : `The ${ord === 1 ? "first" : ord === 2 ? "second" : `${ord}th`} slot is ${target.event.start}. Should I book it?`,
                clarifyOptions: [
                  { label: target.event.start, value: target.event.start },
                  { label: langDe ? "Andere Zeit" : "Other time", value: "other time" },
                ],
              },
              actionCards: [],
              toolUsed: "find_free_slots",
              viaAgent: "scheduler",
              routeSource: "orchestrator",
              lastResult: last,
              routeTrace: [
                ...extraTrace,
                { agent: "scheduler", tool: "slot_ordinal", ok: true, latencyMs: 0 },
              ],
            },
            turnCtx,
            turnCtxMs,
            opts?.uid,
          );
        }
      }
      if (/\b(brief|prep)\b/i.test(text)) {
        const out = runToolHandler(
          "prep_next_meeting",
          { ordinal: target.event.ordinal },
          ctx,
          text,
        );
        return finalizeTurn(
          {
            ...out,
            toolUsed: "prep_next_meeting",
            viaAgent: "briefing",
            specialists: ["briefing"],
            routeSource: "orchestrator",
            routeTrace: [
              ...extraTrace,
              { agent: "briefing", tool: "prep_next_meeting", ok: true, latencyMs: 0 },
            ],
          },
          turnCtx,
          turnCtxMs,
          opts?.uid,
        );
      }
      if (/\b(move|verschieb|reschedule)\b/i.test(text)) {
        const timeMatch = text.match(
          /\b(?:auf|to|um)?\s*([01]?\d|2[0-3])(?::([0-5]\d))?\s*(?:uhr|h)?\b/i,
        );
        const newTime = timeMatch
          ? `${String(Number(timeMatch[1])).padStart(2, "0")}:${timeMatch[2] ?? "00"}`
          : undefined;
        const out = runToolHandler(
          "move_meeting",
          { eventId: target.event.id, newTime, titleHint: target.event.title },
          ctx,
          text,
        );
        return finalizeTurn(
          {
            ...out,
            toolUsed: out.toolUsed ?? "move_meeting",
            viaAgent: "scheduler",
            specialists: ["scheduler"],
            routeSource: "orchestrator",
            focusedEventId: target.event.id,
            routeTrace: [
              ...extraTrace,
              { agent: "scheduler", tool: "move_meeting", ok: true, latencyMs: 0 },
            ],
          },
          turnCtx,
          turnCtxMs,
          opts?.uid,
        );
      }
      // Bare “the second one” / “der zweite Termin” → prep that event
      if (
        wantsEventCueOnly(text) ||
        last.emails.length === 0 ||
        last.kind === "briefing" ||
        last.kind === "recap"
      ) {
        const out = runToolHandler(
          "prep_next_meeting",
          { ordinal: target.event.ordinal },
          ctx,
          text,
        );
        return finalizeTurn(
          {
            ...out,
            toolUsed: "prep_next_meeting",
            viaAgent: "briefing",
            specialists: ["briefing"],
            routeSource: "orchestrator",
            routeTrace: [
              ...extraTrace,
              { agent: "briefing", tool: "prep_ordinal", ok: true, latencyMs: 0 },
            ],
          },
          turnCtx,
          turnCtxMs,
          opts?.uid,
        );
      }
    }
  }

  // Free-slot list: “the second one” → acknowledge that start time
  if (last.kind === "calendar" && last.events.length && parseListOrdinal(text) != null) {
    const ord = parseListOrdinal(text)!;
    const slot = last.events.find((e) => e.ordinal === ord) ?? last.events[ord - 1];
    if (slot && /^slot_/.test(slot.id)) {
      const langDe = /\b(der|die|zweite|erste)\b/i.test(text);
      return finalizeTurn(
        {
          message: {
            role: "assistant",
            text: langDe
              ? `Der ${ord === 1 ? "erste" : ord === 2 ? "zweite" : `${ord}.`} Slot ist ${slot.start}. Soll ich ihn buchen?`
              : `The ${ord === 1 ? "first" : ord === 2 ? "second" : `${ord}th`} slot is ${slot.start}. Should I book it?`,
            clarifyOptions: [
              { label: slot.start, value: slot.start },
              { label: langDe ? "Andere Zeit" : "Other time", value: "other time" },
            ],
          },
          actionCards: [],
          toolUsed: "find_free_slots",
          viaAgent: "scheduler",
          routeSource: "orchestrator",
          lastResult: last,
          routeTrace: [
            ...extraTrace,
            { agent: "scheduler", tool: "slot_ordinal", ok: true, latencyMs: 0 },
          ],
        },
        turnCtx,
        turnCtxMs,
        opts?.uid,
      );
    }
  }

  return null;
}

function wantsEventCueOnly(text: string): boolean {
  return /\b(meeting|termin|event|slot|call)\b/i.test(text);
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
  const parked = opts?.focus?.parkedMeetingDraft as MeetingDraft | null | undefined;

  // Restore a parked draft after a compose detour.
  if (
    parked &&
    /^(back to the meeting|zurück zum meeting|zurueck zum meeting|back_to_meeting)[.!]*$/i.test(
      text.trim(),
    )
  ) {
    const resumed = resumeMeetingDraft(parked, ctx);
    const langDe = parked.lang === "de";
    const out = meetingFlowToOrchestrator(
      {
        ...resumed,
        message: {
          ...resumed.message,
          text: `${langDe ? "Weiter mit dem Meeting." : "Back to the meeting."} ${resumed.message.text}`.trim(),
        },
      },
      turnCtx,
      turnCtxMs,
      opts?.uid,
      extraTrace,
      { userText: text, recentTurns: opts?.recentTurns },
    );
    return { ...out, parkedMeetingDraft: null };
  }

  if (shouldContinueMeetingFlow(text, draft)) {
    return meetingFlowToOrchestrator(
      runMeetingFlow(text, ctx, draft),
      turnCtx,
      turnCtxMs,
      opts?.uid,
      extraTrace,
      { userText: text, recentTurns: opts?.recentTurns },
    );
  }
  if (isMeetingBookingIntent(text)) {
    return meetingFlowToOrchestrator(
      runMeetingFlow(text, ctx, null),
      turnCtx,
      turnCtxMs,
      opts?.uid,
      extraTrace,
      { userText: text, recentTurns: opts?.recentTurns },
    );
  }

  // After reject (meetingDraft cleared): keep title/attendee via lastCreatedEvent.
  const created = opts?.focus?.lastCreatedEvent as LastCreatedEvent | null | undefined;
  if (
    created &&
    !created.approved &&
    isMeetingRebookAsk(text) &&
    (!draft || draft.status === "confirmed")
  ) {
    const seed = meetingDraftFromLastCreated(
      {
        title: created.title,
        durationMinutes: created.durationMinutes,
        attendees: created.attendees ?? [],
      },
      undefined,
    );
    return meetingFlowToOrchestrator(
      runMeetingFlow(text, ctx, seed),
      turnCtx,
      turnCtxMs,
      opts?.uid,
      extraTrace,
      { userText: text, recentTurns: opts?.recentTurns },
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
  const starter = tryStarterPromptRoute(text, ctx, opts);
  if (starter) return starter;
  const { turnCtx, buildMs: turnCtxMs } = makeTurnContext(text, ctx, opts);
  const ctxFocused: AssistantContext = opts?.focus ? { ...ctx, focus: opts.focus } : ctx;

  // understand_v2: fast-path only, then regexUnderstand (no compose/meeting/pending steal).
  if (isUnderstandV2Enabled()) {
    const fast = tryUnderstandV2FastPath(text, ctxFocused, opts, turnCtx, turnCtxMs);
    if (fast) return fast;
    return runUnderstandV2Offline(text, ctxFocused, opts, turnCtx, turnCtxMs);
  }

  // Active meeting draft answers beat pending clarify / lessons / mail.
  const meetingFirst = tryMeetingFlowRoute(text, ctxFocused, opts, turnCtx, turnCtxMs);
  if (
    meetingFirst &&
    (opts?.focus?.meetingDraft?.status === "collecting" ||
      opts?.focus?.meetingDraft?.status === "summary" ||
      opts?.focus?.meetingDraft?.status === "confirmed" ||
      isMeetingBookingIntent(text) ||
      (isMeetingRebookAsk(text) && opts?.focus?.lastCreatedEvent && !opts.focus.lastCreatedEvent.approved) ||
      (opts?.focus?.parkedMeetingDraft &&
        /^(back to the meeting|zurück zum meeting|zurueck zum meeting|back_to_meeting)[.!]*$/i.test(
          text.trim(),
        )))
  ) {
    return meetingFirst;
  }

  // After created-meeting recap — duration/move/rename/add before Gemini / briefing.
  const editFirst = tryPostCreateEditRoute(text, ctxFocused, opts, turnCtx, turnCtxMs);
  if (editFirst) return editFirst;

  // Track-reply ask / confirm before Gemini draft_reply steal.
  const trackFirst = tryTrackReplyRoute(text, ctxFocused, opts, turnCtx, turnCtxMs);
  if (trackFirst) return trackFirst;

  // Multi-intent (move training + tell Markus) before compose steals “tell …”
  const multiEarly = detectMultiDelegate(text);
  if (multiEarly && multiEarly.length >= 1) {
    return runMulti(text, ctxFocused, opts?.uid, multiEarly, turnCtx, turnCtxMs, runSpecialistWithRetrySync);
  }

  // New compose before draft_reply steals “write an email”.
  const composeFirst = tryComposeEmailRoute(text, ctxFocused, opts, turnCtx, turnCtxMs);
  if (composeFirst) return composeFirst;

  // Conflicts stay fully local (before briefing / Gemini).
  const conflictFirst = tryListConflictsRoute(text, ctxFocused, opts, turnCtx, turnCtxMs);
  if (conflictFirst) return conflictFirst;

  // Next-meeting brief / calendar ordinal follow-ups before email rank.
  const calFollow = tryCalendarFollowUpRoute(text, ctxFocused, opts, turnCtx, turnCtxMs);
  if (calFollow) return calFollow;

  // Vague “change it” after a plan/briefing — clarify, never reprint the plan.
  if (
    isAmbiguousPlanChangeAsk(text) &&
    wasBriefingContext(opts?.recentTurns, {
      lastTool: opts?.focus?.lastTool,
      lastResultKind: opts?.focus?.lastResult?.kind,
      now: ctx.now ?? new Date(),
    })
  ) {
    const langDe = /\b(änder|aender|das|bitte)\b/i.test(text);
    return finalizeTurn(
      {
        message: {
          role: "assistant",
          text: langDe
            ? "Was soll ich ändern — einen Slot suchen, einen Termin verschieben, oder etwas anderes?"
            : "What should I change — find a slot, move a meeting, or something else?",
          clarifyOptions: langDe
            ? [
                { label: "Slot suchen", value: "i need a slot for 1 hour" },
                { label: "Termin verschieben", value: "reschedule" },
                { label: "Plan nochmal", value: "what's on today" },
              ]
            : [
                { label: "Find a slot", value: "i need a slot for 1 hour" },
                { label: "Move a meeting", value: "reschedule" },
                { label: "Show the plan", value: "what's on today" },
              ],
        },
        actionCards: [],
        toolUsed: "ask_clarification",
        viaAgent: "iselle",
        routeSource: "orchestrator",
        routeTrace: [{ agent: "iselle", tool: "plan_change_clarify", ok: true, latencyMs: 0 }],
      },
      turnCtx,
      turnCtxMs,
      opts?.uid,
    );
  }

  const pendingHit = tryPendingRoute(text, ctxFocused, opts, turnCtx, turnCtxMs);
  if (pendingHit) return pendingHit;

  const lessonHit = tryLessonShortcut(text, ctxFocused, opts, turnCtx, turnCtxMs);
  if (lessonHit) return lessonHit;

  const multi = detectMultiDelegate(text);
  if (multi && multi.length >= 1) {
    return runMulti(text, ctxFocused, opts?.uid, multi, turnCtx, turnCtxMs, runSpecialistWithRetrySync);
  }

  const splitQs = splitMultiQuestionIntents(text, ctx.now ?? new Date());
  if (splitQs && splitQs.length >= 2) {
    const jobs = splitQs.map((r) => ({
      agent: (specialistForTool(r.tool, text) ?? "briefing") as SpecialistId,
      tool: r.tool,
      args: r.args,
    }));
    return runMulti(text, ctxFocused, opts?.uid, jobs, turnCtx, turnCtxMs, runSpecialistWithRetrySync);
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
    !contextual &&
    wantsDailyBriefing(lower, now) &&
    !wantsNextMeetingBrief(text) &&
    !isSlotDurationAsk(lower) &&
    !/\b(free\s*(slots?|spots?|times?)|frei(?:e(?:[rn])?)?\s*(termine?|zeit(?:en)?|slot|spot)|wann hab ich zeit)\b/i.test(
      lower,
    )
      ? ({
          tool: "daily_briefing" as const,
          args: {
            date: parseBriefingDateArg(lower, now) ?? briefingDateFromText(lower, now),
          },
        } satisfies ReturnType<typeof regexRouteIntent>)
      : null;
  const fallback =
    contextual ??
    dayPlan ??
    regexRouteIntent(text, {
      contextRef: focusRef,
      now,
      events: eventHintsForRoute(ctx),
    });
  // Slot + duration after a plan must never re-run daily_briefing.
  if (
    (isSlotDurationAsk(text) || isMeetingBookingIntent(text)) &&
    fallback.tool === "daily_briefing"
  ) {
    return meetingFlowToOrchestrator(
      runMeetingFlow(text, ctxWithFocus, null),
      turnCtx,
      turnCtxMs,
      opts?.uid,
      [{ agent: "iselle", tool: "slot_after_plan", ok: true, latencyMs: 0 }],
      { userText: text, recentTurns: opts?.recentTurns },
    );
  }
  const agent = specialistForTool(fallback.tool, text) ?? "iselle";
  const planned = finishPlan({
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
  return guardIdenticalReply(planned, text, opts?.recentTurns);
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
  const starter = tryStarterPromptRoute(text, ctx, opts);
  if (starter) return starter;
  const { turnCtx, buildMs: turnCtxMs } = makeTurnContext(text, ctx, opts);

  // Merge focus into ctx so handlers see clarifyCount / pending.
  const ctxFocused: AssistantContext = opts?.focus ? { ...ctx, focus: opts.focus } : ctx;

  // understand_v2: fast-path only; offline → regexUnderstand; online → Gemini without sticky pre-empts.
  if (isUnderstandV2Enabled()) {
    const fast = tryUnderstandV2FastPath(text, ctxFocused, opts, turnCtx, turnCtxMs);
    if (fast) return fast;
    if (!opts?.intentLlm) {
      return runUnderstandV2Offline(text, ctxFocused, opts, turnCtx, turnCtxMs);
    }
    // Fall through to Gemini with no compose/meeting/pending intent steal.
  } else {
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
      opts?.focus?.meetingDraft?.status === "summary" ||
      opts?.focus?.meetingDraft?.status === "confirmed" ||
      (isMeetingRebookAsk(text) &&
        opts?.focus?.lastCreatedEvent &&
        !opts.focus.lastCreatedEvent.approved) ||
      (opts?.focus?.parkedMeetingDraft &&
        /^(back to the meeting|zurück zum meeting|zurueck zum meeting|back_to_meeting)[.!]*$/i.test(
          text.trim(),
        )))
  ) {
    return meetingContinue;
  }
  if (!opts?.intentLlm && meetingContinue && isMeetingBookingIntent(text)) {
    return meetingContinue;
  }

  const editContinue = tryPostCreateEditRoute(
    text,
    ctxFocused,
    opts,
    turnCtx,
    turnCtxMs,
    [{ agent: "iselle", tool: "post_create_edit", ok: true, latencyMs: 0 }],
  );
  if (editContinue) return editContinue;

  // Continue an open choose/confirm without Gemini; fresh asks go through LLM when available
  // (swap draft_reply → track_reply after the model if needed) so corpus keeps routeSource llm.
  const pendingTrack = opts?.focus?.pendingTrackReply;
  const continueTrack =
    Boolean(pendingTrack) ||
    (opts?.focus?.lastTool === "track_reply" &&
      shouldContinueTrackReply(text, pendingTrack, opts?.focus?.lastResult));
  if (continueTrack || !opts?.intentLlm) {
    const trackContinue = tryTrackReplyRoute(
      text,
      ctxFocused,
      opts,
      turnCtx,
      turnCtxMs,
      [{ agent: "iselle", tool: "track_reply_preempt", ok: true, latencyMs: 0 }],
    );
    if (trackContinue) return trackContinue;
  }

  const composeContinue = tryComposeEmailRoute(
    text,
    ctxFocused,
    opts,
    turnCtx,
    turnCtxMs,
    [{ agent: "iselle", tool: "compose_email_preempt", ok: true, latencyMs: 0 }],
  );
  if (composeContinue) {
    const { polishComposeDraft } = await import("./composeWriting.ts");
    return polishComposeDraft(composeContinue, {
      llm: opts?.intentLlm,
      text,
      ctx: ctxFocused,
    });
  }

  // Always pre-route conflicts before Gemini (no intentLlm.route / writeReply).
  const conflictContinue = tryListConflictsRoute(
    text,
    ctxFocused,
    opts,
    turnCtx,
    turnCtxMs,
    [{ agent: "iselle", tool: "list_conflicts_preempt", ok: true, latencyMs: 0 }],
  );
  if (conflictContinue) return conflictContinue;

  const calFollowAsync = tryCalendarFollowUpRoute(
    text,
    ctxFocused,
    opts,
    turnCtx,
    turnCtxMs,
    [{ agent: "iselle", tool: "calendar_follow_up", ok: true, latencyMs: 0 }],
  );
  if (calFollowAsync) return calFollowAsync;

  if (
    isAmbiguousPlanChangeAsk(text) &&
    wasBriefingContext(opts?.recentTurns, {
      lastTool: opts?.focus?.lastTool,
      lastResultKind: opts?.focus?.lastResult?.kind,
      now: ctx.now ?? new Date(),
    })
  ) {
    const langDe = /\b(änder|aender|das|bitte)\b/i.test(text);
    return finalizeTurn(
      {
        message: {
          role: "assistant",
          text: langDe
            ? "Was soll ich ändern — einen Slot suchen, einen Termin verschieben, oder etwas anderes?"
            : "What should I change — find a slot, move a meeting, or something else?",
          clarifyOptions: langDe
            ? [
                { label: "Slot suchen", value: "i need a slot for 1 hour" },
                { label: "Termin verschieben", value: "reschedule" },
                { label: "Plan nochmal", value: "what's on today" },
              ]
            : [
                { label: "Find a slot", value: "i need a slot for 1 hour" },
                { label: "Move a meeting", value: "reschedule" },
                { label: "Show the plan", value: "what's on today" },
              ],
        },
        actionCards: [],
        toolUsed: "ask_clarification",
        viaAgent: "iselle",
        routeSource: "orchestrator",
        routeTrace: [{ agent: "iselle", tool: "plan_change_clarify", ok: true, latencyMs: 0 }],
      },
      turnCtx,
      turnCtxMs,
      opts?.uid,
    );
  }

  // Slot + duration after a plan → Scheduler even before Gemini (not multi-tool mail+slots).
  if (
    isSlotDurationAsk(text) ||
    (isMeetingBookingIntent(text) &&
      wasBriefingContext(opts?.recentTurns, {
        lastTool: opts?.focus?.lastTool,
        lastResultKind: opts?.focus?.lastResult?.kind,
        now: ctx.now ?? new Date(),
      }) &&
      !/\b(draft|invite|email|mail|antwort|schreib)\b/i.test(text))
  ) {
    return meetingFlowToOrchestrator(
      runMeetingFlow(text, ctxFocused, null),
      turnCtx,
      turnCtxMs,
      opts?.uid,
      [{ agent: "iselle", tool: "slot_after_plan", ok: true, latencyMs: 0 }],
      { userText: text, recentTurns: opts?.recentTurns },
    );
  }

  const pendingHit = tryPendingRoute(text, ctxFocused, opts, turnCtx, turnCtxMs);
  if (pendingHit) return pendingHit;

  const lessonHit = tryLessonShortcut(text, ctxFocused, opts, turnCtx, turnCtxMs);
  if (lessonHit) return lessonHit;
  } // end !understand_v2 pre-emption ladder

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

  // Compose / reuse: never feed prior turns or old bodies into the router.
  const chatHistory =
    wantsComposeEmail(text) || wantsReuseLastEmail(text)
      ? []
      : toModelHistory(opts?.recentTurns, 16);

  // LLM path: domain tools + turn context + real chat history → handlers → model writes reply.
  // Do not pre-empt with briefing/context/day-plan regex.
  if (llm) {
    try {
      const systemPrompt = systemPromptForTurn(turnCtx, {
        timeZone: ctx.timeZone,
        profileName: ctx.profile?.name,
        focus: opts?.focus,
        events: ctx.events,
        now: ctx.now,
      });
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
          /i can brief|here — i can|what should we tackle|try:|i can help with|what would you like to do\??\.?$/i.test(
            decision.text.trim(),
          );
        // Blurb after a briefing/list → fall through to offline last-result route
        const hasList = Boolean(
          opts?.focus?.lastResult?.emails?.length || opts?.focus?.lastResult?.events?.length,
        );
        if (blurb && wantsNextMeetingBrief(text)) {
          const out = runToolHandler("prep_next_meeting", {}, ctxFocused, text);
          return finalizeTurn(
            {
              ...out,
              toolUsed: "prep_next_meeting",
              viaAgent: "briefing",
              specialists: ["briefing"],
              routeSource: "llm",
              routeTrace: [
                ...baseTrace,
                {
                  agent: "briefing",
                  tool: "prep_next_meeting_swap",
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
                  clarifyOptions: composed.clarifyOptions,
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
          // Blurb with no list → fall through to offline regex (recap / prep / chips).
        }
      } else if (decision.kind !== "failed") {
        let calls = normalizeToolCalls(decision);
        const created = opts?.focus?.lastCreatedEvent;
        const editParsed = created ? parseEditEventIntent(text) : null;
        // Post-create edit wins over email-list rank when the text is an edit.
        if (
          created &&
          (isPostCreateEditAsk(text) || editParsed) &&
          calls?.length &&
          calls.every((c) => c.name === "general_chat" || c.name === "ask_clarification")
        ) {
          return tryPostCreateEditRoute(
            text,
            ctxFocused,
            opts,
            turnCtx,
            turnCtxMs,
            [
              ...baseTrace,
              {
                agent: "iselle",
                tool: "edit_event_swap",
                ok: true,
                latencyMs: Date.now() - routeStarted,
              },
            ],
          )!;
        }
        // Track reply wins over draft_reply / prioritize from the model.
        if (
          calls?.length &&
          (wantsTrackReply(text) ||
            shouldContinueTrackReply(
              text,
              opts?.focus?.pendingTrackReply,
              opts?.focus?.lastResult,
            )) &&
          calls.every(
            (c) =>
              c.name === "general_chat" ||
              c.name === "ask_clarification" ||
              c.name === "draft_reply" ||
              c.name === "prioritize_emails",
          )
        ) {
          return tryTrackReplyRoute(
            text,
            ctxFocused,
            opts,
            turnCtx,
            turnCtxMs,
            [
              ...baseTrace,
              {
                agent: "mail",
                tool: "track_reply_swap",
                ok: true,
                latencyMs: Date.now() - routeStarted,
              },
            ],
          )!;
        }
        // New compose wins over draft_reply (never reuse a sticky thread for “email my manager”).
        if (
          calls?.length &&
          (wantsComposeEmail(text) || wantsReuseLastEmail(text)) &&
          calls.every(
            (c) =>
              c.name === "general_chat" ||
              c.name === "ask_clarification" ||
              c.name === "draft_reply" ||
              c.name === "compose_email",
          )
        ) {
          const swapped = tryComposeEmailRoute(
            text,
            ctxFocused,
            opts,
            turnCtx,
            turnCtxMs,
            [
              ...baseTrace,
              {
                agent: "mail",
                tool: "compose_email_swap",
                ok: true,
                latencyMs: Date.now() - routeStarted,
              },
            ],
          );
          if (swapped) {
            const { polishComposeDraft } = await import("./composeWriting.ts");
            return polishComposeDraft(swapped, {
              llm: opts?.intentLlm,
              text,
              ctx: ctxFocused,
            });
          }
        }
        // Next-meeting brief chip / phrasing → prep_next_meeting (never prioritize_emails).
        if (
          calls?.length &&
          wantsNextMeetingBrief(text) &&
          calls.every((c) => c.name === "general_chat" || c.name === "ask_clarification")
        ) {
          calls = [{ name: "prep_next_meeting", args: {} }];
        } else if (
          calls?.length &&
          /\b(brief(?: me)? for|prep(?: me)? for|meeting brief)\b/i.test(text) &&
          calls.every((c) => c.name === "general_chat" || c.name === "ask_clarification")
        ) {
          const ord = parseListOrdinal(text);
          const target = resolveOrdinalTarget(text, opts?.focus?.lastResult);
          calls = [
            {
              name: "prep_next_meeting",
              args: {
                ...(ord != null && target.kind === "event"
                  ? { ordinal: ord }
                  : {}),
                ...(/next meeting|nächste[sn]? (?:meeting|termin)/i.test(text)
                  ? {}
                  : {
                      titleHint: text
                        .replace(
                          /\b(prep(?: me)? for|brief(?:ing)?(?: me)? for|meeting brief(?: for)?)\s+(?:the\s+)?/i,
                          "",
                        )
                        .replace(/\s+interview\s*$/i, "")
                        .trim()
                        .slice(0, 80),
                    }),
              },
            },
          ];
        }
        // Never serve generic clarify/chat when a last email list exists — rank instead.
        // Skip when the follow-up is calendar/slot-oriented or only events exist.
        else if (
          calls?.length &&
          opts?.focus?.lastResult?.emails?.length &&
          !isCalendarOrientedFollowUp(text, opts.focus.lastResult) &&
          !(created && (isPostCreateEditAsk(text) || editParsed)) &&
          calls.every((c) => c.name === "general_chat" || c.name === "ask_clarification")
        ) {
          calls = [{ name: "prioritize_emails", args: { focus: "emails" } }];
        } else if (
          calls?.length &&
          isCalendarOrientedFollowUp(text, opts?.focus?.lastResult) &&
          calls.every((c) => c.name === "general_chat" || c.name === "ask_clarification" || c.name === "prioritize_emails")
        ) {
          const target = resolveOrdinalTarget(text, opts?.focus?.lastResult);
          if (/\b(move|verschieb|reschedule)\b/i.test(text) && target.kind === "event") {
            const timeMatch = text.match(/\b([01]?\d|2[0-3])(?::([0-5]\d))?\s*(?:uhr|h|pm|am)?\b/i);
            const newTime = timeMatch
              ? `${String(Number(timeMatch[1])).padStart(2, "0")}:${timeMatch[2] ?? "00"}`
              : undefined;
            calls = [
              {
                name: "move_meeting",
                args: { eventId: target.event.id, newTime, titleHint: target.event.title },
              },
            ];
          } else if (target.kind === "event" && /\b(brief|prep)\b/i.test(text)) {
            calls = [{ name: "prep_next_meeting", args: { ordinal: target.event.ordinal } }];
          } else if (target.kind === "event") {
            calls = [
              {
                name: "move_meeting",
                args: { eventId: target.event.id, titleHint: target.event.title },
              },
            ];
          }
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
              { userText: text, recentTurns: opts?.recentTurns },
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
              { userText: text, recentTurns: opts?.recentTurns },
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

  // Offline / LLM-fail path.
  if (isUnderstandV2Enabled()) {
    return runUnderstandV2Offline(text, ctxFocused, opts, turnCtx, turnCtxMs, baseTrace);
  }

  // Legacy ladder: meeting flow, multi-delegate, briefing follow-up, context, day-plan, regex.
  const meetingOffline = tryMeetingFlowRoute(text, ctxFocused, opts, turnCtx, turnCtxMs, baseTrace);
  if (meetingOffline) return meetingOffline;

  const multi = detectMultiDelegate(text);
  if (multi && multi.length >= 1) {
    return runMulti(text, ctxFocused, opts?.uid, multi, turnCtx, turnCtxMs, runSpecialistWithRetrySync);
  }

  const splitQsOffline = splitMultiQuestionIntents(text, ctx.now ?? new Date());
  if (splitQsOffline && splitQsOffline.length >= 2) {
    const jobs = splitQsOffline.map((r) => ({
      agent: (specialistForTool(r.tool, text) ?? "briefing") as SpecialistId,
      tool: r.tool,
      args: r.args,
    }));
    return runMulti(text, ctxFocused, opts?.uid, jobs, turnCtx, turnCtxMs, runSpecialistWithRetrySync);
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
    !contextual &&
    wantsDailyBriefing(lower, now) &&
    !wantsNextMeetingBrief(text) &&
    !isSlotDurationAsk(lower) &&
    !/\b(free\s*(slots?|spots?|times?)|frei(?:e(?:[rn])?)?\s*(termine?|zeit(?:en)?|slot|spot)|wann hab ich zeit)\b/i.test(
      lower,
    )
      ? ({
          tool: "daily_briefing" as const,
          args: {
            date: parseBriefingDateArg(lower, now) ?? briefingDateFromText(lower, now),
          },
        } satisfies ReturnType<typeof regexRouteIntent>)
      : null;
  const fallback =
    contextual ??
    dayPlan ??
    regexRouteIntent(text, {
      contextRef: focusRef,
      now,
      events: eventHintsForRoute(ctx),
    });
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
