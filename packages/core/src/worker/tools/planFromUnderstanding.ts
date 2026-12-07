/**
 * Map understand_turn (Gemini or regexUnderstand) → specialist tool executors.
 * Pure / unit-tested — no I/O. Resolvers stay separate (section 1.2).
 */
import type { ConversationFocus } from "../context/buildTurnContext.ts";
import type { ToolName } from "./registry.ts";

export const UNDERSTAND_INTENTS = [
  "briefing",
  "recap",
  "free_time",
  "availability_check",
  "book_meeting",
  "edit_event",
  "cancel_event",
  "move_event",
  "rename_event",
  "compose_email",
  "reply_email",
  "refine_draft",
  "read_email",
  "search_email",
  "prioritize_emails",
  "next_meeting",
  "conflicts",
  "set_reminder",
  "list_reminders",
  "cancel_reminder",
  "track_reply",
  "smalltalk",
  "unclear",
] as const;

export type UnderstandIntent = (typeof UNDERSTAND_INTENTS)[number];

export type UnderstandContinuation =
  | "answers_open_question"
  | "refines_open_draft"
  | "new_request";

export type UnderstandLanguage = "en" | "de";

export type PersonRole =
  | "manager"
  | "physio"
  | "coach"
  | "sponsor"
  | "federation"
  | "other";

export interface UnderstandPersonSlot {
  name: string;
  role?: PersonRole;
}

export interface UnderstandEventRef {
  title_hint?: string;
  date?: string;
  ordinal?: number;
  pronoun?: boolean;
}

export interface UnderstandEmailRef {
  from_hint?: string;
  topic_hint?: string;
  ordinal?: number;
  pronoun?: boolean;
}

export interface UnderstandTimeWindow {
  start: string;
  end: string;
}

export type UnderstandTone =
  | "shorter"
  | "longer"
  | "warmer"
  | "more_formal"
  | "less_formal";

export interface UnderstandMultiJob {
  intent: string;
  slots: Record<string, unknown>;
}

export interface UnderstandingSlots {
  person?: UnderstandPersonSlot[];
  date?: string;
  time?: string;
  time_window?: UnderstandTimeWindow;
  daypart?: "morning" | "afternoon" | "evening";
  duration_minutes?: number;
  range?: "day" | "week" | "weekend" | "next_week";
  event_ref?: UnderstandEventRef;
  email_ref?: UnderstandEmailRef;
  body_points?: string[];
  subject_hint?: string;
  reply_language?: UnderstandLanguage;
  tone?: UnderstandTone;
  title?: string;
  new_title?: string;
  reminder_text?: string;
  when?: string;
  multi?: UnderstandMultiJob[];
}

/** Same shape as Gemini `understand_turn` (section 1.1). */
export interface Understanding {
  intent: UnderstandIntent;
  continuation: UnderstandContinuation;
  confidence: number;
  language: UnderstandLanguage;
  slots: UnderstandingSlots;
}

export interface PlanFromUnderstandingCtx {
  focus?: ConversationFocus | null;
  now?: Date;
  /** Original user text — used for clarify wording. */
  userText?: string;
}

export interface ClarifyPlan {
  question: string;
  options?: Array<{ label: string; value: string }>;
  best_guess?: string;
  missing_slot?: string;
  for_tool?: ToolName | string;
}

export type PlanFromUnderstandingResult =
  | { tool: ToolName; args: Record<string, unknown> }
  | { clarify: ClarifyPlan };

const CONF_ACT = 0.75;
const CONF_CLARIFY = 0.45;

function firstPersonName(slots: UnderstandingSlots): string | undefined {
  return slots.person?.[0]?.name?.trim() || undefined;
}

function bodyIntent(slots: UnderstandingSlots): string | undefined {
  const points = slots.body_points?.map((p) => p.trim()).filter(Boolean);
  if (points?.length) return points.join("; ");
  return undefined;
}

function eventTitleHint(slots: UnderstandingSlots): string | undefined {
  return slots.event_ref?.title_hint?.trim() || slots.title?.trim() || undefined;
}

function joinDateTime(date?: string, time?: string): string | undefined {
  if (date && time) return `${date}T${time}`;
  if (date) return date;
  if (time) return time;
  return undefined;
}

function smalltalkHint(u: Understanding): string {
  if (u.confidence >= 1) return "greeting";
  return u.language === "de" ? "smalltalk" : "smalltalk";
}

function clarifyForUnclear(u: Understanding, ctx: PlanFromUnderstandingCtx): ClarifyPlan {
  const de = u.language === "de";
  return {
    question: de
      ? "Was meinst du genau — Termin, Mail oder Erinnerung?"
      : "What did you mean — a meeting, an email, or a reminder?",
    options: de
      ? [
          { label: "Termin", value: "book a meeting" },
          { label: "E-Mail", value: "write an email" },
          { label: "Erinnerung", value: "set a reminder" },
        ]
      : [
          { label: "Meeting", value: "book a meeting" },
          { label: "Email", value: "write an email" },
          { label: "Reminder", value: "set a reminder" },
        ],
    for_tool: "ask_clarification",
    ...(ctx.userText ? { best_guess: ctx.userText.slice(0, 80) } : {}),
  };
}

function mapIntentToTool(
  u: Understanding,
  ctx: PlanFromUnderstandingCtx,
): PlanFromUnderstandingResult {
  const { slots } = u;
  const person = firstPersonName(slots);
  const body = bodyIntent(slots);
  const titleHint = eventTitleHint(slots);
  const eventDate = slots.event_ref?.date ?? slots.date;
  const newTime = joinDateTime(slots.date, slots.time);

  switch (u.intent) {
    case "briefing":
      return {
        tool: "daily_briefing",
        args: {
          ...(slots.date ? { date: slots.date } : {}),
          ...(slots.range ? { date: slots.range === "day" ? slots.date : slots.range } : {}),
          ...(slots.daypart ? { partOfDay: slots.daypart } : {}),
        },
      };

    case "recap":
      return {
        tool: "recap",
        args: {
          ...(slots.date ? { from: slots.date, to: slots.date } : {}),
          ...(slots.range ? { range: slots.range } : {}),
        },
      };

    case "free_time":
      return {
        tool: "find_free_slots",
        args: {
          ...(slots.date ? { date: slots.date } : { date: "today" }),
          ...(slots.duration_minutes != null
            ? { durationMinutes: slots.duration_minutes }
            : {}),
          ...(slots.daypart ? { partOfDay: slots.daypart } : {}),
          ...(person ? { attendee: person } : {}),
          ...(slots.time_window ? { timeWindow: slots.time_window } : {}),
        },
      };

    case "availability_check":
      return {
        tool: "check_attendee_availability",
        args: {
          email: person ?? "self",
          date: slots.date ?? "today",
          ...(slots.time ? { start: slots.time } : {}),
          ...(slots.duration_minutes != null
            ? { durationMinutes: slots.duration_minutes }
            : {}),
          ...(slots.time_window ? { timeWindow: slots.time_window } : {}),
        },
      };

    case "book_meeting":
      return {
        tool: "create_meeting",
        args: {
          ...(slots.title ? { title: slots.title } : {}),
          ...(newTime ? { start: newTime } : slots.date ? { start: slots.date } : {}),
          ...(slots.duration_minutes != null
            ? { durationMinutes: slots.duration_minutes }
            : {}),
          ...(person ? { attendees: person } : {}),
          ...(slots.daypart ? { partOfDay: slots.daypart } : {}),
        },
      };

    case "edit_event":
      return {
        tool: "edit_event",
        args: {
          change: slots.new_title
            ? "rename"
            : slots.duration_minutes != null
              ? "duration"
              : newTime
                ? "move"
                : person
                  ? "add_attendee"
                  : "rename",
          ...(titleHint ? { titleHint } : {}),
          ...(eventDate ? { date: eventDate } : {}),
          ...(slots.duration_minutes != null
            ? { durationMinutes: slots.duration_minutes }
            : {}),
          ...(newTime ? { newStart: newTime } : {}),
          ...(person ? { attendee: person } : {}),
          ...(slots.new_title ? { newTitle: slots.new_title } : {}),
          ...(slots.event_ref?.pronoun && ctx.focus?.focusedEventId
            ? { eventId: ctx.focus.focusedEventId }
            : {}),
        },
      };

    case "cancel_event":
      return {
        tool: "move_meeting",
        args: {
          cancel: true,
          titleHint: titleHint ?? "cancel",
          ...(eventDate ? { date: eventDate } : {}),
          ...(slots.event_ref?.pronoun && ctx.focus?.focusedEventId
            ? { eventId: ctx.focus.focusedEventId }
            : {}),
        },
      };

    case "move_event":
      return {
        tool: "move_meeting",
        args: {
          ...(titleHint ? { titleHint } : {}),
          ...(newTime ? { newTime } : slots.time ? { newTime: slots.time } : {}),
          ...(eventDate && !newTime ? { date: eventDate } : {}),
          ...(slots.event_ref?.pronoun && ctx.focus?.focusedEventId
            ? { eventId: ctx.focus.focusedEventId }
            : {}),
        },
      };

    case "rename_event":
      return {
        tool: "edit_event",
        args: {
          change: "rename",
          ...(slots.new_title ? { newTitle: slots.new_title } : {}),
          ...(titleHint ? { titleHint } : {}),
          ...(slots.event_ref?.pronoun && ctx.focus?.focusedEventId
            ? { eventId: ctx.focus.focusedEventId }
            : {}),
        },
      };

    case "compose_email":
      return {
        tool: "compose_email",
        args: {
          ...(person ? { to: person } : {}),
          ...(body ? { intent: body } : {}),
          ...(slots.body_points?.length ? { bodyPoints: slots.body_points } : {}),
          ...(slots.subject_hint ? { subject: slots.subject_hint } : {}),
          ...(slots.reply_language ? { language: slots.reply_language } : {}),
          ...(slots.tone ? { tone: slots.tone } : {}),
        },
      };

    case "reply_email":
      return {
        tool: "draft_reply",
        args: {
          ...(slots.email_ref?.from_hint ? { fromHint: slots.email_ref.from_hint } : {}),
          ...(slots.email_ref?.topic_hint ? { topic: slots.email_ref.topic_hint } : {}),
          ...(slots.email_ref?.from_hint || slots.email_ref?.topic_hint
            ? {
                query:
                  [slots.email_ref.from_hint, slots.email_ref.topic_hint]
                    .filter(Boolean)
                    .join(" ") || undefined,
              }
            : {}),
          ...(body ? { intent: body } : {}),
          ...(slots.body_points?.length ? { bodyPoints: slots.body_points } : {}),
          ...(ctx.focus?.focusedMessageId
            ? { messageId: ctx.focus.focusedMessageId }
            : {}),
          ...(slots.reply_language ? { language: slots.reply_language } : {}),
          ...(slots.tone ? { tone: slots.tone } : {}),
        },
      };

    case "refine_draft":
      return {
        tool: "draft_reply",
        args: {
          ...(ctx.focus?.focusedMessageId || ctx.focus?.openReplyDraft?.messageId
            ? {
                messageId:
                  ctx.focus.focusedMessageId ?? ctx.focus.openReplyDraft?.messageId,
              }
            : {}),
          ...(body ? { intent: body } : { intent: ctx.userText ?? "refine" }),
          ...(slots.body_points?.length ? { bodyPoints: slots.body_points } : {}),
          ...(slots.reply_language ? { language: slots.reply_language } : {}),
          ...(slots.tone ? { tone: slots.tone } : {}),
        },
      };

    case "read_email":
      return {
        tool: "read_email",
        args: {
          ...(ctx.focus?.focusedMessageId
            ? { messageId: ctx.focus.focusedMessageId }
            : {}),
          ...(slots.email_ref?.from_hint || slots.email_ref?.topic_hint
            ? {
                query:
                  slots.email_ref.from_hint ?? slots.email_ref.topic_hint,
              }
            : {}),
        },
      };

    case "search_email":
      return {
        tool: "search_email",
        args: {
          query:
            slots.email_ref?.topic_hint ??
            slots.email_ref?.from_hint ??
            person ??
            ctx.userText?.slice(0, 80) ??
            "inbox",
        },
      };

    case "prioritize_emails":
      return {
        tool: "prioritize_emails",
        args: {
          focus: "emails",
          ...(slots.email_ref?.ordinal != null
            ? { ordinal: slots.email_ref.ordinal }
            : {}),
        },
      };

    case "next_meeting":
      return { tool: "prep_next_meeting", args: {} };

    case "conflicts":
      return {
        tool: "list_conflicts",
        args: {
          range:
            slots.range === "week"
              ? "week"
              : slots.date
                ? "day"
                : "all",
          ...(slots.date ? { day: slots.date } : {}),
          ...(slots.daypart ? { partOfDay: slots.daypart } : {}),
        },
      };

    case "set_reminder":
      return {
        tool: "set_reminder",
        args: {
          text: slots.reminder_text?.trim() || ctx.userText?.slice(0, 120) || "Reminder",
          when: slots.when ?? "soon",
        },
      };

    case "list_reminders":
      return { tool: "list_reminders", args: {} };

    case "cancel_reminder":
      return {
        tool: "cancel_reminder",
        args: {
          ...(slots.reminder_text ? { query: slots.reminder_text } : {}),
        },
      };

    case "track_reply":
      return {
        tool: "track_reply",
        args: {
          ...(ctx.focus?.focusedMessageId
            ? { messageId: ctx.focus.focusedMessageId }
            : {}),
          ...(slots.email_ref?.from_hint || slots.email_ref?.topic_hint
            ? {
                query:
                  slots.email_ref.from_hint ?? slots.email_ref.topic_hint,
              }
            : {}),
        },
      };

    case "smalltalk":
      return {
        tool: "general_chat",
        args: { replyHint: smalltalkHint(u) },
      };

    case "unclear":
    default:
      return { clarify: clarifyForUnclear(u, ctx) };
  }
}

/**
 * Deterministic plan from an Understanding. Does not resolve people/events —
 * only maps intent + slots onto existing ToolName executors (or clarify).
 */
export function planFromUnderstanding(
  u: Understanding,
  ctx: PlanFromUnderstandingCtx = {},
): PlanFromUnderstandingResult {
  const confidence = Number.isFinite(u.confidence)
    ? Math.max(0, Math.min(1, u.confidence))
    : 0;

  if (u.intent === "unclear" || confidence < CONF_CLARIFY) {
    return { clarify: clarifyForUnclear({ ...u, confidence }, ctx) };
  }

  if (confidence < CONF_ACT && u.intent !== "smalltalk") {
    // Mid band: still emit the best-guess tool when slots look usable,
    // or the intent needs no slots (next meeting / conflicts / …).
    // compose_email and book_meeting run guided flows that ask for the
    // missing recipient / day themselves.
    const slotlessOk = new Set<UnderstandIntent>([
      "next_meeting",
      "conflicts",
      "list_reminders",
      "prioritize_emails",
      "briefing",
      "recap",
      "free_time",
      "availability_check",
      "compose_email",
      "book_meeting",
    ]);
    const hasSignal =
      slotlessOk.has(u.intent) ||
      Boolean(u.slots.person?.length) ||
      Boolean(u.slots.body_points?.length) ||
      Boolean(u.slots.event_ref) ||
      Boolean(u.slots.reminder_text) ||
      Boolean(u.slots.email_ref) ||
      Boolean(u.slots.date) ||
      Boolean(u.slots.when);
    if (!hasSignal) {
      return {
        clarify: {
          ...clarifyForUnclear(u, ctx),
          best_guess: u.intent,
          for_tool: "ask_clarification",
        },
      };
    }
  }

  return mapIntentToTool(u, ctx);
}

/** Helper: turn a clarify plan into ask_clarification args. */
export function clarifyToAskArgs(clarify: ClarifyPlan): Record<string, unknown> {
  return {
    question: clarify.question,
    ...(clarify.options ? { options: clarify.options } : {}),
    ...(clarify.best_guess ? { best_guess: clarify.best_guess } : {}),
    ...(clarify.missing_slot ? { missing_slot: clarify.missing_slot } : {}),
    ...(clarify.for_tool ? { for_tool: clarify.for_tool } : {}),
  };
}

/** Flatten plan result to a tool call (clarify → ask_clarification). */
export function planToToolCall(
  plan: PlanFromUnderstandingResult,
): { tool: ToolName; args: Record<string, unknown> } {
  if ("clarify" in plan) {
    return { tool: "ask_clarification", args: clarifyToAskArgs(plan.clarify) };
  }
  return plan;
}
