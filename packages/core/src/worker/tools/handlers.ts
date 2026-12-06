import type { ActionCard } from "../../schemas.ts";
import type { BriefingDoc } from "../../model.ts";
import {
  buildDailyBriefing,
  wantsAheadOnlyBriefing,
  type BriefingInboxItem,
} from "../dailyBriefing.ts";
import { DEMO_PEOPLE, findPeople } from "../demoPeople.ts";
import {
  describeDraftTone,
  detectDraftTone,
  detectThreadLang,
  draftCoreSentenceCount,
  draftReply,
  isDraftRefineRequest,
} from "../draftReply.ts";
import { runComposeEmail, wantsComposeEmail, wantsReuseLastEmail } from "../composeEmail.ts";
import { ASSISTANT_NAME, DEFAULT_ATHLETE_PROFILE } from "../profile.ts";
import { triageMessageSync } from "../hybrid.ts";
import {
  buildMeetingIntake,
  findFreeSlots,
  isPastCalendarDay,
  meetingIntakeToActionCard,
  parseMeetingRequest,
} from "../scheduleMeeting.ts";
import type { AssistantContext, AssistantTurnResult } from "../assistantTypes.ts";
import {
  addDaysToIsoDate,
  DEFAULT_TZ,
  formatTimeInTz,
  localDateInTz,
  localPartsInTz,
  nextWeekdayIso,
  zonedLocalToUtc,
} from "../time.ts";
import type { ToolName } from "./registry.ts";
import { makeAskClarification } from "../context/buildClarifyOptions.ts";
import {
  deadlineInRecapWindow,
  formatDeadlineDay,
  resolveDeadlineTextToIso,
} from "./deadlineResolve.ts";
import type { LastResult } from "../context/lastResult.ts";
import {
  emailFromDisplay,
  hasUsableLastResult,
  isCalendarOrientedFollowUp,
  parseListOrdinal,
  pickLastResultEmail,
  pickLastResultEvent,
  rankLastResultEmails,
  resolveOrdinalTarget,
  wantsEmailPriority,
  wantsOrdinalFollowUp,
  wantsReplyToOrdinal,
} from "../context/lastResult.ts";
import {
  fallbackWithSuggestions,
  formatNextMeetingBrief,
  isGenericFallbackText,
  lastResultFromNextMeeting,
  relatedEmailsForEvent,
  runNextMeetingBrief,
  wantsNextMeetingBrief,
  type BriefEvent,
  type StoredEmailBriefing,
} from "../nextMeetingBrief.ts";
import { runTrackReply } from "../trackReply.ts";
import {
  detectReplyLang,
  formatClock24,
  formatDayLabel,
  formatReplyOrProse,
  formatSections,
  sectionLabel,
  type FormatLang,
} from "../formatSections.ts";
import { checkAttendeeAvailabilityLocal } from "../meetingFlow.ts";
import { isCancelEventPhrase, isFillerOnlyMessage } from "./regexFallback.ts";
import { parseEditEventIntent, runEditEvent } from "../editEvent.ts";
import type {
  AskClarificationArgsT,
  CheckAttendeeAvailabilityArgsT,
  ComposeEmailArgsT,
  CreateMeetingArgsT,
  DailyBriefingArgsT,
  DraftReplyArgsT,
  EditEventArgsT,
  FindContactArgsT,
  FindFreeSlotsArgsT,
  GeneralChatArgsT,
  ListConflictsArgsT,
  MoveMeetingArgsT,
  PrioritizeEmailsArgsT,
  PrepNextMeetingArgsT,
  ReadEmailArgsT,
  RecapArgsT,
  SearchEmailArgsT,
  SetReminderArgsT,
  ListRemindersArgsT,
  CancelReminderArgsT,
  TrackReplyArgsT,
} from "./zodSchemas.ts";
import type { NormalizedEvent } from "../../schemas.ts";

function triagedInbox(ctx: AssistantContext): BriefingInboxItem[] {
  if (ctx.inbox?.length) return ctx.inbox;
  return ctx.messages
    .filter((m) => !m.labels.includes("SENT") && !m.labels.includes("CATEGORY_PROMOTIONS"))
    .map((message) => {
      const triage = triageMessageSync({ message, body: ctx.bodies?.[message.sourceMessageId] });
      return {
        messageId: message.sourceMessageId,
        bucket: triage.bucket,
        summary: triage.summary,
        deadlines: triage.deadlines,
        subject: message.subject,
        from: message.from,
        receivedAt: message.receivedAt,
      };
    });
}

function lastResultEmailsFromInbox(
  items: BriefingInboxItem[],
  ids: string[],
): LastResult["emails"] {
  return ids.map((id, i) => {
    const item = items.find((x) => x.messageId === id);
    const msgFallback = undefined;
    void msgFallback;
    return {
      ordinal: i + 1,
      id,
      from: item?.from ?? "unknown",
      subject: item?.subject ?? item?.summary ?? id,
      bucket: item?.bucket,
      deadline: item?.deadlines?.[0],
      summary: item?.summary,
    };
  });
}

function emailsFromLastResultOrInbox(ctx: AssistantContext): LastResult["emails"] {
  const prev = ctx.focus?.lastResult;
  if (prev?.emails?.length) return prev.emails;
  const inbox = triagedInbox(ctx)
    .filter((i) => i.bucket === "needs_you" || i.bucket === "needs_manager" || i.bucket === "quick_reply")
    .slice(0, 5);
  return inbox.map((i, idx) => ({
    ordinal: idx + 1,
    id: i.messageId,
    from: i.from,
    subject: i.subject,
    bucket: i.bucket,
    deadline: i.deadlines[0],
    summary: i.summary,
  }));
}

function runPrioritizeEmails(
  args: PrioritizeEmailsArgsT,
  ctx: AssistantContext,
  userText: string,
): AssistantTurnResult {
  const de = /\b(welche|wichtig|mail|am|und|die|zweite|erste)\b/i.test(userText);
  const emails = emailsFromLastResultOrInbox(ctx);
  if (!emails.length) {
    return {
      message: {
        role: "assistant",
        text: de
          ? "Ich sehe gerade keine Mails in der letzten Liste oder im Posteingang."
          : "I don't see any emails in the last list or inbox to rank.",
        sources: [],
        contextRef: ctx.contextRef,
      },
      actionCards: [],
      toolUsed: "prioritize_emails",
    };
  }

  const ordinal = args.ordinal ?? parseListOrdinal(userText) ?? undefined;
  if (ordinal != null) {
    const picked = pickLastResultEmail({ kind: "email_list", emails, events: [] }, ordinal);
    if (!picked) {
      return {
        message: {
          role: "assistant",
          text: de
            ? `Ich finde keine Nr. ${ordinal} in der letzten Liste.`
            : `I don't have item ${ordinal} in the last list.`,
          sources: [],
          contextRef: ctx.contextRef,
        },
        actionCards: [],
        toolUsed: "prioritize_emails",
        lastResult: ctx.focus?.lastResult ?? { kind: "email_list", emails, events: [] },
      };
    }
    const fromName = emailFromDisplay(picked.from);
    return {
      message: {
        role: "assistant",
        text: de
          ? `${ordinal}. ${fromName} — ${picked.subject}${picked.summary ? `\n${picked.summary}` : ""}`
          : `${ordinal}. ${fromName} — ${picked.subject}${picked.summary ? `\n${picked.summary}` : ""}`,
        sources: [picked.id],
        contextRef: ctx.contextRef,
      },
      actionCards: [],
      toolUsed: "prioritize_emails",
      lastResult: ctx.focus?.lastResult ?? { kind: "email_list", emails, events: [] },
    };
  }

  const ranked = rankLastResultEmails(emails);
  const top = ranked[0]!;
  const runners = ranked.slice(1, 3);
  const topLine = de
    ? `Am wichtigsten: ${emailFromDisplay(top.from)} — ${top.subject} (${top.why}).`
    : `Most important: ${emailFromDisplay(top.from)} — ${top.subject} (${top.why}).`;
  const more = runners.length
    ? (de ? "\nDanach: " : "\nThen: ") +
      runners.map((r) => `${emailFromDisplay(r.from)} — ${r.subject}`).join("; ")
    : "";
  return {
    message: {
      role: "assistant",
      text: `${topLine}${more}`,
      sources: ranked.slice(0, 3).map((r) => r.id),
      contextRef: ctx.contextRef,
    },
    actionCards: [],
    toolUsed: "prioritize_emails",
    lastResult: ctx.focus?.lastResult ?? { kind: "email_list", emails, events: [] },
  };
}

function toBriefEvent(e: NormalizedEvent): BriefEvent {
  return {
    sourceEventId: e.sourceEventId,
    title: e.title,
    start: e.start,
    end: e.end,
    isAllDay: e.isAllDay,
    status: e.status,
    attendees: e.attendees,
    organizer: e.organizer,
    location: e.location,
    onlineMeetingUrl: e.onlineMeetingUrl,
    description: e.description,
  };
}

function storedBriefingsFromCtx(ctx: AssistantContext): StoredEmailBriefing[] {
  const inbox = triagedInbox(ctx);
  return inbox.map((i) => ({
    messageId: i.messageId,
    from: i.from,
    subject: i.subject,
    summary: i.summary ?? "",
    receivedAt: i.receivedAt,
  }));
}

function lastResultEventFromNormalized(
  e: NormalizedEvent,
  ordinal: number,
  tz: string,
): LastResult["events"][number] {
  return {
    ordinal,
    id: e.sourceEventId,
    title: e.title,
    start: e.isAllDay ? "all-day" : formatTimeInTz(e.start, tz),
    end: e.isAllDay ? undefined : formatTimeInTz(e.end, tz),
    attendees: e.attendees?.length ? e.attendees.slice(0, 6) : undefined,
  };
}

/** Score calendar events by title/attendee hint; optional day ISO filter. */
function scoreEventsByHint(
  events: NormalizedEvent[],
  hint: string,
  opts?: { dayIso?: string; tz?: string; now?: Date; allowPast?: boolean },
): NormalizedEvent[] {
  const h = hint.toLowerCase().trim();
  if (!h || h === "cancel" || h === "meeting") {
    return [];
  }
  const tz = opts?.tz ?? DEFAULT_TZ;
  const now = opts?.now ?? new Date();
  const nowMs = now.getTime();
  const allowPast = opts?.allowPast === true;
  const tokens = h.split(/[^a-z0-9äöüß]+/).filter((t) => t.length >= 3);
  const scored = events
    .filter((e) => e.status !== "cancelled")
    .map((e) => {
      const title = e.title.toLowerCase();
      let score = 0;
      let titleHit = false;
      if (title.includes(h)) {
        score += 10;
        titleHit = true;
      }
      for (const t of tokens) {
        if (title.includes(t)) {
          score += t.length >= 5 ? 4 : 2;
          titleHit = true;
        }
      }
      for (const a of e.attendees ?? []) {
        const blob = a.toLowerCase();
        if (blob.includes(h) || tokens.some((t) => blob.includes(t))) {
          score += 3;
          titleHit = true;
        }
      }
      // Day / upcoming only boost real title/attendee hits — never match by day alone.
      if (titleHit) {
        if (opts?.dayIso) {
          const day = localDateInTz(new Date(e.start), tz);
          if (day === opts.dayIso) score += 8;
          else score -= 4;
        }
        const endMs = new Date(e.end).getTime();
        if (!allowPast && endMs < nowMs) {
          score -= 10;
        } else if (endMs >= nowMs) {
          score += 2;
        }
      }
      return { e, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      // Ties → nearest upcoming start
      const aStart = new Date(a.e.start).getTime();
      const bStart = new Date(b.e.start).getTime();
      const aDist = aStart >= nowMs ? aStart - nowMs : Number.POSITIVE_INFINITY;
      const bDist = bStart >= nowMs ? bStart - nowMs : Number.POSITIVE_INFINITY;
      if (aDist !== bDist) return aDist - bDist;
      return a.e.start.localeCompare(b.e.start);
    });
  return scored.map((x) => x.e);
}

const WEEKDAY_TOKEN =
  "today|tomorrow|heute|morgen|monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag";

/** Day mentioned as the event's current day (“on Wednesday” / “friday's”), not the move target. */
function sourceDayIsoFromText(
  userText: string,
  now: Date,
  tz: string,
): string | undefined {
  const lower = userText.toLowerCase();
  // Possessive / suffix: "friday's", "freitags", "the friday …"
  const possessive = lower.match(
    new RegExp(`\\b(?:the\\s+)?(${WEEKDAY_TOKEN})(?:['']s|s)?\\b`, "i"),
  );
  // Prefer “on/am <day>” before “to/auf <day>”
  const onMatch = lower.match(
    new RegExp(`\\b(?:on|am)\\s+(${WEEKDAY_TOKEN})\\b`, "i"),
  );
  if (onMatch?.[1]) {
    return resolveDateToken(onMatch[1], now, tz) ?? undefined;
  }
  // “cancel the squad meeting on Thursday” — day after title
  const after = lower.match(
    new RegExp(
      `\\b(meeting|call|termin|physio|squad|event|logistics|training|check)\\s+(?:on|am)\\s+(${WEEKDAY_TOKEN})\\b`,
      "i",
    ),
  );
  if (after?.[2]) {
    return resolveDateToken(after[2], now, tz) ?? undefined;
  }
  // Leading possessive day before title (“friday's squad logistics”, “Freitags Training”)
  if (possessive?.[1] && !/\b(?:to|auf|nach)\s+\w+/i.test(lower.slice(0, lower.indexOf(possessive[0]) + 1))) {
    const beforeTo = !new RegExp(`\\b(?:to|auf|nach)\\s+${possessive[1]}\\b`, "i").test(lower);
    if (beforeTo || /['']s|freitags|montags|dienstags|mittwochs|donnerstags|samstags|sonntags/i.test(possessive[0])) {
      return resolveDateToken(possessive[1], now, tz) ?? undefined;
    }
  }
  return undefined;
}

/** True when the user is explicitly asking about a past event. */
function wantsPastEvent(userText: string): boolean {
  return /\b(last|yesterday|letzte[rn]?|gestern|vergangen)\b/i.test(userText);
}

/** Pronoun / ellipsis references to the focused or last-touched event. */
function isPronounEventRef(userText: string): boolean {
  const t = userText.trim().toLowerCase();
  return (
    /^(cancel that|cancel it|absagen|sag ab|move it|rename it|verschieb (ihn|es|das|den)|nenn (ihn|das)|umbenennen)\b/i.test(
      t,
    ) ||
    /\b(move|push|shift|cancel|rename|verschieb(?:en|e)?|absagen|umbenennen|nenn(?:e)?|schieb)\s+(it|that|this|ihn|ihm|es|das|den|die|sie)\b/i.test(
      t,
    ) ||
    /\b(move|push|shift|verschieb(?:en|e)?|schieb)\s+(it|es|das|ihn)\s+(to|auf|nach)\b/i.test(t)
  );
}

/** Daypart word alone — never a valid newStart. */
function isDaypartToken(value: string | undefined): boolean {
  return /^(morning|afternoon|evening|night|tonight|vormittag|nachmittag|abend|früh|frueh)$/i.test(
    (value ?? "").trim(),
  );
}

/** True when the utterance names a concrete event (not just “cancel that”). */
function hasNamedEventCue(titleHint: string | undefined, userText: string): boolean {
  const hint = (titleHint ?? "").trim().toLowerCase();
  if (hint && hint !== "cancel" && hint !== "meeting" && hint !== "event" && hint !== "termin") {
    return true;
  }
  return /\b(physio|squad|medical|apex(?:wear)?|hydro|training|selection|camp|committee|nike)\b/i.test(
    userText,
  );
}

/** Parse explicit clock from move text → HH:MM (24h). */
function parseExplicitMoveHhmm(userText: string): string | undefined {
  const t = userText.toLowerCase();
  const at = t.match(
    /\b(?:at|um|to|auf|nach)\s+(\d{1,2})(?::(\d{2}))?\s*(?:uhr)?(?:\s*(am|pm))?\b/i,
  );
  if (at) {
    let h = Number(at[1]);
    const m = at[2] ? Number(at[2]) : 0;
    const ap = (at[3] ?? "").toLowerCase();
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    }
  }
  const clock = t.match(/\b(\d{1,2}):(\d{2})\b/);
  if (clock) {
    const h = Number(clock[1]);
    const m = Number(clock[2]);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    }
  }
  const ampm = t.match(/\b(\d{1,2})\s*(am|pm)\b/i);
  if (ampm) {
    let h = Number(ampm[1]);
    const ap = ampm[2]!.toLowerCase();
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    return `${String(h).padStart(2, "0")}:00`;
  }
  // Bare HH:MM already resolved by the router ("11:00")
  if (/^\d{1,2}:\d{2}$/.test(t.trim())) {
    const [h, m] = t.trim().split(":").map(Number);
    if (h! >= 0 && h! <= 23 && m! >= 0 && m! <= 59) {
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    }
  }
  return undefined;
}

/** Human move/cancel when label without raw ISO. */
function formatEventWhenShort(
  startIso: string,
  lang: FormatLang,
  tz: string,
): string {
  const day = formatDayLabel(startIso, lang, tz);
  // Floating local wall time (no Z/offset) → use the HH:MM in the string.
  // Instants with Z or ±offset → convert via formatClock24 in the user's tz.
  const floating = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?$/.test(
    startIso,
  );
  const clock = floating
    ? startIso.match(/T(\d{2}:\d{2})/)![1]!
    : formatClock24(startIso, tz);
  return `${day} · ${clock}`;
}

function eventOverlapsProposed(
  events: NormalizedEvent[],
  excludeId: string,
  startIso: string,
  endIso: string,
): boolean {
  const s = new Date(startIso).getTime();
  const e = new Date(endIso).getTime();
  return events.some((other) => {
    if (other.sourceEventId === excludeId || other.status === "cancelled") return false;
    const os = new Date(other.start).getTime();
    const oe = new Date(other.end).getTime();
    return s < oe && e > os;
  });
}

/** Resolve move/edit event id: named title wins over sticky focus; pronouns use focus. */
function resolveCalendarEventId(
  ctx: AssistantContext,
  opts: { eventId?: string; titleHint?: string; userText: string },
): NormalizedEvent | undefined {
  const tz = ctx.timeZone ?? DEFAULT_TZ;
  const now = ctx.now ?? new Date();
  if (opts.eventId) {
    const byId = ctx.events.find((e) => e.sourceEventId === opts.eventId);
    if (byId) return byId;
  }
  const target = resolveOrdinalTarget(opts.userText, ctx.focus?.lastResult);
  if (target.kind === "event") {
    const byOrd = ctx.events.find((e) => e.sourceEventId === target.event.id);
    if (byOrd) return byOrd;
  }

  const named = hasNamedEventCue(opts.titleHint, opts.userText);
  const pronoun = isPronounEventRef(opts.userText);
  const allowPast = wantsPastEvent(opts.userText);
  const scoreOpts = { tz, now, allowPast };

  if (named && !pronoun) {
    const hintRaw =
      opts.titleHint && opts.titleHint !== "cancel"
        ? opts.titleHint
        : opts.userText.match(
            /\b(physio|squad|medical|apex(?:wear)?|hydro|training|selection|camp|committee|logistics)\b/i,
          )?.[1];
    if (hintRaw) {
      const dayIso = sourceDayIsoFromText(opts.userText, now, tz);
      const ranked = scoreEventsByHint(ctx.events, hintRaw, { ...scoreOpts, dayIso });
      if (ranked[0]) return ranked[0];
    }
    // Named but no match — do not fall back to sticky focus (caller clarifies).
    return undefined;
  }

  // Pronoun / ellipsis → last calendar entity only (never email contextRef)
  if (pronoun || !named) {
    if (ctx.focus?.focusedEventId) {
      const byFocus = ctx.events.find((e) => e.sourceEventId === ctx.focus!.focusedEventId);
      if (byFocus) return byFocus;
    }
    const created = ctx.focus?.lastCreatedEvent;
    if (created?.id) {
      const byCreated = ctx.events.find((e) => e.sourceEventId === created.id);
      if (byCreated) return byCreated;
    }
  }

  // Never treat an email contextRef as an event id.
  const ref = opts.eventId;
  if (ref && !ctx.messages.some((m) => m.sourceMessageId === ref)) {
    const byRef = ctx.events.find((e) => e.sourceEventId === ref);
    if (byRef) return byRef;
  }
  if (opts.titleHint && opts.titleHint !== "cancel") {
    const dayIso = sourceDayIsoFromText(opts.userText, now, tz);
    const ranked = scoreEventsByHint(ctx.events, opts.titleHint, { ...scoreOpts, dayIso });
    if (ranked[0]) return ranked[0];
  }
  return undefined;
}

/** Top 2–3 title matches for clarify chips. */
function bestEventMatches(
  ctx: AssistantContext,
  hint: string | undefined,
  userText: string,
  limit = 3,
): NormalizedEvent[] {
  const tz = ctx.timeZone ?? DEFAULT_TZ;
  const now = ctx.now ?? new Date();
  if (hint && hint !== "cancel") {
    const dayIso = sourceDayIsoFromText(userText, now, tz);
    const ranked = scoreEventsByHint(ctx.events, hint, { dayIso, tz, now });
    if (ranked.length) return ranked.slice(0, limit);
  }
  return [...ctx.events]
    .filter((e) => e.status !== "cancelled" && new Date(e.end).getTime() >= now.getTime())
    .sort((a, b) => a.start.localeCompare(b.start))
    .slice(0, limit);
}

function formatWhenIsEvent(
  event: NormalizedEvent,
  ctx: AssistantContext,
  lang: FormatLang,
): string {
  const tz = ctx.timeZone ?? DEFAULT_TZ;
  const day = formatDayLabel(event.start, lang, tz);
  const start = formatClock24(event.start, tz);
  const end = formatClock24(event.end, tz);
  const s = new Date(event.start).getTime();
  const e = new Date(event.end).getTime();
  const overlaps = ctx.events.filter((other) => {
    if (other.sourceEventId === event.sourceEventId || other.status === "cancelled") return false;
    const os = new Date(other.start).getTime();
    const oe = new Date(other.end).getTime();
    return s < oe && e > os;
  });
  const overlapBit =
    overlaps.length === 0
      ? ""
      : lang === "de"
        ? ` (überschneidet sich mit ${overlaps.map((o) => o.title).join(" und ")})`
        : ` (overlaps ${overlaps.map((o) => o.title).join(" and ")})`;
  return lang === "de"
    ? `${day}, ${start}–${end}${overlapBit}`
    : `${day}, ${start}–${end}${overlapBit}`;
}

function reminderWhenLabel(when: string, lang: FormatLang, tz: string): string {
  // Canonical RRULE → localised label only
  if (/^RRULE:/i.test(when)) {
    const by = when.match(/BYDAY=([A-Z]{2})/i)?.[1]?.toUpperCase();
    const daily = /FREQ=DAILY/i.test(when);
    const weekly = /FREQ=WEEKLY/i.test(when);
    const dayEn: Record<string, string> = {
      MO: "Monday",
      TU: "Tuesday",
      WE: "Wednesday",
      TH: "Thursday",
      FR: "Friday",
      SA: "Saturday",
      SU: "Sunday",
    };
    const dayDe: Record<string, string> = {
      MO: "Montag",
      TU: "Dienstag",
      WE: "Mittwoch",
      TH: "Donnerstag",
      FR: "Freitag",
      SA: "Samstag",
      SU: "Sonntag",
    };
    if (daily) return lang === "de" ? "Jeden Tag" : "Every day";
    if (by) {
      return lang === "de"
        ? `Jeden ${dayDe[by] ?? by}`
        : `Every ${dayEn[by] ?? by}`;
    }
    if (weekly) return lang === "de" ? "Wöchentlich" : "Weekly";
  }
  if (/^every\b/i.test(when) || /^weekly\b/i.test(when) || /^jeden\b/i.test(when)) {
    if (lang !== "de") return when.replace(/^Jeden\b/i, "Every").replace(/^Jeden\b/, "Every");
    const dayMap: Record<string, string> = {
      monday: "Montag",
      tuesday: "Dienstag",
      wednesday: "Mittwoch",
      thursday: "Donnerstag",
      friday: "Freitag",
      saturday: "Samstag",
      sunday: "Sonntag",
      montag: "Montag",
      dienstag: "Dienstag",
      mittwoch: "Mittwoch",
      donnerstag: "Donnerstag",
      freitag: "Freitag",
      samstag: "Samstag",
      sonntag: "Sonntag",
    };
    const m = when.match(/\b(?:every|jeden)\s+(\w+)/i);
    if (m) {
      const day = dayMap[m[1]!.toLowerCase()];
      if (day) {
        const rest = when.replace(/\b(?:every|jeden)\s+\w+/i, "").trim();
        return rest ? `Jeden ${day} ${rest}` : `Jeden ${day}`;
      }
    }
    if (/^weekly\b/i.test(when)) return lang === "de" ? "Wöchentlich" : when;
    if (/^every day\b/i.test(when)) return lang === "de" ? "Jeden Tag" : when;
    return when.replace(/^Every\b/i, "Jeden");
  }
  if (when === "soon" || when === "tomorrow") {
    return lang === "de"
      ? when === "tomorrow"
        ? "Morgen"
        : "Bald"
      : when === "tomorrow"
        ? "Tomorrow"
        : "Soon";
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(when)) {
    const iso = when.length === 16 ? `${when}:00` : when;
    // Treat as Berlin local wall time
    const m = when.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
    if (m) {
      return `${formatDayLabel(m[1]!, lang, tz)} ${m[2]}`;
    }
    return `${formatDayLabel(iso, lang, tz)} ${formatClock24(iso, tz)}`;
  }
  return when;
}

/** Filler left after stripping “write/draft/email…” — never use these as search query. */
const DRAFT_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "of",
  "for",
  "to",
  "me",
  "my",
  "please",
  "pls",
  "just",
  "some",
  "any",
  "one",
  "this",
  "that",
  "it",
  "and",
  "or",
  "on",
  "in",
  "with",
  "from",
  "about",
  "can",
  "you",
  "could",
  "would",
  "write",
  "draft",
  "email",
  "mail",
  "reply",
  "antwort",
  "antworte",
  "beantworte",
  "answer",
  "respond",
  "auf",
  "die",
  "der",
  "das",
  "den",
  "dem",
  "eine",
  "einer",
  "entwurf",
  "schreiben",
  "invite",
  "einladung",
  "get",
  "back",
]);

function normalizeMailText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[—–−]/g, "-")
    .replace(/[^a-z0-9äöüß@._+\s-]+/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Expand compound mail refs: "Nominierungs-Mail" → nominierung, nominierungs, … */
function expandMailQueryTokens(query: string): string[] {
  const q = normalizeMailText(query);
  const raw = q
    .split(/[\s/_]+/)
    .flatMap((part) => part.split("-"))
    .map((t) => t.trim())
    .filter((t) => t.length > 2 && !DRAFT_STOPWORDS.has(t) && !/^(e?mail|message|thread|nachricht)$/i.test(t));
  const out = new Set<string>(raw);
  for (const t of raw) {
    // Stem trailing genitive -s / compound jointure (Nominierungs → Nominierung)
    if (t.length > 5 && /[a-zäöüß]s$/i.test(t)) out.add(t.slice(0, -1));
    if (t.length > 6 && /ungs$/i.test(t)) out.add(t.replace(/ungs$/i, "ung"));
    if (/^nominier/i.test(t)) {
      out.add("nominierung");
      out.add("nominier");
      out.add("selection");
      out.add("fragebogen");
    }
    if (/^select/i.test(t)) {
      out.add("selection");
      out.add("nominierung");
      out.add("nominier");
      out.add("fragebogen");
    }
  }
  return [...out];
}

const MAIL_SYNONYMS: Record<string, string[]> = {
  selection: ["selection", "nominier", "nominierung", "auswahl", "fragebogen"],
  nominier: ["selection", "nominier", "nominierung", "auswahl", "fragebogen"],
  nominierung: ["selection", "nominier", "nominierung", "auswahl", "fragebogen"],
  nominierungs: ["selection", "nominier", "nominierung", "auswahl", "fragebogen"],
  fragebogen: ["selection", "nominier", "nominierung", "fragebogen"],
  invoice: ["invoice", "rechnung", "rechnungs"],
  rechnung: ["invoice", "rechnung"],
  travel: ["travel", "reise", "reiseunterlagen", "reisekosten"],
  reise: ["travel", "reise", "reiseunterlagen"],
  sponsor: ["sponsor", "apexwear", "campaign", "partnerships"],
  apex: ["apexwear", "campaign", "sponsor"],
  apexwear: ["apexwear", "campaign", "sponsor"],
  brand: ["campaign", "sponsor", "apexwear"],
};

const WIRE_LOOKALIKE_RE =
  /\b(wire details|bank details|iban|sponsorship fee|apexwear-brands\.example|routing number|confirm your bank)\b/i;

/** Whole-token match so "sponsor" does not hit "sponsorship". */
function mailTokenHit(hay: string, token: string): boolean {
  if (!token || token.length < 3) return false;
  if (hay.includes(token) && (token.length >= 6 || hay === token)) return true;
  try {
    return new RegExp(`(?:^|[^a-z0-9äöüß])${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[^a-z0-9äöüß]|$)`, "i").test(
      hay,
    );
  } catch {
    return hay.includes(token);
  }
}

/** Prefer subject/from hits so a pasted thread title doesn’t match unrelated body text (e.g. “priorities… ApexWear”). */
function searchEmails(ctx: AssistantContext, query: string, limit = 5): BriefingInboxItem[] {
  const q = normalizeMailText(query);
  if (!q) return [];
  const inbox = triagedInbox(ctx);

  // Waiting / needs-you mailbox view
  if (
    /\b(needs[_ ]?you|waiting|owing|unanswered|haven.?t answered|needs? (me|you))\b/i.test(query)
  ) {
    return inbox.filter((i) => i.bucket === "needs_you").slice(0, limit);
  }

  const exactSubject = inbox.filter((i) => normalizeMailText(i.subject ?? "") === q);
  if (exactSubject.length) return exactSubject.slice(0, limit);

  const vagueBrandQuery = /^(sponsor|apex|apexwear|nike|brand|campaign)$/i.test(q);
  const queryMentionsWire = /\b(wire|bank|iban|fee|überweis)\b/i.test(q);

  const subjectContains = inbox.filter((i) => {
    const sub = normalizeMailText(i.subject ?? "");
    if (!(sub.includes(q) || q.includes(sub))) return false;
    // Vague sponsor/brand queries must not prefer payment/wire lookalikes
    if (vagueBrandQuery && !queryMentionsWire && WIRE_LOOKALIKE_RE.test(`${i.subject} ${i.from}`)) {
      return false;
    }
    return true;
  });
  if (subjectContains.length) return subjectContains.slice(0, limit);

  // Compound + synonym tokens (Nominierungs-Mail → nominierung)
  const tokens = expandMailQueryTokens(q);
  if (q.length >= 12 && tokens.length >= 2) {
    const scored = inbox
      .map((i) => {
        const sub = normalizeMailText(i.subject ?? "");
        const hits = tokens.filter((t) => sub.includes(t)).length;
        return { i, hits };
      })
      .filter((x) => x.hits >= Math.min(2, tokens.length))
      .sort((a, b) => b.hits - a.hits);
    if (scored.length) return scored.slice(0, limit).map((x) => x.i);
  }

  const expanded = new Set<string>([q, ...tokens]);
  for (const t of [q, ...tokens]) {
    for (const syn of MAIL_SYNONYMS[t] ?? []) expanded.add(syn);
    // Prefix synonym keys (nominierungs… → nominier)
    for (const [key, syns] of Object.entries(MAIL_SYNONYMS)) {
      if (t.startsWith(key) || key.startsWith(t)) {
        for (const syn of syns) expanded.add(syn);
      }
    }
  }

  // Score sender (people) + subject compound parts + light body keywords
  const scoredMail = inbox
    .map((i) => {
      const local = (i.from.split("@")[0] ?? "").toLowerCase();
      const domain = (i.from.split("@")[1] ?? "").toLowerCase();
      const display = emailFromDisplay(i.from).toLowerCase();
      const sub = normalizeMailText(i.subject ?? "");
      const body = normalizeMailText(
        `${i.summary ?? ""} ${ctx.bodies?.[i.messageId] ?? ""}`.slice(0, 800),
      );
      const headerBlob = `${sub} ${local} ${domain} ${display}`;
      let score = 0;
      for (const t of expanded) {
        if (t.length < 3) continue;
        if (mailTokenHit(local, t)) score += 5;
        if (mailTokenHit(domain, t)) score += 3;
        if (mailTokenHit(display, t) || display.split(/\s+/).some((p) => p.startsWith(t))) score += 6;
        if (mailTokenHit(sub, t)) score += 8;
        // Compound subject parts: Nominierungsfragebogen contains nominierung
        if (t.length >= 5 && sub.replace(/-/g, "").includes(t.replace(/-/g, ""))) score += 6;
        if (mailTokenHit(body, t)) score += 2;
      }
      // Prefer selection/Nominierung threads over fan-mail when query is about that
      if (
        /nominier|selection|fragebogen|auswahl/i.test([...expanded].join(" ")) &&
        /nominier|selection|fragebogen/i.test(`${sub} ${i.from}`)
      ) {
        score += 12;
      }
      if (/fanmail|inspiration|danke für/i.test(`${sub} ${i.from}`) && score < 10) {
        score -= 4;
      }
      // Vague sponsor/brand: prefer real needs-you threads; bury wire lookalikes
      if (vagueBrandQuery || /\b(sponsor|apexwear|campaign|brand)\b/i.test([...expanded].join(" "))) {
        if (i.bucket === "needs_you") score += 10;
        if (/apexwear\.example/i.test(i.from) && !/apexwear-brands/i.test(i.from)) score += 8;
        if (!queryMentionsWire && WIRE_LOOKALIKE_RE.test(`${i.subject} ${i.from} ${body}`)) {
          score -= 40;
        }
      } else if (!queryMentionsWire && WIRE_LOOKALIKE_RE.test(`${headerBlob} ${body}`) && score < 12) {
        score -= 20;
      }
      return { i, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (scoredMail.length) {
    return scoredMail.slice(0, limit).map((x) => x.i);
  }

  return inbox
    .filter((i) => {
      const body = ctx.bodies?.[i.messageId] ?? "";
      // Never surface payment/wire lookalikes from a vague body-only hit (e.g. “sponsor”).
      if (
        WIRE_LOOKALIKE_RE.test(`${i.subject} ${i.from} ${i.summary} ${body}`) &&
        !queryMentionsWire &&
        !normalizeMailText(`${i.subject} ${i.from}`).includes(q)
      ) {
        return false;
      }
      const headerHit =
        mailTokenHit(normalizeMailText(`${i.subject} ${i.from} ${i.summary}`), q) ||
        tokens.some((t) => mailTokenHit(normalizeMailText(`${i.subject} ${i.from}`), t));
      if (headerHit) return true;
      const blob = normalizeMailText(`${i.subject} ${i.from} ${i.summary} ${body}`);
      return mailTokenHit(blob, q) || tokens.some((t) => mailTokenHit(blob, t));
    })
    .slice(0, limit);
}

/**
 * Heuristic: short 1–2 token replies without subject punctuation look like a person name.
 * Longer / punctuated / brand-y lines are treated as subject/topic search.
 */
export function looksLikePersonName(userText: string): boolean {
  const raw = userText.trim();
  if (!raw || raw.length > 48) return false;
  if (/[—–−:@/\\|#*]/.test(raw)) return false;
  if (/\b(re:|fw:|fwd:|campaign|interview|agreement|request|options|invoice|contract)\b/i.test(raw)) {
    return false;
  }
  const parts = raw.split(/\s+/).filter(Boolean);
  if (parts.length === 0 || parts.length > 3) return false;
  // "ApexWear", "Nike", "HydroFuel" — brand tokens, not surnames
  if (parts.some((p) => /[A-Z]{2,}/.test(p) && p.length > 6)) return false;
  if (parts.some((p) => /\d/.test(p) || p.includes("@"))) return false;
  return parts.every((p) => /^[\p{L}][\p{L}'’.-]*$/u.test(p));
}

export type SubjectMatch =
  | { kind: "exact"; item: BriefingInboxItem }
  | { kind: "likely"; items: BriefingInboxItem[] }
  | { kind: "none" };

/** Rank inbox subjects against what the user typed (exact → likely shortlist → none). */
export function matchSubjectsForDraft(ctx: AssistantContext, userText: string): SubjectMatch {
  const q = normalizeMailText(userText);
  if (q.length < 3) return { kind: "none" };
  const inbox = triagedInbox(ctx);

  const exact = inbox.filter((i) => normalizeMailText(i.subject ?? "") === q);
  if (exact.length === 1) return { kind: "exact", item: exact[0]! };
  if (exact.length > 1) return { kind: "likely", items: exact.slice(0, 5) };

  const contains = inbox.filter((i) => {
    const sub = normalizeMailText(i.subject ?? "");
    if (!sub) return false;
    return sub.includes(q) || (q.includes(sub) && sub.length >= 12);
  });
  if (contains.length === 1) return { kind: "exact", item: contains[0]! };
  if (contains.length > 1) return { kind: "likely", items: contains.slice(0, 5) };

  const tokens = q.split(/\s+/).filter((t) => t.length > 2 && !DRAFT_STOPWORDS.has(t));
  if (tokens.length === 0) return { kind: "none" };

  const scored = inbox
    .map((i) => {
      const sub = normalizeMailText(i.subject ?? "");
      const hits = tokens.filter((t) => sub.includes(t)).length;
      const ratio = hits / tokens.length;
      return { i, hits, ratio };
    })
    .filter((x) => x.hits > 0 && (x.ratio >= 0.6 || x.hits >= 3))
    .sort((a, b) => b.hits - a.hits || b.ratio - a.ratio);

  if (!scored.length) return { kind: "none" };
  // Single strong hit (≥80% tokens or all tokens) → treat as exact enough to draft
  if (scored.length === 1 && scored[0]!.ratio >= 0.8) {
    return { kind: "exact", item: scored[0]!.i };
  }
  if (scored[0]!.ratio >= 0.8 && scored[1] && scored[1].ratio < 0.5) {
    return { kind: "exact", item: scored[0]!.i };
  }
  return { kind: "likely", items: scored.slice(0, 5).map((x) => x.i) };
}

/** Back-compat helper: single best subject match when unambiguous. */
export function findMessageBySubject(
  ctx: AssistantContext,
  userText: string,
): BriefingInboxItem | undefined {
  const m = matchSubjectsForDraft(ctx, userText);
  return m.kind === "exact" ? m.item : undefined;
}

function formatMailChoiceList(hits: BriefingInboxItem[], lang: FormatLang = "en"): string {
  const items = hits.map(
    (h) =>
      `${h.subject} — ${emailFromDisplay(h.from)}${h.summary ? ` (${h.summary})` : ""}`,
  );
  return formatSections(
    [{ title: sectionLabel("emails", lang), items, numbered: true }],
    { lang, lead: "" },
  );
}

/** Structured help menu when intent is unclear — same visual shape as day briefing. */
export function formatHelpMenu(
  assistantName: string,
  needingYou: string[] = [],
  lang: FormatLang = "en",
): string {
  const sections: Array<{ title: string; items: string[]; numbered?: boolean }> = [
    {
      title: sectionLabel("helpWith", lang),
      items: [
        lang === "de" ? "Heute oder morgen briefen" : "Brief today or tomorrow",
        lang === "de" ? "Mails suchen und Antworten entwerfen" : "Search mail and draft replies",
        lang === "de" ? "Threads verfolgen" : "Track threads",
        lang === "de" ? "Erinnerungen setzen" : "Set reminders",
        lang === "de" ? "Termine vorschlagen" : "Propose meetings",
      ],
    },
  ];
  if (needingYou.length) {
    sections.push({
      title: sectionLabel("emails", lang),
      items: needingYou,
      numbered: true,
    });
  }
  sections.push({
    title: sectionLabel("tryAsking", lang),
    items: [
      lang === "de" ? "Was ist heute wichtig?" : "What's urgent today?",
      lang === "de" ? "Was habe ich morgen?" : "What do I have tomorrow?",
      lang === "de" ? "Gibt es Konflikte?" : "Any calendar conflicts?",
    ],
  });
  return formatSections(sections, {
    lang,
    lead: lang === "de" ? `${assistantName} hier.` : `${assistantName} here.`,
  });
}

function formatBriefing(b: BriefingDoc, heading: string, lang: FormatLang = "en"): string {
  const emptyDay = /no fixed appointments|keine festen termine/i.test(b.scheduleSummary);
  const scheduleItems = emptyDay
    ? [b.scheduleSummary]
    : b.scheduleSummary
        // New briefings join items with " • " so "All day · Title" stays intact.
        // Older strings used " · " — only split on that when no " • " is present.
        .split(b.scheduleSummary.includes(" • ") ? /\s•\s/ : /\s·\s/)
        .map((s) => s.trim())
        .filter(Boolean);

  const sections: Array<{ title: string; items: string[]; numbered?: boolean }> = [];

  if (scheduleItems.length) {
    sections.push({
      title: sectionLabel("calendar", lang),
      items: emptyDay && scheduleItems[0] ? [scheduleItems[0]] : scheduleItems,
    });
  } else {
    sections.push({
      title: sectionLabel("calendar", lang),
      items: [lang === "de" ? "Nichts im Kalender" : "Nothing on the calendar"],
    });
  }

  if (b.conflicts.length) {
    sections.push({
      title: sectionLabel("conflicts", lang),
      items: b.conflicts.map((c) => c.note),
    });
  }

  if (b.topEmails.length) {
    const inboxOnly =
      b.topEmails.length === 1 &&
      /^(Inbox:|Posteingang:)/i.test(b.topEmails[0]!.summary) &&
      !b.topEmails[0]!.messageId;
    sections.push({
      title: sectionLabel("emails", lang),
      items: b.topEmails.map((t) => t.summary),
      numbered: !inboxOnly,
    });
  }

  if (b.deadlines.length) {
    sections.push({
      title: sectionLabel("deadlines", lang),
      items: b.deadlines,
    });
  }

  if (b.restGaps.length && b.restGaps[0]) {
    sections.push({
      title: sectionLabel("protect", lang),
      items: [b.restGaps[0]],
    });
  }

  const multi =
    [b.conflicts.length, b.topEmails.length, b.deadlines.length, b.restGaps.length].some(
      (n) => n > 0,
    ) || scheduleItems.length >= 3;

  return formatReplyOrProse(sections, {
    lang,
    lead: heading.replace(/\s+$/, ""),
    forceSections: multi,
  });
}

function formatConflicts(
  ctx: AssistantContext,
  rangeHint?: string,
  lang: FormatLang = "en",
  dayFilterIso?: string | null,
): string {
  const eventsById = Object.fromEntries(ctx.events.map((e) => [e.sourceEventId, e]));
  const now = ctx.now ?? new Date();
  const tz = ctx.timeZone ?? DEFAULT_TZ;
  const range = (rangeHint ?? "all").toLowerCase();
  const horizonMs =
    range === "today"
      ? 24 * 60 * 60_000
      : range === "week"
        ? 7 * 24 * 60 * 60_000
        : 21 * 24 * 60 * 60_000;

  const conflicts = ctx.conflicts.filter((c) => {
    const t = new Date(c.overlapStart).getTime();
    if (dayFilterIso) {
      return localDateInTz(new Date(c.overlapStart), tz) === dayFilterIso;
    }
    return t >= now.getTime() - 60 * 60_000 && t <= now.getTime() + horizonMs;
  });

  if (conflicts.length === 0) {
    return lang === "de"
      ? "Keine Kalenderkonflikte zwischen Google und Microsoft in dem Zeitraum."
      : "No calendar conflicts across Google and Microsoft in that window.";
  }

  // One line per conflict: bold date/time — titles (no newline inside the item).
  const items = conflicts.map((c) => {
    const a = eventsById[c.eventIdA];
    const b = eventsById[c.eventIdB];
    const src = (e?: { source?: string }) =>
      e?.source === "microsoft" ? "Microsoft" : "Google";
    const aTitle = a?.title ?? "Event A";
    const bTitle = b?.title ?? "Event B";
    const when = `**${formatDayLabel(c.overlapStart, lang, tz)} · ${formatClock24(c.overlapStart, tz)}–${formatClock24(c.overlapEnd, tz)}**`;
    const pair = `${aTitle} (${src(a)}) ↔ ${bTitle} (${src(b)})`;
    return `${when} — ${pair}`;
  });

  return formatSections(
    [{ title: sectionLabel("conflicts", lang), items, numbered: true }],
    {
      lang,
      lead:
        lang === "de"
          ? `${conflicts.length} Konflikt${conflicts.length === 1 ? "" : "e"} über Google + Microsoft.`
          : `Found ${conflicts.length} calendar conflict${conflicts.length === 1 ? "" : "s"} across Google + Microsoft.`,
      followUp:
        lang === "de"
          ? "Nichts wurde automatisch gelöst — prüf Today → Coming up."
          : "Nothing was auto-resolved — fix them in Today → Coming up.",
    },
  );
}

const DATE_TOKEN_WEEKDAY: Record<string, number> = {
  sunday: 0,
  sun: 0,
  sonntag: 0,
  monday: 1,
  mon: 1,
  montag: 1,
  tuesday: 2,
  tue: 2,
  dienstag: 2,
  wednesday: 3,
  wed: 3,
  mittwoch: 3,
  thursday: 4,
  thu: 4,
  donnerstag: 4,
  friday: 5,
  fri: 5,
  freitag: 5,
  saturday: 6,
  sat: 6,
  samstag: 6,
};

/**
 * Accept today/tomorrow/übermorgen, weekday names, or YYYY-MM-DD.
 * Anything else → null (ask — never Invalid Date / help menu).
 */
function resolveDateToken(
  token: string | undefined,
  now: Date,
  tz = "Europe/Berlin",
): string | null {
  const t = (token ?? "today").toLowerCase().trim();
  if (t === "today" || t === "heute") return localDateInTz(now, tz);
  if (t === "tomorrow" || t === "morgen") {
    return addDaysToIsoDate(localDateInTz(now, tz), 1);
  }
  if (t === "übermorgen" || t === "uebermorgen" || t === "day after tomorrow") {
    return addDaysToIsoDate(localDateInTz(now, tz), 2);
  }
  if (t === "yesterday" || t === "gestern") {
    return addDaysToIsoDate(localDateInTz(now, tz), -1);
  }
  if (t === "vorgestern") {
    return addDaysToIsoDate(localDateInTz(now, tz), -2);
  }
  if (t === "next week") {
    return addDaysToIsoDate(localDateInTz(now, tz), 7);
  }
  if (t in DATE_TOKEN_WEEKDAY) {
    return nextWeekdayIso(now, DATE_TOKEN_WEEKDAY[t]!, tz);
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  return null;
}

function askWhichDay(ctx: AssistantContext): AssistantTurnResult {
  return {
    message: {
      role: "assistant",
      text: "Which day do you mean?",
      sources: [],
      contextRef: ctx.contextRef,
    },
    actionCards: [],
    routeSource: "clarify",
  };
}

/** Keep only meaningful tokens for mail search (drops “for for”, “of”, etc.). */
export function cleanDraftSearchQuery(...parts: Array<string | undefined | null>): string | undefined {
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    if (!part) continue;
    for (const raw of part.toLowerCase().split(/[^a-z0-9.@_+-]+/i)) {
      const t = raw.trim();
      if (!t || t.length < 2) continue;
      if (DRAFT_STOPWORDS.has(t)) continue;
      if (seen.has(t)) continue;
      seen.add(t);
      tokens.push(t);
    }
  }
  return tokens.length ? tokens.join(" ") : undefined;
}

/** Pull who/topic hints out of casual draft asks. */
export function extractDraftHints(userText: string): {
  fromHint?: string;
  topic?: string;
  query?: string;
  intent?: string;
} {
  const text = userText.trim();
  const lower = text.toLowerCase();

  // Possessive / named email: "Pia's email", "answer the selection email", "Nominierungs-Mail"
  const namedMail = (
    lower.match(/\b([a-zäöüß][\wäöüß.-]*)['’]s\s+(?:e-?mail|mail|message|thread)\b/i)?.[1] ??
    lower.match(
      /\b(?:answer|reply(?:ing)?\s+to|respond\s+to|get\s+back\s+to|antworte(?:\s+auf)?|beantworte(?:\s+auf)?)\s+(?:the\s+|die\s+|den\s+|das\s+)?([a-zäöüß][\wäöüß]{2,40})-(?:e-?mail|mail)\b/i,
    )?.[1] ??
    lower.match(
      /\b(?:answer|reply(?:ing)?\s+to|respond\s+to|get\s+back\s+to|antworte(?:\s+auf)?|beantworte(?:\s+auf)?)\s+(?:the\s+|die\s+|den\s+|das\s+)?([a-zäöüß][\wäöüß.'’-]*?)(?:['’]s)?\s+(?:e-?mail|mail|message|thread)\b/i,
    )?.[1] ??
    lower.match(
      /\b(?:the\s+|die\s+)?([a-zäöüß][\wäöüß.'’-]*?)(?:['’]s)?\s+(?:e-?mail|mail)\b/i,
    )?.[1]
  )?.replace(/-+$/g, "");

  const fromRaw =
    lower.match(/\b(?:from|von|by)\s+([a-z0-9._@+-]+(?:\s+[a-z0-9._@+-]+)?)/i)?.[1] ??
    // German “an X” — don’t treat English “an email” as a recipient
    lower.match(/\b(?:to|für|reply(?:ing)?\s+to)\s+([a-z0-9._@+-]+(?:\s+[a-z0-9._@+-]+)?)/i)?.[1] ??
    lower.match(/\ban\s+(?!email\b|mail\b|reply\b)([a-z0-9._@+-]+(?:\s+[a-z0-9._@+-]+)?)/i)?.[1] ??
    // "answer Pia's email" / "Pia's email"
    lower.match(/\b([a-zäöüß][\wäöüß.-]*)['’]s\s+(?:e-?mail|mail)\b/i)?.[1];
  const fromCandidate = fromRaw && !DRAFT_STOPWORDS.has(fromRaw.toLowerCase()) ? fromRaw : undefined;
  // Named mail refs like "selection" / "Nominierungs" are topics, not people — unless possessive
  const from =
    fromCandidate &&
    !/^(selection|nominier|nominierung|nominierungs|fragebogen|auswahl)$/i.test(fromCandidate)
      ? fromCandidate
      : undefined;
  const topic =
    lower.match(/\b(?:about|re|bezüglich|wegen|zum thema)\s+(.+)$/i)?.[1]?.trim() ??
    (namedMail && !DRAFT_STOPWORDS.has(namedMail.toLowerCase()) ? namedMail : undefined);
  let intent: string | undefined;
  if (/\baccept|confirm|yes\b/i.test(lower)) intent = "accept";
  if (/\bdeclin|reject|can't|cannot|no thanks\b/i.test(lower)) intent = "decline";

  const stripped = text
    .replace(
      /\b(can you|could you|please|pls|write|draft|email|mail|reply|antwort(?:e)?|beantwort(?:e)?|answer|respond|get back to|entwurf|schreiben|of an?|an?|for|auf|die|der|das)\b/gi,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();

  const query = cleanDraftSearchQuery(from, topic, namedMail, stripped);

  return {
    fromHint: from?.trim(),
    topic: topic?.replace(/[?.!]+$/, "").trim(),
    query,
    intent,
  };
}

function proposeDraftCard(
  ctx: AssistantContext,
  messageId: string,
  intent?: string,
  opts?: { allowRefine?: boolean },
): AssistantTurnResult | null {
  const message = ctx.messages.find((m) => m.sourceMessageId === messageId);
  if (!message) return null;
  const openDraft =
    ctx.activeEmail?.messageId === messageId && ctx.activeEmail?.draftBody?.trim()
      ? ctx.activeEmail.draftBody
      : ctx.focus?.openReplyDraft?.messageId === messageId
        ? ctx.focus.openReplyDraft.body
        : undefined;
  // Only refine an unsent proposed reply for this same thread — never a sent body.
  const refining = Boolean(opts?.allowRefine) && Boolean(openDraft?.trim());
  const tone = detectDraftTone(intent);
  const deUser = detectReplyLang(intent ?? "") === "de";
  // "kürzer" on an already one-line draft → say so instead of rewriting identically
  if (refining && tone === "concise" && openDraft && draftCoreSentenceCount(openDraft) <= 1) {
    return {
      message: {
        role: "assistant",
        text: deUser
          ? "Ist schon eine Zeile — soll ich die Anrede weglassen?"
          : "It's already one line — want me to drop the greeting line?",
        sources: [messageId],
        contextRef: messageId,
      },
      actionCards: [],
      toolUsed: "draft_reply",
      openReplyDraft: { messageId, body: openDraft },
    };
  }
  const draft = draftReply({
    message,
    body: ctx.bodies?.[message.sourceMessageId] ?? ctx.activeEmail?.bodyPreview,
    intent,
    profile: ctx.profile,
    baseBody: refining ? openDraft : undefined,
  });
  const threadDe =
    detectThreadLang(
      `${message.subject}\n${message.snippet}\n${ctx.bodies?.[message.sourceMessageId] ?? ""}`,
    ) === "de";
  const actionCards: ActionCard[] = [
    {
      type: "send_email",
      title: refining
        ? threadDe || deUser
          ? "Aktualisierte Antwort"
          : "Updated reply"
        : threadDe || deUser
          ? "Antwort senden"
          : "Send reply",
      summary: draft.body.slice(0, 140),
      payload: {
        to: message.from,
        subject: `Re: ${message.subject}`,
        body: draft.body,
        threadId: message.threadId,
        messageId: message.sourceMessageId,
        sources: draft.sources,
      },
      status: "proposed",
      sources: draft.sources,
    },
  ];
  // Keep chat light: first draft explains Approve once; refinements mirror what they asked.
  let text: string;
  if (refining) {
    const label =
      tone === "default" && isDraftRefineRequest(intent)
        ? deUser
          ? "angepasst"
          : "adjusted"
        : describeDraftTone(tone === "default" ? "natural" : tone);
    text = deUser ? `Habe es ${label} gemacht.` : `Made it ${label}.`;
  } else {
    text = deUser || threadDe
      ? `Entwurf bereit für „${message.subject}“. Freigeben zum Senden — ohne dich geht nichts raus.`
      : `Draft ready for “${message.subject}”. Approve to send — nothing goes out without you.`;
  }
  return {
    message: {
      role: "assistant",
      text,
      sources: draft.sources,
      actionCards,
      contextRef: message.sourceMessageId,
    },
    actionCards,
    openReplyDraft: { messageId: message.sourceMessageId, body: draft.body },
  };
}

/**
 * Draft intake: say yes → need who/topic →
 * - person name → search From
 * - not a name (subject/topic as written) → match subjects (exact draft / likely ask which)
 */
/** Show original email body — what she expects for “what was the original email about?” */
export function runReadEmailHandler(
  args: ReadEmailArgsT,
  ctx: AssistantContext,
  userText: string,
): AssistantTurnResult {
  const queryFromText =
    userText
      .toLowerCase()
      .match(/\b(?:the\s+)?([a-zäöüß][\wäöüß.-]{2,40})\s+(?:e-?mail|mail|message|thread)\b/i)?.[1] ??
    undefined;
  const query =
    args.query ||
    (queryFromText &&
    !/^(the|this|that|original|meine|my|eine|an|die|der|das)$/i.test(queryFromText)
      ? queryFromText
      : undefined);

  // Named query (“selection email”) wins over sticky focus so we don't open the wrong thread
  let message: (typeof ctx.messages)[number] | undefined;
  if (!query) {
    const messageId = args.messageId || ctx.contextRef;
    message = messageId
      ? ctx.messages.find((m) => m.sourceMessageId === messageId)
      : undefined;
  } else if (args.messageId) {
    message = ctx.messages.find((m) => m.sourceMessageId === args.messageId);
  }

  if (!message && query) {
    const matched = matchSubjectsForDraft(ctx, query);
    if (matched.kind === "exact") {
      message = ctx.messages.find((m) => m.sourceMessageId === matched.item.messageId);
    } else if (matched.kind === "likely") {
      return {
        message: {
          role: "assistant",
          text: `A few emails could be the one:\n${formatMailChoiceList(matched.items)}\n\nWhich should I open (number or subject)?`,
          sources: matched.items.map((h) => h.messageId),
          contextRef: ctx.contextRef,
        },
        actionCards: [],
        toolUsed: "read_email",
        routeSource: "clarify",
      };
    } else {
      const hits = searchEmails(ctx, query, 5);
      if (hits.length === 1) {
        message = ctx.messages.find((m) => m.sourceMessageId === hits[0]!.messageId);
      } else if (hits.length > 1) {
        // Prefer Nominierungsfragebogen / exact subject keyword when query is a sender cue
        const preferred = hits.find((h) =>
          /nominier|selection|fragebogen/i.test(`${h.subject} ${h.from}`),
        );
        if (preferred && /selection|nominier|fragebogen/i.test(query)) {
          message = ctx.messages.find((m) => m.sourceMessageId === preferred.messageId);
        } else {
          return {
            message: {
              role: "assistant",
              text: `A few emails fit “${query}”:\n${formatMailChoiceList(hits)}\n\nWhich should I open?`,
              sources: hits.map((h) => h.messageId),
              contextRef: ctx.contextRef,
            },
            actionCards: [],
            toolUsed: "read_email",
            routeSource: "clarify",
          };
        }
      }
    }
  }

  if (!message) {
    return {
      message: {
        role: "assistant",
        text: "Which email should I open? Paste the subject, or tell me who it’s from.",
        sources: [],
        contextRef: ctx.contextRef,
      },
      actionCards: [],
      toolUsed: "read_email",
      routeSource: "clarify",
    };
  }

  const body =
    ctx.bodies?.[message.sourceMessageId]?.trim() ||
    message.snippet?.trim() ||
    "(No body text in the demo seed for this message.)";

  return {
    message: {
      role: "assistant",
      text: [
        `Here’s the original email:`,
        ``,
        `From: ${message.from}`,
        `Subject: ${message.subject}`,
        `Received: ${message.receivedAt}`,
        ``,
        body,
      ].join("\n"),
      sources: [message.sourceMessageId],
      contextRef: message.sourceMessageId,
    },
    actionCards: [],
    toolUsed: "read_email",
  };
}

function looksLikeExplicitThreadReply(text: string): boolean {
  return (
    /\b(reply|respond|answer|get\s+back\s+to|antwort|antworte|beantworte)\b/i.test(text) ||
    /\b(this|that)\s+(email|mail|thread|message)\b/i.test(text) ||
    /\b(auf diese|auf diese e-?mail|diese mail|diesen thread)\b/i.test(text) ||
    /\b(write|draft).{0,40}\b(reply|antwort)\b/i.test(text)
  );
}

function emailPickerPending(
  hits: BriefingInboxItem[],
  userText: string,
  lang: FormatLang = "en",
): NonNullable<AssistantTurnResult["pendingClarification"]> {
  return {
    question:
      lang === "de"
        ? "Welche E-Mail meinst du?"
        : "Which email should I open?",
    options: hits.slice(0, 3).map((h) => ({
      label: `${emailFromDisplay(h.from)} — ${h.subject}`,
      value: h.messageId,
    })),
    bestGuess: hits[0]?.messageId,
    forTool: "draft_reply",
    missingSlot: "message",
    utterance: userText,
    partialArgs: {},
  };
}

export function runDraftReplyHandler(
  args: DraftReplyArgsT,
  ctx: AssistantContext,
  userText: string,
): AssistantTurnResult {
  // Recipient-style compose must never draft an old thread via sticky focus.
  if (
    (wantsComposeEmail(userText) || wantsReuseLastEmail(userText)) &&
    !looksLikeExplicitThreadReply(userText)
  ) {
    return runComposeEmail(userText, ctx, {
      to: typeof args.fromHint === "string" ? args.fromHint : undefined,
      intent: typeof args.intent === "string" ? args.intent : undefined,
    });
  }

  // Emoji-only must never become a subject search
  if (/^[\s\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\u200D]+$/u.test(userText.trim())) {
    const de = detectReplyLang(userText) === "de";
    return {
      message: {
        role: "assistant",
        text: de ? "Alles klar — melde dich einfach." : "Got it — just say the word.",
        sources: [],
        contextRef: ctx.contextRef,
      },
      actionCards: [],
      toolUsed: "general_chat",
    };
  }

  // Refine while an email picker / open draft is available → pick #1 and refine, or re-ask
  if (isDraftRefineRequest(userText) && !args.messageId) {
    // Open compose draft takes refine verbs when there's no open reply draft
    if (ctx.focus?.composeDraft?.body?.trim() && !ctx.focus?.openReplyDraft?.body) {
      return runComposeEmail(userText, ctx, {});
    }
    const pending = ctx.focus?.pendingClarification;
    const pendingOpts =
      pending && typeof pending !== "string" && pending.forTool === "draft_reply"
        ? pending.options
        : undefined;
    const pickId =
      ctx.focus?.openReplyDraft?.messageId ||
      pendingOpts?.[0]?.value ||
      pickLastResultEmail(ctx.focus?.lastResult, 1)?.id ||
      ctx.focus?.focusedMessageId ||
      ctx.activeEmail?.messageId;
    if (pickId) {
      const drafted = proposeDraftCard(ctx, pickId, userText, { allowRefine: true });
      if (drafted) {
        if (!drafted.actionCards.length) return drafted; // already-one-line note
        const label =
          pendingOpts?.[0]?.label?.split("—")[1]?.trim() ||
          pickLastResultEmail(ctx.focus?.lastResult, 1)?.subject ||
          ctx.messages.find((m) => m.sourceMessageId === pickId)?.subject ||
          "that thread";
        const de = detectReplyLang(userText) === "de";
        return {
          ...drafted,
          message: {
            ...drafted.message,
            text: de
              ? `Nutze „${label}“ —\n\n${drafted.message.text}`
              : `Using “${label}” —\n\n${drafted.message.text}`,
          },
        };
      }
    }
    if (pendingOpts?.length) {
      const de = detectReplyLang(userText) === "de";
      return {
        message: {
          role: "assistant",
          text: de
            ? "Welche soll ich kürzen oder umformulieren — 1, 2 oder 3?"
            : "Which one should I shorten — 1, 2 or 3?",
          sources: pendingOpts.map((o) => o.value),
          contextRef: ctx.contextRef,
          clarifyOptions: pendingOpts,
        },
        actionCards: [],
        toolUsed: "draft_reply",
        routeSource: "clarify",
        pendingClarification: pending && typeof pending !== "string" ? pending : undefined,
      };
    }
  }

  const hints = extractDraftHints(userText);
  const explicitThread = looksLikeExplicitThreadReply(userText);
  const messageId =
    args.messageId ||
    (explicitThread ? ctx.activeEmail?.messageId || ctx.contextRef : undefined);
  const intent = args.intent || hints.intent || userText;
  const rawHint = (args.topic || args.query || args.fromHint || userText).trim();
  const allowRefine = explicitThread || Boolean(args.messageId);

  // Topic Ask / pinned email: only when she clearly means this/that thread or reply.
  if (
    messageId &&
    explicitThread &&
    (ctx.activeEmail?.messageId === messageId || ctx.contextRef === messageId)
  ) {
    const drafted = proposeDraftCard(ctx, messageId, intent, { allowRefine });
    if (drafted) return drafted;
  }

  if (messageId && (explicitThread || args.messageId)) {
    const drafted = proposeDraftCard(ctx, messageId, intent, { allowRefine });
    if (drafted) return drafted;
  }

  const cleaned = cleanDraftSearchQuery(
    args.fromHint,
    args.topic,
    args.query,
    hints.fromHint,
    hints.topic,
    hints.query,
  );

  // Bare “write a draft” / “draft of email” with no who/topic/subject yet
  const bareDraftAsk =
    /^(can you |could you )?(please )?(write|draft)\b[\w\s'-]*\b(email|mail|reply|entwurf)?\s*\??$/i.test(
      rawHint,
    ) ||
    (/^\s*(write|draft)\b/i.test(rawHint) &&
      !/\b(from|about|to)\s+\S+/i.test(rawHint) &&
      !/[—–:]/.test(rawHint) &&
      !cleaned);
  if (bareDraftAsk && matchSubjectsForDraft(ctx, rawHint).kind === "none") {
    return {
      message: {
        role: "assistant",
        text: `Yes — I can draft that. Who is the email from, and what’s the topic (or paste the subject)? Once I know, I’ll find the thread and propose a reply for your Approve.`,
        sources: [],
        contextRef: ctx.contextRef,
      },
      actionCards: [],
      toolUsed: "draft_reply",
      routeSource: "clarify",
    };
  }

  // Person name / short from-hint → search sender (and light subject fallback)
  if (looksLikePersonName(rawHint) || (hints.fromHint && looksLikePersonName(hints.fromHint))) {
    const who = hints.fromHint || args.fromHint || rawHint;
    const fromHits = triagedInbox(ctx)
      .filter((i) => normalizeMailText(`${i.from} ${i.subject ?? ""}`).includes(normalizeMailText(who)))
      .slice(0, 5);
    if (fromHits.length === 1) {
      const drafted = proposeDraftCard(ctx, fromHits[0]!.messageId, intent);
      if (drafted) return drafted;
    }
    if (fromHits.length > 1) {
      const pending = emailPickerPending(fromHits, userText);
      return {
        message: {
          role: "assistant",
          text: `Yes — a few emails involve “${who}”:\n${formatMailChoiceList(fromHits)}\n\nWhich one should I reply to (number or subject)?`,
          sources: fromHits.map((h) => h.messageId),
          contextRef: ctx.contextRef,
          clarifyOptions: pending.options,
        },
        actionCards: [],
        toolUsed: "draft_reply",
        routeSource: "clarify",
        pendingClarification: pending,
        lastResult: {
          kind: "email_list",
          emails: fromHits.slice(0, 5).map((h, i) => ({
            id: h.messageId,
            ordinal: i + 1,
            from: h.from,
            subject: h.subject ?? "",
          })),
          events: [],
        },
      };
    }
  }

  // Never treat refine / filler phrases as a subject query
  if (
    isDraftRefineRequest(userText) ||
    /^(make it|more formal|kürzer|freundlicher|wärmer|förmlicher|warmer|friendlier|shorter)\b/i.test(
      userText,
    )
  ) {
    const de = detectReplyLang(userText) === "de";
    return {
      message: {
        role: "assistant",
        text: de
          ? "Welche E-Mail soll ich anpassen — sag Nummer oder Betreff?"
          : "Which email should I refine — give me a number or subject?",
        sources: [],
        contextRef: ctx.contextRef,
      },
      actionCards: [],
      toolUsed: "draft_reply",
      routeSource: "clarify",
    };
  }

  // Prefer cleaned topic/query (Nominierungs / selection) over the full utterance
  const subjectQuery =
    (cleaned && cleaned.length >= 3 ? cleaned : undefined) ||
    (hints.topic && hints.topic.length >= 3 ? hints.topic : undefined) ||
    (rawHint.length >= 3 ? rawHint : cleaned ?? rawHint);
  const matched = matchSubjectsForDraft(ctx, subjectQuery);

  if (matched.kind === "exact") {
    const drafted = proposeDraftCard(ctx, matched.item.messageId, intent);
    if (drafted) return drafted;
  }

  if (matched.kind === "likely") {
    const preferred = matched.items.find((h) =>
      /nominier|selection|fragebogen/i.test(`${h.subject} ${h.from}`),
    );
    if (
      preferred &&
      /selection|nominier|fragebogen|auswahl/i.test(subjectQuery) &&
      matched.items.filter((h) =>
        /nominier|selection|fragebogen/i.test(`${h.subject} ${h.from}`),
      ).length === 1
    ) {
      const drafted = proposeDraftCard(ctx, preferred.messageId, intent);
      if (drafted) return drafted;
    }
    const pending = emailPickerPending(matched.items, userText);
    return {
      message: {
        role: "assistant",
        text: `Yes — I couldn’t lock one thread with 100% certainty. Most likely matches for “${subjectQuery}”:\n${formatMailChoiceList(matched.items)}\n\nWhich email did you mean (number or full subject)?`,
        sources: matched.items.map((h) => h.messageId),
        contextRef: ctx.contextRef,
        clarifyOptions: pending.options,
      },
      actionCards: [],
      toolUsed: "draft_reply",
      routeSource: "clarify",
      pendingClarification: pending,
      lastResult: {
        kind: "email_list",
        emails: matched.items.slice(0, 5).map((h, i) => ({
          id: h.messageId,
          ordinal: i + 1,
          from: h.from,
          subject: h.subject ?? "",
        })),
        events: [],
      },
    };
  }

  // Broader email reference search (compound + synonyms)
  const hits = searchEmails(ctx, cleaned || subjectQuery || userText, 5);
  if (hits.length === 1) {
    const drafted = proposeDraftCard(ctx, hits[0]!.messageId, intent);
    if (drafted) return drafted;
  }
  if (hits.length > 1) {
    const preferred = hits.find((h) =>
      /nominier|selection|fragebogen/i.test(`${h.subject} ${h.from}`),
    );
    if (preferred && /selection|nominier|fragebogen|auswahl/i.test(subjectQuery + userText)) {
      const drafted = proposeDraftCard(ctx, preferred.messageId, intent);
      if (drafted) return drafted;
    }
    const pending = emailPickerPending(hits, userText);
    return {
      message: {
        role: "assistant",
        text: `Yes — a few emails might fit “${subjectQuery}”:\n${formatMailChoiceList(hits)}\n\nWhich one should I use (number or subject)?`,
        sources: hits.map((h) => h.messageId),
        contextRef: ctx.contextRef,
        clarifyOptions: pending.options,
      },
      actionCards: [],
      toolUsed: "draft_reply",
      routeSource: "clarify",
      pendingClarification: pending,
      lastResult: {
        kind: "email_list",
        emails: hits.slice(0, 5).map((h, i) => ({
          id: h.messageId,
          ordinal: i + 1,
          from: h.from,
          subject: h.subject ?? "",
        })),
        events: [],
      },
    };
  }

  return {
    message: {
      role: "assistant",
      text: `Yes — happy to draft. I couldn’t find a subject matching “${subjectQuery}”. Paste the subject as it appears in your inbox, or tell me who it’s from.`,
      sources: [],
      contextRef: ctx.contextRef,
    },
    actionCards: [],
    toolUsed: "draft_reply",
    routeSource: "clarify",
  };
}

export function runToolHandler(
  tool: ToolName,
  args: unknown,
  ctx: AssistantContext,
  userText: string,
): AssistantTurnResult {
  const profile = ctx.profile ?? DEFAULT_ATHLETE_PROFILE;
  const assistantName = profile.assistantName ?? ASSISTANT_NAME;
  const now = ctx.now ?? new Date();
  const sources: string[] = [];
  const actionCards: ActionCard[] = [];

  switch (tool) {
    case "find_free_slots": {
      const a = args as FindFreeSlotsArgsT;
      const tz = ctx.timeZone ?? DEFAULT_TZ;
      const dateIso = resolveDateToken(a.date, now, tz);
      if (!dateIso) return askWhichDay(ctx);
      const todayIso = localDateInTz(now, tz);
      const pastDay = isPastCalendarDay(dateIso, now, tz);
      const searchIso = pastDay ? todayIso : dateIso;
      const proposal = parseMeetingRequest({
        text: [
          userText,
          a.durationMinutes ? `${a.durationMinutes} min` : "",
          a.partOfDay ?? "",
          a.attendee ? `with ${a.attendee}` : "",
        ]
          .filter(Boolean)
          .join(" "),
        events: ctx.events,
        profile,
        now,
        targetDateIso: /^\d{4}-\d{2}-\d{2}$/.test(searchIso) ? searchIso : undefined,
      });
      if (a.durationMinutes) proposal.durationMinutes = a.durationMinutes;
      if (a.partOfDay) proposal.partOfDay = a.partOfDay;
      if (a.attendee && !proposal.withWhom) proposal.withWhom = a.attendee;
      const intake = buildMeetingIntake(proposal);
      const lang = detectReplyLang(userText);
      const dayLbl = formatDayLabel(searchIso, lang, tz);
      const pastLine = pastDay
        ? lang === "de"
          ? "Dieser Tag ist schon vorbei. Hier die nächsten freien Zeiten:\n\n"
          : "That day has already passed. Here are the next free times:\n\n"
        : "";
      const slotEvents = (proposal.suggestedSlots ?? []).slice(0, 8).map((s, i) => ({
        ordinal: i + 1,
        id: `slot_${formatTimeInTz(s.start, tz).replace(":", "")}`,
        title: lang === "de" ? "Freier Slot" : "Free slot",
        start: formatTimeInTz(s.start, tz),
        end: formatTimeInTz(s.end, tz),
      }));
      const lastResult: LastResult = {
        kind: "calendar",
        date: searchIso,
        emails: [],
        events: slotEvents,
      };
      return {
        message: {
          role: "assistant",
          text:
            lang === "de"
              ? [
                  pastLine + `Freie Zeiten um ${dayLbl} (Europe/Berlin).`,
                  "Slot, Name, Dauer wählen — Teilnehmer/Ort optional überspringen — dann Vorschlagen → Freigeben.",
                ].join("\n")
              : [
                  pastLine + `Here are free times around ${dayLbl} (Europe/Berlin).`,
                  "Pick a slot, name, duration — Skip optional attendees/location — then Propose → Approve.",
                ].join("\n"),
          sources,
          contextRef: ctx.contextRef,
        },
        actionCards: [],
        meetingIntake: intake,
        lastResult,
        toolUsed: "find_free_slots",
      };
    }
    case "create_meeting": {
      const a = args as CreateMeetingArgsT;
      const tz = ctx.timeZone ?? DEFAULT_TZ;
      const durationMinutes = a.durationMinutes ?? 30;
      const startRaw = String(a.start ?? "");
      const isoClock = startRaw.match(
        /\b(20\d{2}-\d{2}-\d{2})[T ]([01]?\d|2[0-3]):([0-5]\d)\b/,
      );
      const clockOnly = startRaw.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
      const dateToken =
        isoClock?.[1] ??
        (/\btoday\b|\bheute\b/i.test(startRaw)
          ? "today"
          : /\btomorrow\b|\bmorgen\b/i.test(startRaw)
            ? "tomorrow"
            : /^\d{4}-\d{2}-\d{2}/.test(startRaw)
              ? startRaw.slice(0, 10)
              : undefined);
      const dateIso = dateToken ? resolveDateToken(dateToken, now, tz) : null;
      const hh = isoClock ? Number(isoClock[2]) : clockOnly ? Number(clockOnly[1]) : null;
      const mm = isoClock ? Number(isoClock[3]) : clockOnly ? Number(clockOnly[2]) : null;

      if (a.title && dateIso && hh !== null && mm !== null) {
        const [y, m, d] = dateIso.split("-").map(Number);
        const startDt = zonedLocalToUtc(y!, m!, d!, hh, mm, tz);
        const endDt = new Date(startDt.getTime() + durationMinutes * 60_000);
        const card = meetingIntakeToActionCard({
          title: a.title,
          durationMinutes,
          start: startDt.toISOString(),
          end: endDt.toISOString(),
          attendees: a.attendees,
          location: a.location,
          conferenceLink: a.conferenceLink,
        });
        actionCards.push(card);
        const createLang = detectReplyLang(userText);
        const whenLbl = `${formatDayLabel(dateIso, createLang, tz)} ${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
        return {
          message: {
            role: "assistant",
            text:
              createLang === "de"
                ? `Vorschlag: „${a.title}“ für ${whenLbl}. Freigeben zum Anlegen in Google — ohne dich wird nichts geschrieben.`
                : `Proposed “${a.title}” for ${whenLbl}. Approve to create in Google — nothing is written without you.`,
            sources,
            actionCards,
            contextRef: ctx.contextRef,
          },
          actionCards,
        };
      }

      const proposal = parseMeetingRequest({
        text: `${a.title} ${a.start} ${durationMinutes} min ${a.attendees ?? ""}`,
        events: ctx.events,
        profile,
        now,
        targetDateIso: dateIso ?? undefined,
      });
      const slot = proposal.suggestedSlots[0];
      const createLang2 = detectReplyLang(userText);
      if (!slot || !a.title) {
        const intake = buildMeetingIntake(proposal);
        return {
          message: {
            role: "assistant",
            text:
              createLang2 === "de"
                ? "Mir fehlen noch ein paar Details, bevor ich den Termin vorschlagen kann."
                : "I still need a couple of details before proposing the event.",
            sources,
            contextRef: ctx.contextRef,
          },
          actionCards: [],
          meetingIntake: intake,
        };
      }
      const card = meetingIntakeToActionCard({
        title: a.title,
        durationMinutes,
        start: slot.start,
        end: slot.end,
        attendees: a.attendees,
        location: a.location,
        conferenceLink: a.conferenceLink,
      });
      actionCards.push(card);
      return {
        message: {
          role: "assistant",
          text:
            createLang2 === "de"
              ? `Vorschlag: „${a.title}“. Freigeben zum Anlegen in Google — ohne dich wird nichts geschrieben.`
              : `Proposed “${a.title}”. Approve to create in Google — nothing is written without you.`,
          sources,
          actionCards,
          contextRef: ctx.contextRef,
        },
        actionCards,
      };
    }
    case "set_reminder": {
      const a = args as SetReminderArgsT;
      const remLang = detectReplyLang(userText);
      const remTz = ctx.timeZone ?? DEFAULT_TZ;
      const whenLbl = reminderWhenLabel(a.when, remLang, remTz);
      const summary = `${whenLbl} — ${a.text}`;
      actionCards.push({
        type: "create_reminder",
        title: remLang === "de" ? "Erinnerung anlegen" : "Create reminder",
        summary,
        payload: { when: a.when, text: a.text },
        status: "proposed",
      });
      return {
        message: {
          role: "assistant",
          text:
            remLang === "de"
              ? `Erinnerung: ${summary}. Freigeben zum Speichern — ohne dich wird nichts geplant.`
              : `Reminder: ${summary}. Approve to save it — nothing is scheduled without you.`,
          sources,
          actionCards,
          contextRef: ctx.contextRef,
        },
        actionCards,
      };
    }
    case "list_reminders": {
      void (args as ListRemindersArgsT);
      const remLang = detectReplyLang(userText);
      const remTz = ctx.timeZone ?? DEFAULT_TZ;
      const list = ctx.focus?.reminders ?? [];
      if (!list.length) {
        return {
          message: {
            role: "assistant",
            text:
              remLang === "de"
                ? "Du hast gerade keine gespeicherten Erinnerungen."
                : "You don't have any saved reminders right now.",
            sources: [],
            contextRef: ctx.contextRef,
          },
          actionCards: [],
          toolUsed: "list_reminders",
        };
      }
      const lines = list.map((r, i) => {
        const whenLbl = reminderWhenLabel(r.when, remLang, remTz);
        return `${i + 1}. ${whenLbl} — ${r.text}`;
      });
      return {
        message: {
          role: "assistant",
          text:
            (remLang === "de" ? "Deine Erinnerungen:\n" : "Your reminders:\n") +
            lines.join("\n"),
          sources: [],
          contextRef: ctx.contextRef,
        },
        actionCards: [],
        toolUsed: "list_reminders",
        reminders: list,
      };
    }
    case "cancel_reminder": {
      const a = args as CancelReminderArgsT;
      const remLang = detectReplyLang(userText);
      const remTz = ctx.timeZone ?? DEFAULT_TZ;
      const list = ctx.focus?.reminders ?? [];
      const q = (a.query ?? a.reminderId ?? userText).toLowerCase();
      const scored = list
        .map((r) => {
          const hay = `${r.text} ${r.when} ${r.id}`.toLowerCase();
          let score = 0;
          for (const tok of q.split(/[^a-z0-9äöüß]+/).filter((t) => t.length >= 3)) {
            if (hay.includes(tok)) score += tok.length >= 5 ? 4 : 2;
          }
          return { r, score };
        })
        .filter((x) => x.score > 0)
        .sort((x, y) => y.score - x.score);
      const hit =
        (a.reminderId && list.find((r) => r.id === a.reminderId)) ||
        scored[0]?.r;
      if (!hit) {
        if (list.length >= 2) {
          return {
            message: {
              role: "assistant",
              text:
                remLang === "de"
                  ? "Welche Erinnerung soll ich streichen?"
                  : "Which reminder should I cancel?",
              sources: [],
              contextRef: ctx.contextRef,
              clarifyOptions: list.slice(0, 3).map((r) => ({
                label: `${reminderWhenLabel(r.when, remLang, remTz)} — ${r.text}`,
                value: `cancel reminder ${r.id}`,
              })),
            },
            actionCards: [],
            toolUsed: "cancel_reminder",
            reminders: list,
          };
        }
        return {
          message: {
            role: "assistant",
            text:
              remLang === "de"
                ? list.length
                  ? "Diese Erinnerung finde ich nicht."
                  : "Du hast keine Erinnerungen zum Streichen."
                : list.length
                  ? "I couldn't match that reminder."
                  : "You don't have any reminders to cancel.",
            sources: [],
            contextRef: ctx.contextRef,
          },
          actionCards: [],
          toolUsed: "cancel_reminder",
          reminders: list,
        };
      }
      const whenLbl = reminderWhenLabel(hit.when, remLang, remTz);
      const card: ActionCard = {
        type: "cancel_reminder",
        title: remLang === "de" ? "Erinnerung streichen" : "Cancel reminder",
        summary: `${whenLbl} — ${hit.text}`,
        payload: { reminderId: hit.id, text: hit.text, when: hit.when },
        status: "proposed",
      };
      return {
        message: {
          role: "assistant",
          text:
            remLang === "de"
              ? `Vorschlag: Erinnerung „${hit.text}“ (${whenLbl}) streichen — freigeben zum Löschen.`
              : `Proposed cancelling “${hit.text}” (${whenLbl}) — approve to remove it.`,
          sources: [],
          actionCards: [card],
          contextRef: ctx.contextRef,
        },
        actionCards: [card],
        toolUsed: "cancel_reminder",
        reminders: list,
      };
    }
    case "search_email": {
      const a = args as SearchEmailArgsT;
      // Context-seeded draft reply when Ask opened on a message — only with reply words
      if (
        ctx.contextRef &&
        (ctx.contextRef === a.query ||
          /\b(reply|respond|antwort|antworte|accept)\b/i.test(userText))
      ) {
        return runDraftReplyHandler(
          {
            messageId: ctx.contextRef,
            query: a.query,
            intent: userText,
          },
          ctx,
          userText,
        );
      }
      // Inbox summary: counts + top 3 (never a send card)
      if (/inbox_summary/i.test(a.query ?? "")) {
        const inbox = triagedInbox(ctx);
        const needYou = inbox.filter((i) => i.bucket === "needs_you");
        const needMgr = inbox.filter((i) => i.bucket === "needs_manager");
        const top = [...needYou, ...needMgr].slice(0, 3);
        const lang = detectReplyLang(userText);
        const lines =
          lang === "de"
            ? [
                `Posteingang: ${needYou.length} brauchen dich, ${needMgr.length} brauchen den Manager.`,
                ...top.map(
                  (h, i) =>
                    `${i + 1}. ${emailFromDisplay(h.from)} — ${h.subject}`,
                ),
              ]
            : [
                `Inbox: ${needYou.length} need you, ${needMgr.length} need manager.`,
                ...top.map(
                  (h, i) =>
                    `${i + 1}. ${emailFromDisplay(h.from)} — ${h.subject}`,
                ),
              ];
        return {
          message: {
            role: "assistant",
            text: lines.join("\n"),
            sources: top.map((h) => h.messageId),
            contextRef: ctx.contextRef,
          },
          actionCards: [],
          toolUsed: "search_email",
          lastResult: {
            kind: "email_list",
            emails: top.map((h, i) => ({
              ordinal: i + 1,
              id: h.messageId,
              from: h.from,
              subject: h.subject,
              bucket: h.bucket,
              summary: h.summary,
            })),
            events: [],
          },
        };
      }
      const hits = searchEmails(ctx, a.query, 4);
      sources.push(...hits.map((h) => h.messageId));
      const waiting =
        /\b(needs[_ ]?you|waiting|owing|unanswered|haven.?t answered|needs? (me|you)|welche mails|warten auf mich)\b/i.test(
          a.query + " " + userText,
        );
      const lastResult: LastResult | undefined = hits.length
        ? {
            kind: "email_list",
            emails: hits.map((h, i) => ({
              ordinal: i + 1,
              id: h.messageId,
              from: h.from,
              subject: h.subject,
              bucket: h.bucket,
              summary: h.summary,
            })),
            events: [],
          }
        : undefined;
      const lang = detectReplyLang(userText);
      const listText = hits.length
        ? formatSections(
            [
              {
                title: sectionLabel("emails", lang),
                items: hits.map(
                  (h) =>
                    `${h.subject} — ${h.summary || emailFromDisplay(h.from)}${
                      waiting && h.bucket ? ` [${h.bucket}]` : ""
                    }`,
                ),
                numbered: true,
              },
            ],
            {
              lang,
              lead: waiting
                ? lang === "de"
                  ? "Mails, die auf dich warten:"
                  : "Emails waiting on you:"
                : lang === "de"
                  ? "Treffer:"
                  : "Matches:",
            },
          )
        : waiting
          ? lang === "de"
            ? "Gerade nichts in needs_you."
            : "Nothing in needs_you right now."
          : lang === "de"
            ? "Keine passenden Mails in der Demo-Inbox."
            : "No matching emails in the demo inbox.";
      return {
        message: {
          role: "assistant",
          text: listText,
          sources,
          contextRef: ctx.contextRef,
        },
        actionCards,
        lastResult,
      };
    }
    case "compose_email": {
      const a = args as ComposeEmailArgsT;
      // Never pass router body/subject — compose builds only from current text + slots.
      return runComposeEmail(userText, ctx, {
        to: a.to,
        intent: a.intent,
      });
    }
    case "draft_reply": {
      const a = args as DraftReplyArgsT;
      // "reply to the first" after a list → use lastResult ordinal
      if (!a.messageId && wantsReplyToOrdinal(userText)) {
        const ord = parseListOrdinal(userText) ?? 1;
        const picked = pickLastResultEmail(ctx.focus?.lastResult, ord);
        if (picked) {
          return runDraftReplyHandler(
            { ...a, messageId: picked.id, intent: a.intent ?? userText },
            ctx,
            userText,
          );
        }
      }
      const hintsEarly = extractDraftHints(userText);
      const hasMsg =
        Boolean(a.messageId) ||
        Boolean(ctx.contextRef) ||
        Boolean(ctx.activeEmail?.messageId) ||
        Boolean(a.query) ||
        Boolean(a.topic) ||
        Boolean(hintsEarly.query) ||
        Boolean(hintsEarly.topic) ||
        (Boolean(a.fromHint) && !/^(him|her|them|ihm|ihr)$/i.test(a.fromHint!)) ||
        (Boolean(hintsEarly.fromHint) &&
          !/^(him|her|them|ihm|ihr)$/i.test(hintsEarly.fromHint!));
      if (!hasMsg) {
        const built = makeAskClarification({
          question: /antwort/i.test(userText) ? "Welche Mail meinst du?" : "Which email do you mean?",
          slot: "message",
          ctx,
          forTool: "draft_reply",
          partialArgs: { intent: a.intent ?? userText },
          utterance: userText,
        });
        return {
          message: {
            role: "assistant",
            text: built.question,
            sources: built.options.map((o) => o.value),
            contextRef: ctx.contextRef,
            clarifyOptions: built.options,
          },
          actionCards: [],
          toolUsed: "ask_clarification",
          routeSource: "clarify",
          pendingClarification: built.pending,
        };
      }
      return runDraftReplyHandler(
        {
          ...a,
          query: a.query ?? hintsEarly.query ?? hintsEarly.topic,
          topic: a.topic ?? hintsEarly.topic,
          fromHint: a.fromHint ?? hintsEarly.fromHint,
        },
        ctx,
        userText,
      );
    }
    case "read_email": {
      return runReadEmailHandler(args as ReadEmailArgsT, ctx, userText);
    }
    case "find_contact": {
      const a = args as FindContactArgsT;
      const people = ctx.people?.length ? ctx.people : DEMO_PEOPLE;
      const hits = findPeople(people, a.query, 5);
      if (!hits.length) {
        return {
          message: {
            role: "assistant",
            text: `I couldn't find a contact matching “${a.query}”.`,
            sources: [],
            contextRef: ctx.contextRef,
          },
          actionCards: [],
        };
      }
      const lines = hits.map((p) => {
        const name = p.names[0] ?? p.emails[0] ?? "?";
        const recent = ctx.messages
          .filter((m) => {
            const blob = `${m.from} ${m.to.join(" ")}`.toLowerCase();
            return p.emails.some((e) => blob.includes(e.toLowerCase()));
          })
          .slice(0, 2)
          .map((m) => m.subject);
        return [
          `- ${name}${p.role ? ` · ${p.role}` : ""}${p.org ? ` @ ${p.org}` : ""}`,
          p.emails[0] ? `  email: ${p.emails[0]}` : null,
          recent.length ? `  recent: ${recent.join("; ")}` : null,
          p.facts[0] ? `  note: ${p.facts[0].text}` : null,
        ]
          .filter(Boolean)
          .join("\n");
      });
      return {
        message: {
          role: "assistant",
          text: [`Contacts for “${a.query}”:`, ...lines].join("\n"),
          sources: [],
          contextRef: ctx.contextRef,
        },
        actionCards: [],
      };
    }
    case "ask_clarification": {
      const a = args as AskClarificationArgsT;
      // Already asked once → don't ask again; act on best guess.
      if ((ctx.focus?.clarifyCount ?? 0) >= 1) {
        return runToolHandler("recap", { from: "yesterday" }, ctx, userText);
      }
      let options = (a.options ?? []).filter((o) => o?.label && o?.value).slice(0, 3);
      if (options.length < 2) {
        const built = makeAskClarification({
          question: a.question || "What would you like to do?",
          slot: a.missing_slot || "intent",
          ctx,
          forTool: a.for_tool,
          bestGuess: a.best_guess,
          utterance: userText,
        });
        options = built.options;
      }
      // Bare question with no real options → fall back to most likely read-only tool (recap).
      if (options.length < 2) {
        return runToolHandler("recap", { from: "yesterday" }, ctx, userText);
      }
      const bestGuess = a.best_guess ?? options[0]!.value;
      const ordered =
        bestGuess && options.some((o) => o.value === bestGuess)
          ? [options.find((o) => o.value === bestGuess)!, ...options.filter((o) => o.value !== bestGuess)].slice(
              0,
              3,
            )
          : options;
      const question = (a.question || "").trim() || "Which one did you mean?";
      const pending = {
        question,
        forTool: a.for_tool,
        missingSlot: a.missing_slot,
        options: ordered,
        bestGuess,
        askedAt: now.toISOString(),
        utterance: userText,
        partialArgs: {},
      };
      return {
        message: {
          role: "assistant",
          text: question,
          sources: [],
          contextRef: ctx.contextRef,
          clarifyOptions: ordered,
        },
        actionCards: [],
        toolUsed: "ask_clarification",
        routeSource: "clarify",
        pendingClarification: pending,
      };
    }
    case "edit_event": {
      const a = args as EditEventArgsT;
      const matched = resolveCalendarEventId(ctx, {
        eventId: a.eventId,
        titleHint: a.titleHint,
        userText,
      });
      let created: NonNullable<AssistantContext["focus"]>["lastCreatedEvent"] | undefined;
      if (matched) {
        const dur = Math.max(
          15,
          Math.round(
            (new Date(matched.end).getTime() - new Date(matched.start).getTime()) / 60_000,
          ),
        );
        created = {
          id: matched.sourceEventId,
          title: matched.title,
          start: matched.start,
          end: matched.end,
          durationMinutes: dur,
          attendees: (matched.attendees ?? []).map((email) => ({ email, name: email })),
          date: localDateInTz(new Date(matched.start), ctx.timeZone ?? DEFAULT_TZ),
          createdAt: (ctx.now ?? new Date()).toISOString(),
          approved: true,
        };
      }
      if (!created) {
        const matches = bestEventMatches(ctx, a.titleHint, userText, 3);
        if (matches.length >= 2) {
          const options = matches.map((e) => ({
            label: `${e.title} · ${formatDayLabel(e.start, detectReplyLang(userText), ctx.timeZone ?? DEFAULT_TZ)}`,
            value: e.sourceEventId,
          }));
          return {
            message: {
              role: "assistant",
              text: /dauer|stunde|verschieb|änder|nenn/i.test(userText)
                ? "Welchen Termin meinst du?"
                : "Which meeting should I change?",
              sources: matches.map((e) => e.sourceEventId),
              contextRef: ctx.contextRef,
              clarifyOptions: options,
            },
            actionCards: [],
            toolUsed: "ask_clarification",
            routeSource: "clarify",
            pendingClarification: {
              question: "Which meeting should I change?",
              forTool: "edit_event",
              missingSlot: "event",
              options,
              partialArgs: { change: a.change, newTitle: a.newTitle },
              askedAt: (ctx.now ?? new Date()).toISOString(),
              utterance: userText,
            },
          };
        }
        return {
          message: {
            role: "assistant",
            text: /dauer|stunde|verschieb|änder/i.test(userText)
              ? "Welches Meeting meinst du?"
              : "Which meeting should I change?",
            sources: [],
            contextRef: ctx.contextRef,
          },
          actionCards: [],
          toolUsed: "edit_event",
        };
      }
      // Direct rename card when we resolved a calendar event (not only post-create flow)
      if (a.change === "rename" && a.newTitle && created.id) {
        const editLang = detectReplyLang(userText);
        const card: ActionCard = {
          type: "update_event",
          title:
            editLang === "de"
              ? `„${created.title}“ umbenennen`
              : `Rename “${created.title}”`,
          summary: a.newTitle,
          payload: {
            eventId: created.id,
            title: a.newTitle,
            start: created.start,
            end: created.end,
          },
          status: "proposed",
          sources: [created.id],
          viaAgent: "scheduler",
        };
        return {
          message: {
            role: "assistant",
            text:
              editLang === "de"
                ? `Umbenennen in „${a.newTitle}“ — freigeben zum Speichern.`
                : `Rename to “${a.newTitle}” — approve to save.`,
            sources: [created.id],
            contextRef: ctx.contextRef,
            actionCards: [card],
          },
          actionCards: [card],
          toolUsed: "edit_event",
          focusedEventId: created.id,
        };
      }
      const parsed =
        a.change === "duration" && a.durationMinutes
          ? ({ change: "duration" as const, durationMinutes: a.durationMinutes })
          : a.change === "move" && a.newStart
            ? {
                change: "move" as const,
                newStartHhmm: a.newStart.includes("T")
                  ? a.newStart.split("T")[1]!.slice(0, 5)
                  : a.newStart.slice(0, 5),
              }
            : a.change === "add_attendee" && a.attendee
              ? { change: "add_attendee" as const, attendee: a.attendee }
              : a.change === "rename" && a.newTitle
                ? { change: "rename" as const, newTitle: a.newTitle }
                : parseEditEventIntent(userText);
      return runEditEvent(userText, ctx, created, parsed);
    }
    case "move_meeting": {
      const a = args as MoveMeetingArgsT;
      const moveLang = detectReplyLang(userText);
      const moveTz = ctx.timeZone ?? DEFAULT_TZ;
      const moveNow = ctx.now ?? now;
      const event = resolveCalendarEventId(ctx, {
        eventId: a.eventId,
        titleHint: a.titleHint,
        userText,
      });
      if (a.titleHint === "cancel" || isCancelEventPhrase(userText)) {
        const target = event;
        if (target) {
          const whenBit = formatEventWhenShort(target.start, moveLang, moveTz);
          const card: ActionCard = {
            type: "update_event",
            title:
              moveLang === "de"
                ? `„${target.title}“ absagen (${whenBit})`
                : `Cancel “${target.title}” (${whenBit})`,
            summary:
              moveLang === "de"
                ? "Absage vorschlagen (Freigeben zum Anwenden)."
                : "Propose cancelling this event (approve to apply).",
            payload: { eventId: target.sourceEventId, cancel: true, title: target.title },
            status: "proposed",
            sources: [target.sourceEventId],
            viaAgent: "scheduler",
          };
          return {
            message: {
              role: "assistant",
              text:
                moveLang === "de"
                  ? `Ich habe das Absagen von „${target.title}“ (${whenBit}) vorbereitet — freigeben zum Bestätigen.`
                  : `I've prepared cancelling “${target.title}” (${whenBit}) — approve to confirm.`,
              sources: [target.sourceEventId],
              contextRef: ctx.contextRef,
            },
            actionCards: [card],
            toolUsed: "move_meeting",
            focusedEventId: target.sourceEventId,
          };
        }
      }
      if (!event) {
        const matches = bestEventMatches(ctx, a.titleHint, userText, 3);
        const options =
          matches.length >= 2
            ? matches.map((e) => ({
                label: `${e.title} · ${formatDayLabel(e.start, moveLang, moveTz)} ${e.isAllDay ? "" : formatClock24(e.start, moveTz)}`.trim(),
                value: e.sourceEventId,
              }))
            : undefined;
        const built = makeAskClarification({
          question: /verschieb|termin/i.test(userText)
            ? "Welchen Termin meinst du?"
            : "Which meeting do you mean?",
          slot: "event",
          ctx,
          forTool: "move_meeting",
          partialArgs: { newTime: a.newTime, titleHint: a.titleHint },
          utterance: userText,
          options,
        });
        return {
          message: {
            role: "assistant",
            text: built.question,
            sources: matches.map((e) => e.sourceEventId),
            contextRef: ctx.contextRef,
            clarifyOptions: built.options,
          },
          actionCards: [],
          toolUsed: "ask_clarification",
          routeSource: "clarify",
          pendingClarification: built.pending,
        };
      }

      // newTime may be a weekday / today / tomorrow (+ optional clock)
      let newStartIso = a.newTime;
      // Daypart alone is never a valid ISO start — offer free slots as chips.
      if (
        isDaypartToken(String(newStartIso ?? "")) ||
        (/\b(to|auf|nach)\s+(the\s+)?(morning|afternoon|evening|vormittag|nachmittag|abend)\b/i.test(
          userText,
        ) &&
          !parseExplicitMoveHhmm(userText))
      ) {
        const daypart = String(newStartIso ?? "").toLowerCase().replace(/^the\s+/, "") ||
          userText.match(
            /\b(morning|afternoon|evening|vormittag|nachmittag|abend)\b/i,
          )?.[1]?.toLowerCase() ||
          "afternoon";
        const earliest =
          /morning|vormittag|früh/i.test(daypart) ? "08:00" : /evening|abend/i.test(daypart) ? "17:00" : "12:00";
        const latest =
          /morning|vormittag|früh/i.test(daypart) ? "12:00" : /evening|abend/i.test(daypart) ? "20:00" : "17:00";
        const targetIso =
          localDateInTz(new Date(event.start), moveTz) || localDateInTz(moveNow, moveTz);
        const dur = Math.max(
          15,
          Math.round(
            (new Date(event.end).getTime() - new Date(event.start).getTime()) / 60_000,
          ),
        );
        const fromSlots = findFreeSlots({
          events: ctx.events.filter((e) => e.sourceEventId !== event.sourceEventId),
          now: moveNow,
          durationMinutes: dur,
          targetDateIso: targetIso,
          count: 3,
          earliest,
          latest,
        });
        const dayLabel = formatDayLabel(targetIso, moveLang, moveTz);
        const options = (fromSlots.length
          ? fromSlots
          : [
              { start: `${targetIso}T14:00:00` },
              { start: `${targetIso}T15:00:00` },
              { start: `${targetIso}T16:00:00` },
            ]
        ).map((s) => {
          const slotHhmm =
            typeof s.start === "string" && /T\d{2}:\d{2}/.test(s.start)
              ? s.start.match(/T(\d{2}:\d{2})/)![1]!
              : formatTimeInTz(s.start, moveTz);
          return {
            label: `${dayLabel} · ${slotHhmm}`,
            value: `${targetIso}T${slotHhmm}`,
          };
        });
        const built = makeAskClarification({
          question:
            moveLang === "de"
              ? `Welche Zeit am ${dayLabel} (${daypart}) passt für „${event.title}“?`
              : `Which ${daypart} time on ${dayLabel} should “${event.title}” move to?`,
          slot: "new_time",
          ctx,
          forTool: "move_meeting",
          partialArgs: { eventId: event.sourceEventId, titleHint: event.title },
          utterance: userText,
          lastDate: targetIso,
          options,
        });
        return {
          message: {
            role: "assistant",
            text: built.question,
            sources: [event.sourceEventId],
            contextRef: ctx.contextRef,
            clarifyOptions: built.options,
          },
          actionCards: [],
          toolUsed: "ask_clarification",
          routeSource: "clarify",
          pendingClarification: built.pending,
          focusedEventId: event.sourceEventId,
        };
      }
      const dayToken = (a.newTime ?? "").toLowerCase();
      const isDayToken =
        /^(today|tomorrow|heute|morgen|monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)$/i.test(
          dayToken,
        );
      const explicitHhmm = parseExplicitMoveHhmm(userText);
      if (
        isDayToken ||
        (!a.newTime && /\b(to|auf|nach)\s+\w+/i.test(userText)) ||
        (explicitHhmm && /\b(to|auf|nach)\b/i.test(userText))
      ) {
        const token =
          isDayToken
            ? dayToken
            : userText.match(
                /\b(?:to|auf|nach)\s+(today|tomorrow|heute|morgen|monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i,
              )?.[1];
        const targetIso = token ? resolveDateToken(token, moveNow, moveTz) : null;
        if (targetIso) {
          const dur = Math.max(
            15,
            Math.round(
              (new Date(event.end).getTime() - new Date(event.start).getTime()) / 60_000,
            ),
          );
          const originalHhmm = formatTimeInTz(event.start, moveTz);
          const preferHhmm = explicitHhmm ?? originalHhmm;
          const [yy, mm, dd] = targetIso.split("-").map(Number);
          const [hh, mi] = preferHhmm.split(":").map(Number);
          const startUtc = zonedLocalToUtc(yy!, mm!, dd!, hh!, mi!, moveTz);
          const endUtc = new Date(startUtc.getTime() + dur * 60_000);
          const proposedStart = `${targetIso}T${preferHhmm}`;
          const busy = eventOverlapsProposed(
            ctx.events,
            event.sourceEventId,
            startUtc.toISOString(),
            endUtc.toISOString(),
          );
          // Explicit clock always wins; otherwise keep original TOD only if free.
          if (!busy || explicitHhmm) {
            newStartIso = proposedStart;
          }
          if (busy && !explicitHhmm) {
            const fromSlots = findFreeSlots({
              events: ctx.events.filter((e) => e.sourceEventId !== event.sourceEventId),
              now: moveNow,
              durationMinutes: dur,
              targetDateIso: targetIso,
              count: 3,
              earliest: "08:00",
              latest: "20:00",
            });
            const dayLabel = formatDayLabel(targetIso, moveLang, moveTz);
            const options = fromSlots.map((s) => {
              const slotHhmm = formatTimeInTz(s.start, moveTz);
              return {
                label: `${dayLabel} · ${slotHhmm}`,
                value: `${targetIso}T${slotHhmm}`,
              };
            });
            const fallbackOpts = [
              { label: `${dayLabel} · 10:00`, value: `${targetIso}T10:00` },
              { label: `${dayLabel} · 14:00`, value: `${targetIso}T14:00` },
              { label: `${dayLabel} · 16:00`, value: `${targetIso}T16:00` },
            ];
            const built = makeAskClarification({
              question:
                moveLang === "de"
                  ? `„${event.title}“ ist um ${preferHhmm} am ${dayLabel} belegt — welche Zeit passt?`
                  : `“${event.title}” at ${preferHhmm} on ${dayLabel} isn’t free — which time works?`,
              slot: "new_time",
              ctx,
              forTool: "move_meeting",
              partialArgs: { eventId: event.sourceEventId, titleHint: event.title },
              utterance: userText,
              lastDate: targetIso,
              options: options.length >= 2 ? options : fallbackOpts,
            });
            return {
              message: {
                role: "assistant",
                text: built.question,
                sources: [event.sourceEventId],
                contextRef: ctx.contextRef,
                clarifyOptions: built.options,
              },
              actionCards: [],
              toolUsed: "ask_clarification",
              routeSource: "clarify",
              pendingClarification: built.pending,
              focusedEventId: event.sourceEventId,
            };
          }
          if (!newStartIso || isDayToken || !/^\d{4}-\d{2}-\d{2}T/.test(String(newStartIso))) {
            newStartIso = proposedStart;
          }
        }
      }

      // Clock-only target (“push X to 11”, “move it to 16:30”) → keep event's date
      const clockOnly =
        explicitHhmm ||
        (/^\d{1,2}:\d{2}$/.test(String(newStartIso ?? "").trim())
          ? String(newStartIso).trim().padStart(5, "0")
          : undefined);
      if (
        clockOnly &&
        (!newStartIso ||
          isPronounEventRef(userText) ||
          /^\d{1,2}:\d{2}$/.test(String(newStartIso).trim())) &&
        !/^\d{4}-\d{2}-\d{2}T/.test(String(newStartIso ?? ""))
      ) {
        const dayIso = localDateInTz(new Date(event.start), moveTz);
        const hhmm = /^\d{1,2}:\d{2}$/.test(clockOnly)
          ? clockOnly.padStart(5, "0")
          : clockOnly;
        newStartIso = `${dayIso}T${hhmm.length === 4 ? `0${hhmm}` : hhmm}`;
      }

      if (
        !newStartIso ||
        isDaypartToken(String(newStartIso)) ||
        /^(today|tomorrow|heute|morgen|[a-z]+day|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)$/i.test(
          String(newStartIso),
        ) ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(newStartIso))
      ) {
        const built = makeAskClarification({
          question: /montag|monday/i.test(userText)
            ? moveLang === "de"
              ? "Wann am Montag soll ich ihn verschieben?"
              : "When on Monday should I move it?"
            : moveLang === "de"
              ? "Auf welche Uhrzeit soll ich verschieben?"
              : "What time should I move it to?",
          slot: "new_time",
          ctx,
          forTool: "move_meeting",
          partialArgs: { eventId: event.sourceEventId },
          utterance: userText,
          lastDate: undefined,
        });
        return {
          message: {
            role: "assistant",
            text: built.question,
            sources: [event.sourceEventId],
            contextRef: ctx.contextRef,
            clarifyOptions: built.options,
          },
          actionCards: [],
          toolUsed: "ask_clarification",
          routeSource: "clarify",
          pendingClarification: built.pending,
          focusedEventId: event.sourceEventId,
        };
      }

      const whenLabel = formatEventWhenShort(String(newStartIso), moveLang, moveTz);
      const endHhmm = (() => {
        const dur = Math.max(
          15,
          Math.round(
            (new Date(event.end).getTime() - new Date(event.start).getTime()) / 60_000,
          ),
        );
        const m = String(newStartIso).match(/T(\d{2}):(\d{2})/);
        if (!m) return "";
        const total = Number(m[1]) * 60 + Number(m[2]) + dur;
        return `${String(Math.floor(total / 60) % 24).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
      })();
      const rangeLabel = endHhmm ? `${whenLabel}–${endHhmm}` : whenLabel;
      const card: ActionCard = {
        type: "update_event",
        title:
          moveLang === "de" ? `„${event.title}“ verschieben` : `Move “${event.title}”`,
        summary:
          moveLang === "de"
            ? `Neuer Start ${whenLabel} vorschlagen (Freigeben zum Anwenden).`
            : `Propose new start ${whenLabel} (approve to apply).`,
        payload: {
          eventId: event.sourceEventId,
          newStart: newStartIso,
          title: event.title,
        },
        status: "proposed",
        sources: [event.sourceEventId],
        viaAgent: "scheduler",
      };
      return {
        message: {
          role: "assistant",
          text:
            moveLang === "de"
              ? `Ich habe das Verschieben von „${event.title}“ auf ${rangeLabel} vorbereitet — freigeben zum Speichern.`
              : `I've prepared moving “${event.title}” to ${rangeLabel} — approve to save.`,
          sources: [event.sourceEventId],
          contextRef: ctx.contextRef,
        },
        actionCards: [card],
        toolUsed: "move_meeting",
        focusedEventId: event.sourceEventId,
      };
    }
    case "daily_briefing": {
      const a = args as DailyBriefingArgsT;
      const inbox = triagedInbox(ctx);
      const tz = ctx.timeZone ?? DEFAULT_TZ;
      // Weekend: Sat + Sun combined
      if (/^weekend$|wochenende/i.test(String(a.date ?? "")) || /\b(this\s+)?weekend\b|\bam\s+wochenende\b/i.test(userText)) {
        const lang = detectReplyLang(userText);
        const todayIso = localDateInTz(now, tz);
        // Find upcoming Sat (6) and Sun (0) from today
        const parts = todayIso.split("-").map(Number);
        const jsDow = new Date(Date.UTC(parts[0]!, parts[1]! - 1, parts[2]!, 12)).getUTCDay();
        const toSat = (6 - jsDow + 7) % 7; // 0 if today is Saturday
        const satIso = addDaysToIsoDate(todayIso, toSat);
        const sunIso = addDaysToIsoDate(satIso, 1);
        const blocks: string[] = [];
        for (const dayIso of [satIso, sunIso]) {
          const [y, m, d] = dayIso.split("-").map(Number);
          const day = zonedLocalToUtc(y!, m!, d!, 12, 0, tz);
          const briefing = buildDailyBriefing({
            date: day,
            events: ctx.events,
            conflicts: ctx.conflicts,
            inbox,
            profile,
            now,
            timeZone: tz,
            lang,
            includeAllInbox: false,
          });
          const dayLbl = formatDayLabel(dayIso, lang, tz);
          blocks.push(formatBriefing(briefing, dayLbl, lang));
        }
        return {
          message: {
            role: "assistant",
            text:
              (lang === "de" ? "Wochenende:\n\n" : "This weekend:\n\n") +
              blocks.join("\n\n"),
            sources: [],
            contextRef: ctx.contextRef,
          },
          actionCards: [],
          toolUsed: "daily_briefing",
          briefingDate: satIso,
        };
      }
      // Week overview: counts, or free windows when asked for Zeit/free
      if (/^week$|diese woche|this week/i.test(String(a.date ?? "")) || /\b(my week|diese woche)\b/i.test(userText)) {
        const lang = detectReplyLang(userText);
        const todayIso = localDateInTz(now, tz);
        const freeWindows =
          a.mode === "free_windows" ||
          /\b(zeit|free|frei|availability|windows?)\b/i.test(userText) ||
          /\bwann hab(?:e)? ich diese woche\b/i.test(userText);
        const lines: string[] = [];
        for (let i = 0; i < 7; i++) {
          const dayIso = addDaysToIsoDate(todayIso, i);
          const label = formatDayLabel(`${dayIso}T12:00:00.000Z`, lang, tz);
          if (freeWindows) {
            const slots = findFreeSlots({
              events: ctx.events,
              now,
              durationMinutes: 30,
              targetDateIso: dayIso,
              count: 3,
              earliest: i === 0 ? formatTimeInTz(now.toISOString(), tz) : "08:00",
            });
            const times = slots.map((s) => formatTimeInTz(s.start, tz));
            lines.push(
              times.length
                ? `- ${label}: ${times.join(", ")}`
                : lang === "de"
                  ? `- ${label}: kein freies Fenster`
                  : `- ${label}: no free window`,
            );
          } else {
            const dayEvents = ctx.events.filter(
              (e) =>
                e.status !== "cancelled" &&
                localDateInTz(new Date(e.start), tz) === dayIso,
            );
            const dayConflicts = ctx.conflicts.filter(
              (c) => localDateInTz(new Date(c.overlapStart), tz) === dayIso,
            );
            const bits =
              lang === "de"
                ? `${dayEvents.length} Termin${dayEvents.length === 1 ? "" : "e"}${
                    dayConflicts.length
                      ? `, ${dayConflicts.length} Konflikt${dayConflicts.length === 1 ? "" : "e"}`
                      : ""
                  }`
                : `${dayEvents.length} event${dayEvents.length === 1 ? "" : "s"}${
                    dayConflicts.length
                      ? `, ${dayConflicts.length} conflict${dayConflicts.length === 1 ? "" : "s"}`
                      : ""
                  }`;
            lines.push(`- ${label}: ${bits}`);
          }
        }
        return {
          message: {
            role: "assistant",
            text:
              (lang === "de"
                ? freeWindows
                  ? "Freie Fenster diese Woche:\n"
                  : "Diese Woche:\n"
                : freeWindows
                  ? "Free windows this week:\n"
                  : "This week:\n") + lines.join("\n"),
            sources: [],
            contextRef: ctx.contextRef,
          },
          actionCards: [],
          toolUsed: "daily_briefing",
          briefingDate: todayIso,
        };
      }
      const dateIso = resolveDateToken(a.date, now, tz);
      if (!dateIso) return askWhichDay(ctx);
      const [y, m, d] = dateIso.split("-").map(Number);
      const day = zonedLocalToUtc(y!, m!, d!, 12, 0, tz);
      const todayIso = localDateInTz(now, tz);
      const tomorrowIso = addDaysToIsoDate(todayIso, 1);
      const lang = detectReplyLang(userText);
      const isTomorrow =
        a.date?.toLowerCase() === "tomorrow" ||
        a.date?.toLowerCase() === "morgen" ||
        dateIso === tomorrowIso;
      const isToday =
        a.date?.toLowerCase() === "today" ||
        a.date?.toLowerCase() === "heute" ||
        !a.date ||
        dateIso === todayIso;
      const briefing = buildDailyBriefing({
        date: day,
        events: ctx.events,
        conflicts: ctx.conflicts,
        inbox,
        profile,
        now,
        timeZone: tz,
        lang,
        includeAllInbox: isToday,
        aheadOnly: isToday && wantsAheadOnlyBriefing(userText),
      });
      sources.push(...briefing.sourceMessageIds);
      const rel = isTomorrow
        ? lang === "de"
          ? "Morgen"
          : "Tomorrow"
        : isToday
          ? lang === "de"
            ? "Heute"
            : "Today"
          : null;
      const dayLbl = formatDayLabel(dateIso, lang, tz);
      const heading = rel ? `${rel} · ${dayLbl}` : dayLbl;
      const dayEvents = ctx.events
        .filter((e) => {
          if (e.status === "cancelled") return false;
          const day = localDateInTz(new Date(e.start), tz);
          return day === dateIso;
        })
        .sort((a, b) => a.start.localeCompare(b.start));
      const lastResult: LastResult = {
        kind: "briefing",
        date: dateIso,
        emails: lastResultEmailsFromInbox(inbox, briefing.sourceMessageIds),
        events: dayEvents
          .slice(0, 8)
          .map((e, i) => lastResultEventFromNormalized(e, i + 1, tz)),
      };
      return {
        message: {
          role: "assistant",
          text: formatBriefing(briefing, heading, lang),
          sources,
          contextRef: ctx.contextRef,
        },
        actionCards,
        briefingDate: dateIso,
        lastResult,
      };
    }
    case "prioritize_emails": {
      return runPrioritizeEmails(args as PrioritizeEmailsArgsT, ctx, userText);
    }
    case "recap": {
      const a = args as RecapArgsT;
      const tz = ctx.timeZone ?? DEFAULT_TZ;
      const todayIso = localDateInTz(now, tz);
      const yesterdayIso = addDaysToIsoDate(todayIso, -1);
      const fromIso =
        resolveDateToken(a.from ?? "yesterday", now, tz) ?? yesterdayIso;
      const toIso = resolveDateToken(a.to ?? fromIso, now, tz) ?? fromIso;
      const rangeStart = fromIso <= toIso ? fromIso : toIso;
      const rangeEnd = fromIso <= toIso ? toIso : fromIso;
      const focusDeadlines = a.focus === "deadlines";
      const de = /\b(gestern|frist|fällig|verpasst|offen)\b/i.test(userText);

      const inRange = (isoInstant: string) => {
        const d = new Date(isoInstant);
        if (Number.isNaN(d.getTime())) return false;
        const day = localDateInTz(d, tz);
        return day >= rangeStart && day <= rangeEnd;
      };
      const deadlineMentionsDay = (raw: string) => {
        if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return inRange(raw);
        return raw.includes(rangeStart);
      };

      const meetings = ctx.events
        .filter((e) => inRange(e.start) && e.status !== "cancelled")
        .sort((a, b) => a.start.localeCompare(b.start));
      const missedOrDeclined = ctx.events
        .filter((e) => inRange(e.start) && e.status === "cancelled")
        .sort((a, b) => a.start.localeCompare(b.start));

      const inbox = triagedInbox(ctx);
      const needingReply = inbox.filter((i) => {
        const msg = ctx.messages.find((m) => m.sourceMessageId === i.messageId);
        if (!msg) return i.bucket === "needs_you" || i.bucket === "needs_manager";
        if (!inRange(msg.receivedAt)) return false;
        if (msg.labels.includes("SENT")) return false;
        return (
          i.bucket === "needs_you" ||
          i.bucket === "needs_manager" ||
          i.bucket === "quick_reply" ||
          msg.labels.some((l) => /unread/i.test(l))
        );
      });

      const openItems = inbox
        .filter((i) => i.bucket === "needs_you" || i.bucket === "needs_manager")
        .filter((i) => {
          const msg = ctx.messages.find((m) => m.sourceMessageId === i.messageId);
          return msg
            ? inRange(msg.receivedAt) ||
                i.deadlines.some((d) => deadlineMentionsDay(d))
            : true;
        })
        .slice(0, 5);

      const reminderish = ctx.messages.filter(
        (m) =>
          inRange(m.receivedAt) &&
          (/remind/i.test(m.subject) || m.labels.some((l) => /remind/i.test(l))),
      );

      // Deadlines from inbox + subject/snippet cues
      const deadlineLines: string[] = [];
      const seenDeadline = new Set<string>();
      for (const i of inbox) {
        const msg = ctx.messages.find((m) => m.sourceMessageId === i.messageId);
        const body = ctx.bodies?.[i.messageId] ?? msg?.snippet ?? "";
        const blob = `${i.subject} ${i.summary} ${body}`;
        const mentionedInRange = msg ? inRange(msg.receivedAt) : false;
        const rawDeadlines = [
          ...i.deadlines,
          ...(blob.match(
            /\b(?:deadline|due|by|until|bis|frist|fällig)[^.\n]{0,40}/gi,
          ) ?? []),
        ];
        const anchor = msg ? new Date(msg.receivedAt) : now;
        for (const raw of rawDeadlines) {
          const dueIso = resolveDeadlineTextToIso(raw, anchor, tz);
          if (
            !deadlineInRecapWindow(dueIso, rangeStart, rangeEnd, mentionedInRange) &&
            !(mentionedInRange && /deadline|frist|fällig|due/i.test(blob))
          ) {
            continue;
          }
          const key = `${i.messageId}:${dueIso ?? raw}`;
          if (seenDeadline.has(key)) continue;
          seenDeadline.add(key);
          const when = dueIso
            ? formatDayLabel(dueIso, de ? "de" : "en", tz)
            : raw.slice(0, 40);
          const fromName = emailFromDisplay(i.from);
          deadlineLines.push(`${when} — ${i.subject} (from ${fromName})`);
          sources.push(i.messageId);
          if (deadlineLines.length >= 8) break;
        }
        if (deadlineLines.length >= 8) break;
      }
      // Optional tasks store
      for (const task of ctx.tasks ?? []) {
        if (task.done) continue;
        const dueIso = task.due
          ? /^\d{4}-\d{2}-\d{2}/.test(task.due)
            ? task.due.slice(0, 10)
            : resolveDeadlineTextToIso(task.due, now, tz)
          : null;
        if (!deadlineInRecapWindow(dueIso, rangeStart, rangeEnd, Boolean(dueIso))) continue;
        const when = dueIso
          ? formatDayLabel(dueIso, de ? "de" : "en", tz)
          : de
            ? "offen"
            : "open";
        deadlineLines.push(`${when} — ${task.title}`);
      }

      const lang: FormatLang = de ? "de" : "en";
      const structured: Array<{ title: string; items: string[]; numbered?: boolean }> = [];
      const emptyDeadlineNote = de
        ? "Keine offenen Fristen von gestern."
        : rangeStart === yesterdayIso && rangeEnd === yesterdayIso
          ? "No open deadlines from yesterday."
          : "No open deadlines in that range.";

      if (focusDeadlines) {
        structured.push({
          title: sectionLabel("deadlines", lang),
          items: deadlineLines.length ? deadlineLines : [emptyDeadlineNote],
        });
      }

      if (meetings.length) {
        structured.push({
          title: sectionLabel("meetings", lang),
          items: meetings.map((e) => {
            const time = e.isAllDay
              ? lang === "de"
                ? "ganztägig"
                : "all-day"
              : formatTimeInTz(e.start, tz);
            return `${time} ${e.title}`;
          }),
        });
      }
      if (needingReply.length) {
        structured.push({
          title: sectionLabel("emails", lang),
          items: needingReply.map(
            (i) => `${emailFromDisplay(i.from)} — ${i.subject}`,
          ),
          numbered: true,
        });
        for (const i of needingReply) sources.push(i.messageId);
      }
      if (
        openItems.length &&
        openItems.some((o) => !needingReply.some((n) => n.messageId === o.messageId))
      ) {
        const items: string[] = [];
        for (const i of openItems) {
          if (needingReply.some((n) => n.messageId === i.messageId)) continue;
          items.push(i.summary || i.subject);
          sources.push(i.messageId);
        }
        if (items.length) {
          structured.push({ title: sectionLabel("openItems", lang), items });
        }
      }
      if (reminderish.length) {
        structured.push({
          title: sectionLabel("reminders", lang),
          items: reminderish.map((m) => m.subject),
        });
        for (const m of reminderish) sources.push(m.sourceMessageId);
      }
      if (missedOrDeclined.length) {
        structured.push({
          title: sectionLabel("missed", lang),
          items: missedOrDeclined.map((e) => e.title),
        });
      }
      if (!focusDeadlines && deadlineLines.length > 0) {
        structured.push({
          title: sectionLabel("deadlines", lang),
          items: deadlineLines,
        });
      }

      const singleDay = rangeStart === rangeEnd;
      const assumedYesterday =
        (!a.from || a.from === "yesterday" || a.from === "gestern") &&
        singleDay &&
        rangeStart === yesterdayIso;
      const assumePrefix =
        (ctx.focus?.clarifyCount ?? 0) >= 1
          ? de
            ? "Ich bin davon ausgegangen, dass du gestern meinst — hier ist, was ich gefunden habe."
            : "I assumed you meant yesterday — here's what I found."
          : "";
      const heading = singleDay
        ? assumedYesterday
          ? de
            ? `Hier ist gestern, ${formatDayLabel(rangeStart, lang, tz)}.`
            : `Here's yesterday, ${formatDayLabel(rangeStart, lang, tz)}.`
          : de
            ? `Hier ist ${formatDayLabel(rangeStart, lang, tz)}.`
            : `Here's ${formatDayLabel(rangeStart, lang, tz)}.`
        : de
          ? `Hier ist ${formatDayLabel(rangeStart, lang, tz)} → ${formatDayLabel(rangeEnd, lang, tz)}.`
          : `Here's ${formatDayLabel(rangeStart, lang, tz)} → ${formatDayLabel(rangeEnd, lang, tz)}.`;

      const lead = [assumePrefix, heading].filter(Boolean).join(" ");
      const body =
        structured.length === 0
          ? de
            ? "Nichts Wichtiges — du bist auf dem Laufenden."
            : "Nothing important – you're all caught up."
          : formatSections(structured, { lang, lead });

      const recapLastResult: LastResult = {
        kind: "recap",
        date: rangeEnd,
        emails: needingReply.slice(0, 8).map((i, idx) => ({
          ordinal: idx + 1,
          id: i.messageId,
          from: i.from,
          subject: i.subject,
          bucket: i.bucket,
          summary: i.summary,
        })),
        events: meetings
          .slice(0, 8)
          .map((e, i) => lastResultEventFromNormalized(e, i + 1, tz)),
      };

      return {
        message: {
          role: "assistant",
          text: structured.length === 0 ? `${lead}\n\n${body}` : body,
          sources: [...new Set(sources)],
          contextRef: ctx.contextRef,
        },
        actionCards: [],
        toolUsed: "recap",
        briefingDate: rangeEnd,
        lastResult: recapLastResult,
      };
    }
    case "track_reply": {
      const a = args as TrackReplyArgsT;
      return runTrackReply(userText, ctx, {
        messageId: a.messageId,
        query: a.query,
        threadId: a.threadId,
      });
    }
    case "list_conflicts": {
      const a = args as ListConflictsArgsT;
      const conflictLang = detectReplyLang(userText);
      const conflictTz = ctx.timeZone ?? DEFAULT_TZ;
      const dayIso = a.day ? resolveDateToken(a.day, now, conflictTz) : null;
      const inDaypart = (instant: string): boolean => {
        if (!a.partOfDay) return true;
        const h = localPartsInTz(new Date(instant), conflictTz).hour;
        if (a.partOfDay === "morning") return h >= 5 && h < 12;
        if (a.partOfDay === "afternoon") return h >= 12 && h < 18;
        if (a.partOfDay === "evening") return h >= 18 && h < 23;
        return true;
      };
      const conflictIds = new Set<string>();
      for (const c of ctx.conflicts) {
        if (dayIso) {
          if (localDateInTz(new Date(c.overlapStart), conflictTz) !== dayIso) continue;
        }
        if (!inDaypart(c.overlapStart)) continue;
        conflictIds.add(c.eventIdA);
        conflictIds.add(c.eventIdB);
      }
      const conflictEvents = ctx.events
        .filter((e) => conflictIds.has(e.sourceEventId) && e.status !== "cancelled")
        .filter((e) =>
          dayIso ? localDateInTz(new Date(e.start), conflictTz) === dayIso : true,
        )
        .filter((e) => inDaypart(e.start))
        .slice(0, 8);

      if (a.mode === "fix") {
        const pairs = ctx.conflicts.filter((c) => {
          if (dayIso) {
            if (localDateInTz(new Date(c.overlapStart), conflictTz) !== dayIso) return false;
          }
          return inDaypart(c.overlapStart);
        });
        const eventsById = Object.fromEntries(ctx.events.map((e) => [e.sourceEventId, e]));
        const options: Array<{ label: string; value: string }> = [];
        for (const c of pairs.slice(0, 3)) {
          const left = eventsById[c.eventIdA];
          const right = eventsById[c.eventIdB];
          if (!left || !right) continue;
          options.push({
            label:
              conflictLang === "de"
                ? `„${left.title}“ verschieben`
                : `Move “${left.title}”`,
            value: `move ${left.title}`,
          });
          if (options.length >= 3) break;
          options.push({
            label:
              conflictLang === "de"
                ? `Beide behalten`
                : `Keep both`,
            value: `keep both ${left.title}`,
          });
          if (options.length >= 3) break;
          options.push({
            label:
              conflictLang === "de"
                ? `„${right.title}“ absagen`
                : `Decline “${right.title}”`,
            value: `cancel ${right.title}`,
          });
          break;
        }
        const lead =
          conflictLang === "de"
            ? `So kannst du den Konflikt lösen — tippe eine Option:`
            : `Here's how to fix the clash — pick an option:`;
        return {
          message: {
            role: "assistant",
            text: lead,
            sources: conflictEvents.map((e) => e.sourceEventId),
            contextRef: ctx.contextRef,
            clarifyOptions: options.slice(0, 3),
          },
          actionCards: [],
          toolUsed: "list_conflicts",
          lastResult: conflictEvents.length
            ? {
                kind: "calendar",
                emails: [],
                events: conflictEvents.map((e, i) =>
                  lastResultEventFromNormalized(e, i + 1, conflictTz),
                ),
              }
            : undefined,
        };
      }

      const conflictLast: LastResult = {
        kind: "calendar",
        emails: [],
        events: conflictEvents.map((e, i) =>
          lastResultEventFromNormalized(e, i + 1, conflictTz),
        ),
      };
      return {
        message: {
          role: "assistant",
          text: formatConflicts(ctx, a.range, conflictLang, dayIso),
          sources: conflictEvents.map((e) => e.sourceEventId),
          contextRef: ctx.contextRef,
        },
        actionCards: [],
        toolUsed: "list_conflicts",
        lastResult: conflictLast.events.length ? conflictLast : undefined,
      };
    }
    case "prep_next_meeting": {
      const a = args as PrepNextMeetingArgsT;
      const prepTz = ctx.timeZone ?? DEFAULT_TZ;
      const active = ctx.events.filter((e) => e.status !== "cancelled");
      const briefings = storedBriefingsFromCtx(ctx);
      // Named / ordinal event still wins; otherwise resolve next upcoming.
      let named: NormalizedEvent | undefined;
      if (a.ordinal != null) {
        const fromList = pickLastResultEvent(ctx.focus?.lastResult, a.ordinal);
        if (fromList) named = active.find((e) => e.sourceEventId === fromList.id);
      }
      if (!named && a.titleHint) {
        const needle = a.titleHint.toLowerCase().trim();
        if (
          needle &&
          !/^my next meeting$|^mein nächste[sn]? (?:meeting|termin)$|^next meeting$/i.test(
            needle,
          )
        ) {
          named = active.find((e) => e.title.toLowerCase().includes(needle));
        }
      }
      if (named) {
        const be = toBriefEvent(named);
        const prepLang = detectReplyLang(userText) === "de" ? "de" : "en";
        const emails = relatedEmailsForEvent(be, briefings, 3, prepLang);
        const today = localDateInTz(now, prepTz);
        const eventDay = localDateInTz(new Date(named.start), prepTz);
        const text = formatNextMeetingBrief({
          resolution: {
            kind: "found",
            event: be,
            noneLeftToday: eventDay !== today,
            nextDayIsTomorrow: eventDay === addDaysToIsoDate(today, 1),
          },
          emails,
          lang: prepLang,
          now,
          tz: prepTz,
          askedTomorrow: /\b(tomorrow|morgen)\b/i.test(userText),
        });
        sources.push(named.sourceEventId, ...emails.map((e) => e.id));
        return {
          message: {
            role: "assistant",
            text,
            sources: [...new Set(sources)],
            contextRef: ctx.contextRef,
          },
          actionCards,
          toolUsed: "prep_next_meeting",
          lastResult: lastResultFromNextMeeting(be, emails, prepTz) as LastResult,
          focusedEventId: named.sourceEventId,
        };
      }
      const out = runNextMeetingBrief({
        userText,
        events: active.map(toBriefEvent),
        briefings,
        now,
        tz: prepTz,
      });
      if (out.focusedEventId) sources.push(out.focusedEventId);
      if (out.lastResult?.emails) {
        for (const e of out.lastResult.emails) sources.push(e.id);
      }
      return {
        message: {
          role: "assistant",
          text: out.text,
          sources: [...new Set(sources)],
          contextRef: ctx.contextRef,
        },
        actionCards,
        toolUsed: "prep_next_meeting",
        lastResult: out.lastResult as LastResult | undefined,
        focusedEventId: out.focusedEventId,
      };
    }
    case "general_chat": {
      const a = args as GeneralChatArgsT;
      if (
        /\b(conflict|conflicts|overlap|overlaps|double[- ]?book)\b/i.test(userText) ||
        a.replyHint === "conflicts"
      ) {
        return {
          message: {
            role: "assistant",
            text: formatConflicts(ctx, "all", detectReplyLang(userText)),
            sources: [],
            contextRef: ctx.contextRef,
          },
          actionCards: [],
          toolUsed: "list_conflicts",
        };
      }
      if (a.replyHint === "thanks" || isFillerOnlyMessage(userText)) {
        const de =
          /\b(danke|dankeschön|vielen|passt|perfekt|alles klar)\b/i.test(userText) ||
          detectReplyLang(userText) === "de";
        return {
          message: {
            role: "assistant",
            text: de ? "Gern — melde dich einfach." : "Anytime — just say the word.",
            sources: [],
            contextRef: ctx.contextRef,
            clarifyOptions: de
              ? [
                  { label: "Was ist heute wichtig?", value: "Was ist heute wichtig?" },
                  { label: "E-Mail schreiben", value: "E-Mail schreiben" },
                  { label: "Nächstes Meeting", value: "Was sollte ich über den nächsten Termin wissen?" },
                ]
              : [
                  { label: "What's urgent today?", value: "What's urgent today?" },
                  { label: "Write an email", value: "Write an email" },
                  { label: "Next meeting brief", value: "Brief me for my next meeting" },
                ],
          },
          actionCards: [],
        };
      }
      if (
        a.replyHint === "greeting" ||
        /\b(hi|hello|hey|hallo|moin|servus|guten morgen|guten tag|guten abend|good morning|good evening)\b|\bwho are you\b/i.test(
          userText,
        )
      ) {
        const de =
          detectReplyLang(userText) === "de" ||
          /\b(hallo|moin|servus|guten)\b/i.test(userText);
        return {
          message: {
            role: "assistant",
            text: de
              ? `Ich bin ${assistantName} — deine Assistentin. Ich triagiere Mails, briefe Termine und entwerfe Aktionen; du gibst alles Outbound frei.`
              : `I'm ${assistantName} — your chief of staff. I triage mail, brief meetings, and draft actions; you approve anything outbound.`,
            sources: [],
            contextRef: ctx.contextRef,
            clarifyOptions: de
              ? [
                  { label: "Was ist heute wichtig?", value: "Was ist heute wichtig?" },
                  { label: "Posteingang", value: "Welche Mails brauchen mich?" },
                  { label: "E-Mail schreiben", value: "E-Mail schreiben" },
                ]
              : [
                  { label: "What's urgent today?", value: "What's urgent today?" },
                  { label: "Inbox needing me", value: "what needs me in my inbox?" },
                  { label: "Write an email", value: "Write an email" },
                ],
          },
          actionCards: [],
        };
      }
      if (
        a.replyHint === "smalltalk" ||
        /^(how are you|how're you|how's it going|wie geht'?s|wie geht es)\s*[?.!]*$/i.test(
          userText.trim(),
        )
      ) {
        const de = /wie geht/i.test(userText) || detectReplyLang(userText) === "de";
        return {
          message: {
            role: "assistant",
            text: de
              ? "Gut, danke! Womit kann ich helfen — Tagesplan, Posteingang oder eine E-Mail?"
              : "Good, thanks! Want today's plan, your inbox, or to write an email?",
            sources: [],
            contextRef: ctx.contextRef,
            clarifyOptions: de
              ? [
                  { label: "Tagesplan", value: "Was ist heute wichtig?" },
                  { label: "Posteingang", value: "Welche Mails brauchen mich?" },
                  { label: "E-Mail schreiben", value: "E-Mail schreiben" },
                ]
              : [
                  { label: "Today's plan", value: "What's urgent today?" },
                  { label: "Inbox", value: "what needs me in my inbox?" },
                  { label: "Write an email", value: "Write an email" },
                ],
          },
          actionCards: [],
        };
      }
      if (a.replyHint === "hmm" || /^(hmm|hm+|äh+|eh+|asdf+[a-z]*|do the thing)\s*[?.!]*$/i.test(userText.trim())) {
        const de = detectReplyLang(userText) === "de";
        const clarifyN = ctx.focus?.clarifyCount ?? 0;
        const variants = de
          ? [
              "Ich bin nicht sicher, was du meinst — Tagesplan, Posteingang oder eine E-Mail schreiben?",
              "Noch unklar — soll ich den Tag, den Posteingang oder eine Mail angehen?",
              "Sag mir kurz, worum es geht: Kalender, Mails oder etwas anderes?",
            ]
          : [
              "Not sure what you mean — want today's plan, your inbox, or to write an email?",
              "Still not clear — calendar, inbox, or compose an email?",
              "Give me a nudge: day plan, mail, or something else?",
            ];
        const textHmm = variants[clarifyN % variants.length]!;
        const opts = de
          ? [
              { label: "Tagesplan", value: "Was ist heute wichtig?" },
              { label: "Posteingang", value: "Welche Mails brauchen mich?" },
              { label: "E-Mail schreiben", value: "E-Mail schreiben" },
            ]
          : [
              { label: "Today's plan", value: "What's urgent today?" },
              { label: "Inbox", value: "what needs me in my inbox?" },
              { label: "Write an email", value: "Write an email" },
            ];
        return {
          message: {
            role: "assistant",
            text: textHmm,
            sources: [],
            contextRef: ctx.contextRef,
            clarifyOptions: opts,
          },
          actionCards: [],
          toolUsed: "ask_clarification",
          routeSource: "clarify",
          pendingClarification: {
            question: textHmm,
            options: opts,
            bestGuess: de ? "Was ist heute wichtig?" : "What's urgent today?",
            forTool: "general_chat",
            missingSlot: "intent",
            utterance: userText,
          },
        };
      }
      if (
        /\b(plan|agenda|what's on|whats on|what do i have|schedule for|briefing|terminplan|was steht)\b/i.test(
          userText,
        )
      ) {
        return runToolHandler(
          "daily_briefing",
          {
            date:
              /\btomorrow\b|\bmorgen\b/i.test(userText) ? "tomorrow" : "today",
          },
          ctx,
          userText,
        );
      }
      if (a.replyHint === "when_is_event" || (a.eventName && /\b(when is|wann (ist|geht))\b/i.test(userText))) {
        const hint = (a.eventName ?? "").trim();
        const ranked = scoreEventsByHint(ctx.events, hint || "meeting", {
          tz: ctx.timeZone ?? DEFAULT_TZ,
          now,
        });
        const hit =
          ranked[0] ??
          resolveCalendarEventId(ctx, { titleHint: hint, userText });
        const whenLang = detectReplyLang(userText);
        if (!hit) {
          const matches = bestEventMatches(ctx, hint, userText, 3);
          if (matches.length >= 2) {
            return {
              message: {
                role: "assistant",
                text:
                  whenLang === "de"
                    ? "Welchen Termin meinst du?"
                    : "Which meeting do you mean?",
                sources: matches.map((e) => e.sourceEventId),
                contextRef: ctx.contextRef,
                clarifyOptions: matches.map((e) => ({
                  label: `${e.title} · ${formatDayLabel(e.start, whenLang, ctx.timeZone ?? DEFAULT_TZ)}`,
                  value: e.sourceEventId,
                })),
              },
              actionCards: [],
              toolUsed: "general_chat",
            };
          }
          return {
            message: {
              role: "assistant",
              text:
                whenLang === "de"
                  ? "Diesen Termin finde ich nicht im Kalender."
                  : "I couldn't find that event on your calendar.",
              sources: [],
              contextRef: ctx.contextRef,
            },
            actionCards: [],
            toolUsed: "general_chat",
          };
        }
        return {
          message: {
            role: "assistant",
            text: formatWhenIsEvent(hit, ctx, whenLang),
            sources: [hit.sourceEventId],
            contextRef: ctx.contextRef,
          },
          actionCards: [],
          toolUsed: "general_chat",
          focusedEventId: hit.sourceEventId,
        };
      }
      if (
        a.replyHint === "meeting_prep" ||
        a.eventName ||
        wantsNextMeetingBrief(userText) ||
        /meeting brief|prep(?: me)? for|who is|brief me for|nächstes meeting/i.test(userText)
      ) {
        const named = userText.match(
          /\b(?:prep(?: me)? for|brief(?:ing)?(?: me)? for|meeting brief(?: for)?)\s+(?:the\s+)?(.+?)(?:\s+interview)?\s*$/i,
        );
        let titleHint = (a.eventName ?? named?.[1] ?? "").trim();
        if (
          wantsNextMeetingBrief(userText) ||
          /^my next meeting$|^mein nächste[sn]?/i.test(titleHint)
        ) {
          titleHint = "";
        }
        const ord = parseListOrdinal(userText);
        const target = resolveOrdinalTarget(userText, ctx.focus?.lastResult);
        return runToolHandler(
          "prep_next_meeting",
          {
            ...(ord != null && target.kind === "event" ? { ordinal: ord } : {}),
            ...(titleHint ? { titleHint } : {}),
          },
          ctx,
          userText,
        );
      }
      // Explicit help only — never dump the menu for unsure intents.
      if (
        a.replyHint === "help" ||
        /\b(what can you do|was kannst du|help|capabilities|was kannst du alles)\b/i.test(userText)
      ) {
        return {
          message: {
            role: "assistant",
            text: formatHelpMenu(assistantName, [], detectReplyLang(userText)),
            sources: [],
            contextRef: ctx.contextRef,
          },
          actionCards,
        };
      }
      // Past / catch-up / deadlines — never land on a bare “what would you like…”
      const RECAP_CUES =
        /\b(miss|missed|catch me up|recap|what happened|anything important|open (deadlines?|tasks?|items?)|deadlines?|due|overdue|verpasst|zusammenfassung|fristen?|fällig(e|en)?|offen(e|en)? (fristen|aufgaben)|was war)\b/i;
      if (RECAP_CUES.test(userText)) {
        return runToolHandler(
          "recap",
          {
            from: "yesterday",
            focus: /\bdeadline|frist|fällig|due\b/i.test(userText) ? "deadlines" : undefined,
          },
          ctx,
          userText,
        );
      }
      // Follow-ups about the last briefing/list — never force yesterday recap on unclear text.
      if (
        hasUsableLastResult(ctx.focus?.lastResult) ||
        wantsEmailPriority(userText) ||
        wantsOrdinalFollowUp(userText)
      ) {
        if (wantsReplyToOrdinal(userText)) {
          const ord = parseListOrdinal(userText) ?? 1;
          const picked = pickLastResultEmail(ctx.focus?.lastResult, ord);
          if (picked) {
            return runDraftReplyHandler({ messageId: picked.id, intent: userText }, ctx, userText);
          }
        }
        if (isCalendarOrientedFollowUp(userText, ctx.focus?.lastResult)) {
          const target = resolveOrdinalTarget(userText, ctx.focus?.lastResult);
          if (target.kind === "event") {
            return runToolHandler(
              "prep_next_meeting",
              { ordinal: target.event.ordinal },
              ctx,
              userText,
            );
          }
          if (target.kind === "ambiguous") {
            const langDe = /\b(der|die|termin|zweite)\b/i.test(userText);
            return {
              message: {
                role: "assistant",
                text: langDe
                  ? "Meinst du den Termin oder die E-Mail?"
                  : "Do you mean the meeting or the email?",
                sources: [],
                contextRef: ctx.contextRef,
                clarifyOptions: [
                  { label: langDe ? "Termin" : "Meeting", value: "the second meeting" },
                  { label: langDe ? "E-Mail" : "Email", value: "the second email" },
                ],
              },
              actionCards: [],
              toolUsed: "ask_clarification",
              routeSource: "clarify",
            };
          }
        }
        // Rank emails only when she mentions mail, priority, or an ordinal — never on day/week asks.
        if (
          wantsEmailPriority(userText) ||
          (wantsOrdinalFollowUp(userText) &&
            ctx.focus?.lastResult?.emails?.length &&
            !isCalendarOrientedFollowUp(userText, ctx.focus.lastResult) &&
            /\b(email|mail|mails|emails|thread|priority|wichtig)\b/i.test(userText))
        ) {
          return runPrioritizeEmails(
            { ordinal: parseListOrdinal(userText) ?? undefined, focus: "emails" },
            ctx,
            userText,
          );
        }
      }
      // Cold / generic — never bare “What would you like to do?.”; offer chips.
      const fbLang = detectReplyLang(userText) === "de" ? "de" : "en";
      const fb = fallbackWithSuggestions(fbLang);
      return {
        message: {
          role: "assistant",
          text: fb.text,
          sources: [],
          contextRef: ctx.contextRef,
          clarifyOptions: fb.chips,
        },
        actionCards: [],
        toolUsed: "ask_clarification",
        routeSource: "clarify",
        pendingClarification: {
          question: fb.text,
          options: fb.chips,
          bestGuess: fb.chips[0]?.value,
          forTool: "general_chat",
          missingSlot: "intent",
          askedAt: now.toISOString(),
          utterance: userText,
        },
      };
    }
    case "check_attendee_availability": {
      const a = args as CheckAttendeeAvailabilityArgsT;
      const tz = ctx.timeZone ?? DEFAULT_TZ;
      const lang = detectReplyLang(userText);
      const dateIso = resolveDateToken(a.date, now, tz);
      if (!dateIso) return askWhichDay(ctx);
      // "self" = Ava's own calendar free/busy
      if (a.email === "self" || !a.email) {
        const dur = a.durationMinutes ?? 30;
        const dayLabel = formatDayLabel(`${dateIso}T12:00:00.000Z`, lang, tz);
        if (!a.start) {
          const slots = findFreeSlots({
            events: ctx.events,
            now,
            durationMinutes: dur,
            targetDateIso: dateIso,
            count: 4,
            earliest: formatTimeInTz(now.toISOString(), tz),
          });
          const times = slots.map((s) => formatTimeInTz(s.start, tz));
          return {
            message: {
              role: "assistant",
              text:
                lang === "de"
                  ? times.length
                    ? `Am ${dayLabel} bist du frei um ${times.join(", ")}.`
                    : `Am ${dayLabel} sehe ich kein freies Fenster.`
                  : times.length
                    ? `On ${dayLabel} you're free at ${times.join(", ")}.`
                    : `I don't see a free window on ${dayLabel}.`,
              clarifyOptions: times.slice(0, 3).map((t) => ({ label: t, value: t })),
              sources: [],
              contextRef: ctx.contextRef,
            },
            actionCards: [],
            toolUsed: "check_attendee_availability",
          };
        }
        const [y, m, d] = dateIso.split("-").map(Number);
        const [hh, mm] = a.start.split(":").map(Number);
        const startDt = zonedLocalToUtc(y!, m!, d!, hh!, mm!, tz);
        const endDt = new Date(startDt.getTime() + dur * 60_000);
        const clash = ctx.events.filter(
          (e) =>
            e.status !== "cancelled" &&
            !e.isAllDay &&
            new Date(e.start).getTime() < endDt.getTime() &&
            new Date(e.end).getTime() > startDt.getTime(),
        );
        if (!clash.length) {
          const nextBusy = ctx.events
            .filter(
              (e) =>
                e.status !== "cancelled" &&
                !e.isAllDay &&
                new Date(e.start).getTime() >= endDt.getTime() &&
                localDateInTz(new Date(e.start), tz) === dateIso,
            )
            .sort((x, y) => +new Date(x.start) - +new Date(y.start))[0];
          const note = nextBusy
            ? lang === "de"
              ? `Ja — ${dayLabel} um ${a.start} ist frei (${nextBusy.title} beginnt ${formatTimeInTz(nextBusy.start, tz)}).`
              : `Yes — ${dayLabel} ${a.start} is free (${nextBusy.title} starts ${formatTimeInTz(nextBusy.start, tz)}).`
            : lang === "de"
              ? `Ja — ${dayLabel} um ${a.start} ist frei.`
              : `Yes — ${dayLabel} ${a.start} is free.`;
          return {
            message: { role: "assistant", text: note, sources: [], contextRef: ctx.contextRef },
            actionCards: [],
            toolUsed: "check_attendee_availability",
          };
        }
        const titles = clash.map((e) => e.title).join(lang === "de" ? " und " : " and ");
        const slots = findFreeSlots({
          events: ctx.events,
          now,
          durationMinutes: dur,
          targetDateIso: dateIso,
          count: 2,
          earliest: a.start,
        });
        const times = slots.map((s) => formatTimeInTz(s.start, tz));
        return {
          message: {
            role: "assistant",
            text:
              lang === "de"
                ? `Nein — ${titles} überschneiden sich dann.`
                : `No — ${titles} overlap then.`,
            clarifyOptions: times.map((t) => ({ label: t, value: t })),
            sources: clash.map((e) => e.sourceEventId),
            contextRef: ctx.contextRef,
          },
          actionCards: [],
          toolUsed: "check_attendee_availability",
        };
      }
      const result = checkAttendeeAvailabilityLocal({
        events: ctx.events,
        email: a.email,
        date: dateIso,
        start: a.start,
        durationMinutes: a.durationMinutes ?? 30,
        tz,
      });
      const lines = [
        result.available === "yes"
          ? `${a.email} looks free then.`
          : result.available === "no"
            ? `${a.email} looks busy then.`
            : result.note ?? `I can't see free/busy for ${a.email}.`,
      ];
      if (result.commonFreeStarts?.length) {
        lines.push(`Nearest options on your calendar: ${result.commonFreeStarts.join(", ")}`);
      }
      return {
        message: {
          role: "assistant",
          text: lines.join(" "),
          sources: [],
          contextRef: ctx.contextRef,
          clarifyOptions: result.commonFreeStarts?.slice(0, 3).map((t) => ({
            label: t,
            value: t,
          })),
        },
        actionCards: [],
        toolUsed: "check_attendee_availability",
      };
    }
    default: {
      const _exhaustive: never = tool;
      void _exhaustive;
      return runToolHandler("general_chat", {}, ctx, userText);
    }
  }
}

/** One short clarifying question when required tool args are missing. */
export function clarifyingQuestion(tool: ToolName, missing: string[]): string {
  const field = missing[0] ?? "details";
  switch (tool) {
    case "find_free_slots":
      return "Which day should I look for free times?";
    case "list_conflicts":
      return "Should I list conflicts for today, this week, or everything upcoming?";
    case "create_meeting":
      if (field.includes("title")) return "What should we call the meeting?";
      if (field.includes("start")) return "When should it start?";
      if (field.includes("duration")) return "How long should it be?";
      return "What is missing for the meeting — title, start, or duration?";
    case "check_attendee_availability":
      return "Whose email should I check, and for which day?";
    case "set_reminder":
      return field.includes("when") ? "When should I remind you?" : "What should I remind you about?";
    case "list_reminders":
      return "Want me to list your reminders?";
    case "cancel_reminder":
      return "Which reminder should I cancel?";
    case "search_email":
      return "What should I search for in your mail?";
    case "draft_reply":
      return "Yes — I can draft that. Who is the email from, and what’s the topic?";
    case "compose_email":
      return "Who should it go to, and what should it say?";
    case "read_email":
      return "Which email should I open — paste the subject or say who it’s from?";
    case "track_reply":
      return "Which thread should I watch?";
    case "find_contact":
      return "Who should I look up — a name or organisation?";
    case "edit_event":
      return "What should I change on that meeting — duration, time, attendees, or title?";
    default:
      return "Can you say that another way?";
  }
}
