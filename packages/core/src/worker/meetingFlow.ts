/**
 * Guided Scheduler meeting-booking flow — one question per turn.
 * Never produces send_email / draft_reply cards.
 */

import type { ClarifyOption, NormalizedEvent } from "../schemas.ts";
import type { AssistantContext } from "./assistantTypes.ts";
import type { AssistantTurnResult } from "./assistantTypes.ts";
import {
  formatDurationLabel,
  isScheduleMeetingIntent,
  isSlotDurationAsk,
  meetingDateFromText,
  normalizeIntentText,
  parseDurationMinutes,
  resolveMeetingDateIso,
} from "./tools/regexFallback.ts";
import { lastCreatedFromDraft } from "./editEvent.ts";
import { DEFAULT_ATHLETE_PROFILE } from "./profile.ts";

export { parseDurationMinutes, formatDurationLabel } from "./tools/regexFallback.ts";
import { logIntentRoute } from "./tools/intentLog.ts";
import {
  findFreeSlots,
  findOverlappingEvent,
  isPastCalendarDay,
  meetingIntakeToActionCard,
  parseMeetingRequest,
} from "./scheduleMeeting.ts";
import {
  addDaysToIsoDate,
  DEFAULT_TZ,
  formatInTz,
  formatTimeInTz,
  localDateInTz,
  zonedLocalToUtc,
} from "./time.ts";
import type { ActionCard } from "../schemas.ts";

export type MeetingDraftStep =
  | "date"
  | "time"
  | "title" // calendar subject (required)
  | "who"
  | "agenda" // optional notes
  | "summary"
  | "conflict"
  | "change";

export type MeetingChangeField =
  | "datetime"
  | "attendees"
  | "title"
  | "agenda"
  | "duration"
  | "location";

export interface MeetingDraftAttendee {
  name: string;
  email?: string;
}

export interface MeetingDraft {
  status: "collecting" | "summary" | "confirmed" | "cancelled";
  step: MeetingDraftStep;
  date?: string;
  start?: string;
  durationMinutes?: number;
  attendees: MeetingDraftAttendee[];
  blockForSelf?: boolean;
  title?: string;
  agenda?: string;
  videoLink?: string;
  location?: string;
  /** Offered free starts (HH:MM) for the chosen day. */
  offeredSlots?: string[];
  /** Daypart from the booking utterance (afternoon = 12–18, …). */
  partOfDay?: "morning" | "afternoon" | "evening";
  askedSteps: string[];
  /** When attendee free/busy is unknown. */
  attendeeAvailabilityNote?: string;
  /** Clash with an existing event at the chosen start. */
  conflictEventId?: string;
  conflictTitle?: string;
  keepBoth?: boolean;
  /** Note that the requested day/time had already passed. */
  pastTimeNote?: string;
  /** After editing one field from the Change menu, return to summary. */
  returnToSummary?: boolean;
  /** Which field the change menu is editing. */
  changeField?: MeetingChangeField;
  /** Values before a summary-step edit (for "keep previous"). */
  editBackup?: { durationMinutes?: number; start?: string; date?: string };
}

export type MeetingFlowResult = AssistantTurnResult & {
  meetingDraft?: MeetingDraft | null;
};

const DEFAULT_DURATION = 30;

/** Booking a calendar meeting — not day-plan, not email draft. */
export function isMeetingBookingIntent(text: string): boolean {
  const t = normalizeIntentText(text);
  if (!t) return false;
  // Explicit email / reply asks stay with Mail
  if (
    /\b(draft|write|schreib)\s+(an?\s+)?(email|mail|reply|antwort|einladungs?mail)\b/i.test(t) ||
    /\b(reply to|antworte|antwort(en)?\s+auf)\b/i.test(t) ||
    /\b(send|schicken)\s+(an?\s+)?(email|mail)\b/i.test(t)
  ) {
    return false;
  }
  // Pure day-plan asks
  if (
    /\b(what'?s on|whats on|walk me through|was steht|was hab ich|agenda for|day plan)\b/i.test(t) &&
    !isScheduleMeetingIntent(t)
  ) {
    return false;
  }
  return (
    isScheduleMeetingIntent(t) ||
    isSlotDurationAsk(t) ||
    /\b(can you schedule a meeting|kannst du (ein )?meeting planen|meeting buchen)\b/i.test(t)
  );
}

export function isMeetingFlowCancel(text: string): boolean {
  return /^(cancel|never mind|nvm|forget it|abbrechen|doch nicht|lass (es|mal)|stop)[.!?]*$/i.test(
    text.trim(),
  );
}

/** Chip / typist with no who/when — always a fresh empty draft. */
export function isBareMeetingPrompt(text: string): boolean {
  return /^(set(\s+up)?\s+(a\s+)?meeting|schedule(\s+a)?\s+meeting|book(\s+a)?\s+meeting|can you schedule a meeting|termin vereinbaren|meeting planen|termin anlegen|termin machen)[!?.]*$/i.test(
    text.trim(),
  );
}

/** Clear non-meeting intents — do not steal into pending booking. */
export function isMeetingTopicSwitch(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t || isMeetingBookingIntent(t)) return false;
  if (
    /\b(write an email|e-mail schreiben|compose (an? )?e-?mail|send email to|schreib(?:e)? (eine? )?e-?mail)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /\b(conflict|conflicts|overlap|overlaps|konflikte?|überschneid|doppelt gebucht)\b/i.test(t)
  ) {
    return true;
  }
  if (
    /\b(track(?:ing)?(?:\s+a|\s+the)?\s+reply|antwort verfolgen|watch (this|the|that) thread)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /\b(what's urgent|whats urgent|what's on|whats on|was steht heute|daily briefing|recap|verpasst|catch me up)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /\b(brief(?: me)? for|prep(?: me)? for|next meeting brief|was steht als nächstes|nächster termin)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  if (/\b(write a draft reply|reply to this|antworte auf diese|draft an email)\b/i.test(t)) {
    return true;
  }
  if (/\b(remind me|erinnere)\b/i.test(t)) return true;
  return false;
}

function de(text: string): boolean {
  return /\b(der|die|das|und|für|heute|morgen|termin|planen|anlegen|mit|bitte|kannst|ich|brauche|mach|stunde|stunden|minuten|uhr|statt|änder|ändere|nenn|nenne|füge?)\b/i.test(
    text,
  );
}

function emptyDraft(partial?: Partial<MeetingDraft>): MeetingDraft {
  return {
    status: "collecting",
    step: "date",
    attendees: [],
    durationMinutes: DEFAULT_DURATION,
    askedSteps: [],
    ...partial,
  };
}

function formatDayLabel(iso: string, langDe: boolean, now: Date, tz: string): string {
  const today = localDateInTz(now, tz);
  if (iso === today) return langDe ? "heute" : "today";
  if (iso === addDaysToIsoDate(today, 1)) return langDe ? "morgen" : "tomorrow";
  return formatInTz(`${iso}T12:00:00.000Z`, { weekday: "short", day: "numeric", month: "short" }, tz);
}

function resolvePerson(
  name: string,
  ctx: AssistantContext,
): MeetingDraftAttendee {
  const lower = name.toLowerCase().trim();
  const profile = ctx.profile ?? DEFAULT_ATHLETE_PROFILE;
  if (
    /\b(my )?manager\b|\bmein(?:en|em|e)?\s+(manager|chef)\b|\bmarkus\b/i.test(lower) ||
    lower === "manager" ||
    lower === "chef"
  ) {
    return { name: profile.managerName, email: profile.managerEmail };
  }
  const people = ctx.people ?? [];
  const hit = people.find(
    (p) =>
      p.names.some((n) => n.toLowerCase().includes(lower)) ||
      p.emails.some((e) => e.toLowerCase().includes(lower)),
  );
  if (hit) {
    return {
      name: hit.names[0] || name,
      email: hit.emails[0],
    };
  }
  const fromMail = ctx.messages.find(
    (m) =>
      m.from.toLowerCase().includes(lower) ||
      (m.subject ?? "").toLowerCase().includes(lower),
  );
  if (fromMail) {
    const email = fromMail.from.match(/[\w.+-]+@[\w.-]+/)?.[0];
    return { name, email };
  }
  return { name };
}

function constraintFromPartOfDay(
  part?: "morning" | "afternoon" | "evening",
): SlotSearchConstraint | undefined {
  if (!part) return undefined;
  return parseSlotConstraint(part);
}

/** Busy blocks for an attendee email from local events (fixture-friendly). */
export function attendeeBusyBlocks(
  events: NormalizedEvent[],
  email: string,
  dayIso: string,
  tz = DEFAULT_TZ,
): Array<{ start: string; end: string }> {
  const want = email.toLowerCase();
  return events
    .filter((e) => e.status !== "cancelled")
    .filter((e) => e.attendees.some((a) => a.toLowerCase().includes(want)))
    .filter((e) => localDateInTz(new Date(e.start), tz) === dayIso)
    .map((e) => ({ start: e.start, end: e.end }));
}

export function checkAttendeeAvailabilityLocal(input: {
  events: NormalizedEvent[];
  email: string;
  date: string;
  start?: string;
  durationMinutes?: number;
  tz?: string;
}): {
  available: "yes" | "no" | "unknown";
  note?: string;
  commonFreeStarts?: string[];
} {
  const tz = input.tz ?? DEFAULT_TZ;
  const busy = attendeeBusyBlocks(input.events, input.email, input.date, tz);
  if (!busy.length) {
    return {
      available: "unknown",
      note: "I can't see their free/busy — continuing with your calendar only.",
    };
  }
  if (!input.start) {
    return { available: "unknown", note: "Need a start time to check overlap." };
  }
  const [y, m, d] = input.date.split("-").map(Number);
  const [hh, mm] = input.start.split(":").map(Number);
  const startDt = zonedLocalToUtc(y!, m!, d!, hh!, mm!, tz);
  const dur = (input.durationMinutes ?? DEFAULT_DURATION) * 60_000;
  const endMs = startDt.getTime() + dur;
  const overlaps = busy.some((b) => {
    const bs = new Date(b.start).getTime();
    const be = new Date(b.end).getTime();
    return startDt.getTime() < be && endMs > bs;
  });
  if (!overlaps) return { available: "yes" };

  // Suggest common free starts from user's free slots that don't hit attendee busy
  const proposal = parseMeetingRequest({
    text: `${input.durationMinutes ?? DEFAULT_DURATION} min`,
    events: input.events,
    now: startDt,
    targetDateIso: input.date,
    slotCount: 6,
  });
  const common = proposal.suggestedSlots
    .filter((s) => {
      const ss = new Date(s.start).getTime();
      const se = new Date(s.end).getTime();
      return !busy.some((b) => ss < new Date(b.end).getTime() && se > new Date(b.start).getTime());
    })
    .map((s) => formatTimeInTz(s.start, tz))
    .slice(0, 3);
  return {
    available: "no",
    note: "They're busy then. Nearest times that work on your calendar:",
    commonFreeStarts: common,
  };
}

/**
 * Parse EN/DE clock phrases. Bare 1–12 without am/pm: pick the next future
 * 12h interpretation (e.g. “at 2” at 13:50 → 14:00).
 */
export function resolveClockFromText(
  lower: string,
  now: Date,
  tz: string,
  dateIso?: string,
): string | undefined {
  const day = dateIso ?? localDateInTz(now, tz);
  const colon = lower.match(/\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/);
  if (colon) {
    return `${colon[1]!.padStart(2, "0")}:${colon[2]}`;
  }
  const ampm = lower.match(/\b([1-9]|1[0-2])\s*(am|pm)\b/i);
  if (ampm) {
    let h = Number(ampm[1]);
    const ap = ampm[2]!.toLowerCase();
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    return `${String(h).padStart(2, "0")}:00`;
  }
  // “14 Uhr” / “um 14” / “at 2” / “um 2 Uhr”
  const uhr = lower.match(/\b(?:at|um)\s+([01]?\d|2[0-3])(?:\s*uhr)?\b/i) ||
    lower.match(/\b([01]?\d|2[0-3])\s*uhr\b/i);
  if (!uhr) return undefined;
  let h = Number(uhr[1]);
  if (h >= 0 && h <= 23 && /(?:uhr|\bat\b|\bum\b)/i.test(lower) && h <= 12) {
    // Ambiguous 1–12: prefer the next future occurrence on the target day
    const tryHours = h <= 12 ? [h, h === 12 ? 0 : h + 12] : [h];
    // Prefer afternoon when morning form has passed
    const ordered =
      h >= 1 && h <= 12
        ? [h < 12 ? h + 12 : 12, h === 12 ? 0 : h]
        : tryHours;
    for (const cand of ordered) {
      const [y, m, d] = day.split("-").map(Number);
      const startDt = zonedLocalToUtc(y!, m!, d!, cand, 0, tz);
      if (startDt.getTime() > now.getTime() + 60_000) {
        return `${String(cand).padStart(2, "0")}:00`;
      }
    }
    // All past → still return the afternoon form for clash messaging
    const afternoon = h < 12 ? h + 12 : h;
    return `${String(afternoon).padStart(2, "0")}:00`;
  }
  return `${String(h).padStart(2, "0")}:00`;
}

function slotRangeIso(
  dateIso: string,
  startHHMM: string,
  durationMinutes: number,
  tz: string,
): { start: string; end: string } {
  const [y, m, d] = dateIso.split("-").map(Number);
  const [hh, mm] = startHHMM.split(":").map(Number);
  const startDt = zonedLocalToUtc(y!, m!, d!, hh!, mm!, tz);
  const endDt = new Date(startDt.getTime() + durationMinutes * 60_000);
  return { start: startDt.toISOString(), end: endDt.toISOString() };
}

function extractFromUtterance(
  text: string,
  now: Date,
  tz: string,
  ctx: AssistantContext,
): Partial<MeetingDraft> {
  const lower = normalizeIntentText(text);
  const out: Partial<MeetingDraft> = { attendees: [] };

  const hasExplicitDay =
    /\b(today|tonight|tomorrow|yesterday|heute|morgen|gestern|übermorgen|next week|nächste woche)\b/i.test(
      lower,
    ) ||
    /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i.test(
      lower,
    ) ||
    /\b\d{1,2}\.\s*(jan|feb|mär|mar|apr|mai|may|jun|jul|aug|sep|okt|oct|nov|dez|dec)/i.test(lower) ||
    /\b\d{4}-\d{2}-\d{2}\b/.test(lower);

  if (hasExplicitDay) {
    if (/\btoday\b|\bheute\b|\btonight\b/i.test(lower)) out.date = localDateInTz(now, tz);
    else if (/\byesterday\b|\bgestern\b/i.test(lower)) {
      out.date = addDaysToIsoDate(localDateInTz(now, tz), -1);
    } else if (/\btomorrow\b|\bmorgen\b/i.test(lower)) {
      out.date = addDaysToIsoDate(localDateInTz(now, tz), 1);
    } else if (/\b(\d{1,2})\.\s*(dezember|december|dez)\b/i.test(lower)) {
      const m = lower.match(/\b(\d{1,2})\.\s*(dezember|december|dez)\b/i);
      const day = Number(m?.[1]);
      if (day >= 1 && day <= 31) {
        const y = Number(localDateInTz(now, tz).slice(0, 4));
        out.date = `${y}-12-${String(day).padStart(2, "0")}`;
      }
    } else {
      out.date = resolveMeetingDateIso(meetingDateFromText(lower), now, tz);
    }
  }

  const resolvedClock = resolveClockFromText(lower, now, tz, out.date);
  if (resolvedClock) out.start = resolvedClock;

  const durMins = parseDurationMinutes(lower);
  if (durMins != null) out.durationMinutes = durMins;

  if (
    /\b(block for (my)?self|just (me|myself)|nur für mich|für mich blockieren|alleine|block the slot)\b/i.test(
      lower,
    )
  ) {
    out.blockForSelf = true;
    out.attendees = [];
  } else {
    const withMatch = lower.match(
      /\b(?:with|mit)\s+([a-zäöü][a-zäöüß\-]+(?:\s+[a-zäöü][a-zäöüß\-]+)?)/i,
    );
    if (withMatch?.[1] && !/^(me|myself|mir|mich)$/i.test(withMatch[1])) {
      out.attendees = [resolvePerson(withMatch[1].trim(), ctx)];
      out.blockForSelf = false;
    }
  }

  const about = lower.match(/\b(?:about|re|bezüglich|wegen|zum?)\s+(.+?)(?:\s+with\s+|$)/i);
  const called = lower.match(/\b(?:called|titled|namens?|heißt|heisst)\s+["']?([^"'.,!?]+)/i);
  if (called?.[1]) {
    out.title = called[1].trim();
  } else if (about?.[1] && about[1].length < 80) {
    out.title = about[1].trim().replace(/\bwith\s+\S+/i, "").trim();
    out.agenda = out.title;
  }

  // Daypart from the same utterance (Tuesday afternoon / Dienstag Nachmittag).
  const daypart = parseSlotConstraint(text);
  if (daypart.partOfDay) out.partOfDay = daypart.partOfDay;

  // Bare chip — never inherit who/when/daypart from a stale parse of filler words.
  if (isBareMeetingPrompt(text)) {
    return { attendees: [] };
  }

  return out;
}

export type SlotSearchConstraint = {
  earliest?: string;
  latest?: string;
  exclude?: string[];
  partOfDay?: "morning" | "afternoon" | "evening";
};

/** Parse EN/DE daypart / “other time” / “after N” constraints. */
export function parseSlotConstraint(
  text: string,
  offeredSlots?: string[],
): SlotSearchConstraint {
  const lower = normalizeIntentText(text);
  const out: SlotSearchConstraint = {};

  if (/\b(morning|vormittag)\b/i.test(lower)) {
    out.partOfDay = "morning";
    out.earliest = "08:00";
    out.latest = "12:00";
  } else if (
    /\b(afternoon|nachmittag|after lunch|arvo|nachmittags)\b/i.test(lower)
  ) {
    out.partOfDay = "afternoon";
    out.earliest = "12:00";
    out.latest = "18:00";
  } else if (/\b(evening|abend|abends)\b/i.test(lower)) {
    out.partOfDay = "evening";
    out.earliest = "18:00";
    out.latest = "21:00";
  }

  const afterClock =
    lower.match(/\b(?:after|ab|from)\s+([01]?\d|2[0-3])(?::([0-5]\d))?\s*(?:uhr)?\b/i) ||
    lower.match(/\bab\s+([01]?\d|2[0-3])(?::([0-5]\d))?\b/i);
  if (afterClock) {
    let h = Number(afterClock[1]);
    const mm = afterClock[2] ? Number(afterClock[2]) : 0;
    if (h <= 12 && !/uhr|:\d{2}/i.test(afterClock[0]!) && h < 12) {
      // “after 3” → 15:00 when ambiguous
      h = h + 12;
    }
    out.earliest = `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  }

  if (/\b(later|später|spaeter)\b/i.test(lower) && offeredSlots?.length) {
    const last = offeredSlots[offeredSlots.length - 1]!;
    const [hh, mm] = last.split(":").map(Number);
    let m = mm! + 15;
    let h = hh!;
    if (m >= 60) {
      m -= 60;
      h += 1;
    }
    const later = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    if (!out.earliest || later > out.earliest) out.earliest = later;
  }

  if (
    /\b(other time|another time|andere zeit|sonst wann|other_time)\b/i.test(lower) ||
    lower === "other time"
  ) {
    out.exclude = [...(offeredSlots ?? [])];
  }

  // “any other time in the afternoon” / “after 3” with prior offers → exclude shown starts
  if (
    out.exclude == null &&
    offeredSlots?.length &&
    (out.partOfDay ||
      out.earliest ||
      /\b(other|another|andere|sonst|later|später|spaeter)\b/i.test(lower))
  ) {
    out.exclude = [...offeredSlots];
  }

  return out;
}

function freeStartsForDay(
  ctx: AssistantContext,
  dateIso: string,
  durationMinutes: number,
  now: Date,
  constraint?: SlotSearchConstraint,
): string[] {
  const tz = ctx.timeZone ?? DEFAULT_TZ;
  if (isPastCalendarDay(dateIso, now, tz)) return [];
  const slots = findFreeSlots({
    events: ctx.events,
    now,
    durationMinutes,
    partOfDay: constraint?.partOfDay,
    targetDateIso: dateIso,
    count: 4,
    earliest: constraint?.earliest,
    latest: constraint?.latest,
    exclude: constraint?.exclude,
  });
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of slots) {
    const t = formatTimeInTz(s.start, tz);
    if (!seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
    if (out.length >= 4) break;
  }
  return out;
}

function askDate(draft: MeetingDraft, langDe: boolean): MeetingFlowResult {
  const next: MeetingDraft = {
    ...draft,
    status: "collecting",
    step: "date",
    askedSteps: [...draft.askedSteps, "date"],
  };
  const options: ClarifyOption[] = langDe
    ? [
        { label: "Heute", value: "today" },
        { label: "Morgen", value: "tomorrow" },
        { label: "Datum wählen", value: "pick a date" },
      ]
    : [
        { label: "Today", value: "today" },
        { label: "Tomorrow", value: "tomorrow" },
        { label: "Pick a date", value: "pick a date" },
      ];
  return {
    message: {
      role: "assistant",
      text: langDe ? "Für welchen Tag?" : "For which day?",
      clarifyOptions: options,
    },
    actionCards: [],
    toolUsed: "ask_clarification",
    viaAgent: "scheduler",
    routeSource: "orchestrator",
    meetingDraft: next,
    // Do not set pendingClarification — meetingDraft owns the next turn.
  };
}

function askTime(
  draft: MeetingDraft,
  ctx: AssistantContext,
  now: Date,
  langDe: boolean,
  constraint?: SlotSearchConstraint,
): MeetingFlowResult {
  const tz = ctx.timeZone ?? DEFAULT_TZ;
  let dateIso = draft.date!;
  let pastNote = draft.pastTimeNote;

  if (isPastCalendarDay(dateIso, now, tz)) {
    pastNote = langDe
      ? "Dieser Tag ist schon vorbei."
      : "That day has already passed.";
    dateIso = localDateInTz(now, tz);
  }

  const prevOffered = (draft.offeredSlots ?? []).map((s) => s.trim()).filter(Boolean);
  const banned = new Set(
    (constraint?.exclude ?? []).map((s) => s.trim()).filter(Boolean),
  );
  // Bare "Other time" must always drop every start already shown.
  if (constraint?.exclude) {
    for (const s of prevOffered) banned.add(s);
  }
  const searchConstraint: SlotSearchConstraint | undefined = constraint
    ? { ...constraint, exclude: banned.size ? [...banned] : constraint.exclude }
    : undefined;

  let searchDate = dateIso;
  let effectiveSlots = freeStartsForDay(
    ctx,
    dateIso,
    draft.durationMinutes ?? DEFAULT_DURATION,
    now,
    searchConstraint,
  ).filter((s) => !banned.has(s));
  let rolled = false;

  const overlapsPrevious =
    banned.size > 0 &&
    effectiveSlots.length > 0 &&
    effectiveSlots.every((s) => banned.has(s) || prevOffered.includes(s));

  // Constrained / other-time empty or still the same list → later same day, else next day
  if ((effectiveSlots.length === 0 || overlapsPrevious) && searchConstraint) {
    const loosened: SlotSearchConstraint = {
      earliest: searchConstraint.earliest,
      exclude: [...banned],
      // drop latest so we can spill past the window
    };
    effectiveSlots = freeStartsForDay(
      ctx,
      dateIso,
      draft.durationMinutes ?? DEFAULT_DURATION,
      now,
      loosened,
    ).filter((s) => !banned.has(s));
    if (effectiveSlots.length === 0) {
      searchDate = addDaysToIsoDate(dateIso, 1);
      effectiveSlots = freeStartsForDay(
        ctx,
        searchDate,
        draft.durationMinutes ?? DEFAULT_DURATION,
        now,
        {
          partOfDay: searchConstraint.partOfDay,
          earliest: searchConstraint.earliest,
          latest: searchConstraint.latest,
          exclude: [...banned],
        },
      ).filter((s) => !banned.has(s));
      rolled = true;
      pastNote =
        (pastNote ? `${pastNote} ` : "") +
        (langDe
          ? "In diesem Fenster ist nichts mehr frei — nächste Optionen:"
          : "Nothing left in that window — nearest options:");
    } else {
      pastNote =
        (pastNote ? `${pastNote} ` : "") +
        (langDe
          ? "In diesem Fenster ist nichts mehr frei — später heute:"
          : "Nothing left in that window — later today:");
    }
  } else if (effectiveSlots.length === 0 && dateIso === localDateInTz(now, tz)) {
    searchDate = addDaysToIsoDate(dateIso, 1);
    effectiveSlots = freeStartsForDay(
      ctx,
      searchDate,
      draft.durationMinutes ?? DEFAULT_DURATION,
      now,
    );
    rolled = true;
    pastNote =
      (pastNote ? `${pastNote} ` : "") +
      (langDe
        ? "Für heute ist nichts mehr frei — hier morgen:"
        : "Nothing left free today — here is tomorrow:");
  }

  const next: MeetingDraft = {
    ...draft,
    date: searchDate,
    status: "collecting",
    step: "time",
    offeredSlots: effectiveSlots,
    pastTimeNote: pastNote,
    askedSteps: [...draft.askedSteps, "time"],
    changeField: draft.returnToSummary ? draft.changeField : undefined,
  };
  const dayLabel = formatDayLabel(searchDate, langDe, now, tz);
  const options: ClarifyOption[] = [
    ...effectiveSlots.slice(0, 3).map((t) => ({ label: t, value: t })),
    {
      label: langDe ? "Andere Zeit" : "Other time",
      value: "other time",
    },
  ];
  if (effectiveSlots.length === 0) {
    return {
      message: {
        role: "assistant",
        text: [
          pastNote,
          langDe
            ? `Für ${dayLabel} sehe ich gerade kein freies Fenster. Anderer Tag?`
            : `I don't see a free window on ${dayLabel}. Another day?`,
        ]
          .filter(Boolean)
          .join(" "),
        clarifyOptions: langDe
          ? [
              { label: "Heute", value: "today" },
              { label: "Morgen", value: "tomorrow" },
            ]
          : [
              { label: "Today", value: "today" },
              { label: "Tomorrow", value: "tomorrow" },
            ],
      },
      actionCards: [],
      toolUsed: "find_free_slots",
      viaAgent: "scheduler",
      routeSource: "orchestrator",
      meetingDraft: { ...next, step: "date" },
    };
  }
  const slotList = effectiveSlots.join(", ");
  const lead = pastNote
    ? `${pastNote} `
    : rolled
      ? ""
      : langDe
        ? `Super — ${dayLabel} bist du frei um ${slotList}. `
        : `Great, ${dayLabel} you're free at ${slotList}. `;
  return {
    message: {
      role: "assistant",
      text: langDe
        ? `${lead}Welche Zeit passt?`.replace(/\s+/g, " ").trim()
        : `${lead}Which time works?`.replace(/\s+/g, " ").trim(),
      clarifyOptions: options.slice(0, 4),
    },
    actionCards: [],
    toolUsed: "find_free_slots",
    viaAgent: "scheduler",
    routeSource: "orchestrator",
    meetingDraft: next,
  };
}

function askConflict(
  draft: MeetingDraft,
  clash: NormalizedEvent,
  langDe: boolean,
  now: Date,
  tz: string,
  ctx: AssistantContext,
): MeetingFlowResult {
  const free = freeStartsForDay(
    ctx,
    draft.date!,
    draft.durationMinutes ?? DEFAULT_DURATION,
    now,
  ).slice(0, 3);
  const clashStart = formatTimeInTz(clash.start, tz);
  const clashEnd = formatTimeInTz(clash.end, tz);
  const next: MeetingDraft = {
    ...draft,
    status: "collecting",
    step: "conflict",
    conflictEventId: clash.sourceEventId,
    conflictTitle: clash.title,
    offeredSlots: free,
    askedSteps: [...draft.askedSteps, "conflict"],
  };
  const options: ClarifyOption[] = langDe
    ? [
        { label: "Bestehenden absagen", value: "cancel_existing" },
        { label: "Andere Zeit", value: "choose_another_time" },
        { label: "Beide behalten", value: "keep_both" },
      ]
    : [
        { label: "Cancel existing", value: "cancel_existing" },
        { label: "Choose another time", value: "choose_another_time" },
        { label: "Keep both", value: "keep_both" },
      ];
  const freeLine = free.length
    ? langDe
      ? `Freie Zeiten: ${free.join(", ")}`
      : `Free slots: ${free.join(", ")}`
    : "";
  const text = langDe
    ? [
        "**Konflikt**",
        "",
        `„${clash.title}“ liegt schon ${clashStart}–${clashEnd}.`,
        "",
        "Was soll ich tun?",
        "1. Bestehenden Termin absagen (ich hole mir Approve)",
        "2. Andere Zeit wählen" + (free.length ? ` (${free.join(", ")})` : ""),
        "3. Beide behalten (diesen trotzdem vorschlagen)",
      ].join("\n")
    : [
        "**Clash**",
        "",
        `“${clash.title}” is already at ${clashStart}–${clashEnd}.`,
        "",
        "What should I do?",
        "1. Cancel / remove the existing event (I’ll ask you to Approve)",
        "2. Choose another time" + (free.length ? ` (here are free slots: ${free.join(", ")})` : ""),
        "3. Keep both (book this one anyway)",
      ].join("\n");
  void freeLine;
  return {
    message: {
      role: "assistant",
      text,
      clarifyOptions: options,
    },
    actionCards: [],
    toolUsed: "list_conflicts",
    viaAgent: "scheduler",
    routeSource: "orchestrator",
    meetingDraft: next,
  };
}

function contactSuggestions(ctx: AssistantContext, langDe: boolean): ClarifyOption[] {
  const seen = new Set<string>();
  const out: ClarifyOption[] = [];
  for (const p of ctx.people ?? []) {
    const name = p.names[0];
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label: name, value: `with ${name}` });
    if (out.length >= 2) break;
  }
  if (out.length < 2) {
    for (const e of ctx.events) {
      for (const a of e.attendees) {
        const name = a.split("@")[0]?.replace(/[._]/g, " ");
        if (!name || name.length < 2) continue;
        const label = name.replace(/\b\w/g, (c) => c.toUpperCase());
        const key = label.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ label, value: `with ${label}` });
        if (out.length >= 2) break;
      }
      if (out.length >= 2) break;
    }
  }
  void langDe;
  return out;
}

function askWho(draft: MeetingDraft, ctx: AssistantContext, langDe: boolean): MeetingFlowResult {
  const next: MeetingDraft = {
    ...draft,
    status: "collecting",
    step: "who",
    askedSteps: [...draft.askedSteps, "who"],
  };
  const options: ClarifyOption[] = [
    ...contactSuggestions(ctx, langDe),
    {
      label: langDe ? "Nur für mich" : "Just me",
      value: "block for myself",
    },
  ];
  return {
    message: {
      role: "assistant",
      text: langDe
        ? "Mit wem? Oder nur für dich blockieren?"
        : "With whom? Or should I just block the slot for you?",
      clarifyOptions: options.slice(0, 3),
    },
    actionCards: [],
    toolUsed: "ask_clarification",
    viaAgent: "scheduler",
    routeSource: "orchestrator",
    meetingDraft: next,
  };
}

function subjectSuggestions(
  draft: MeetingDraft,
  ctx: AssistantContext,
  langDe: boolean,
): ClarifyOption[] {
  const out: ClarifyOption[] = [];
  const known =
    draft.attendees[0]?.name?.trim() ||
    ctx.people?.find((p) => p.names[0])?.names[0]?.trim();
  if (known) {
    out.push({
      label: langDe ? `Call mit ${known}` : `Call with ${known}`,
      value: langDe ? `Call mit ${known}` : `Call with ${known}`,
    });
  }
  out.push({
    label: langDe ? "Fokuszeit" : "Focus time",
    value: langDe ? "Fokuszeit" : "Focus time",
  });
  return out.slice(0, 3);
}

/** Required calendar subject — no Skip. */
function askSubject(
  draft: MeetingDraft,
  ctx: AssistantContext,
  langDe: boolean,
): MeetingFlowResult {
  const next: MeetingDraft = {
    ...draft,
    status: "collecting",
    step: "title",
    askedSteps: draft.askedSteps.includes("title")
      ? draft.askedSteps
      : [...draft.askedSteps, "title"],
  };
  return {
    message: {
      role: "assistant",
      text: langDe ? "Worum geht’s in dem Meeting?" : "What's the meeting about?",
      clarifyOptions: subjectSuggestions(draft, ctx, langDe),
    },
    actionCards: [],
    toolUsed: "ask_clarification",
    viaAgent: "scheduler",
    routeSource: "orchestrator",
    meetingDraft: next,
  };
}

/** Optional agenda / notes — Skip only. */
function askAgenda(draft: MeetingDraft, langDe: boolean): MeetingFlowResult {
  const next: MeetingDraft = {
    ...draft,
    status: "collecting",
    step: "agenda",
    askedSteps: draft.askedSteps.includes("agenda")
      ? draft.askedSteps
      : [...draft.askedSteps, "agenda"],
  };
  return {
    message: {
      role: "assistant",
      text: langDe
        ? "Agenda oder Notizen? Du kannst überspringen."
        : "Any agenda or notes? You can skip.",
      clarifyOptions: [{ label: langDe ? "Überspringen" : "Skip", value: "skip" }],
    },
    actionCards: [],
    toolUsed: "ask_clarification",
    viaAgent: "scheduler",
    routeSource: "orchestrator",
    meetingDraft: next,
  };
}

function askChangeMenu(draft: MeetingDraft, langDe: boolean): MeetingFlowResult {
  const options: ClarifyOption[] = langDe
    ? [
        { label: "Datum & Zeit", value: "change_datetime" },
        { label: "Teilnehmer", value: "change_attendees" },
        { label: "Titel", value: "change_title" },
        { label: "Agenda", value: "change_agenda" },
        { label: "Dauer", value: "change_duration" },
      ]
    : [
        { label: "Date & time", value: "change_datetime" },
        { label: "Attendees", value: "change_attendees" },
        { label: "Title", value: "change_title" },
        { label: "Agenda", value: "change_agenda" },
        { label: "Duration", value: "change_duration" },
      ];
  if (draft.videoLink || draft.location) {
    options.push(
      langDe
        ? { label: "Ort / Link", value: "change_location" }
        : { label: "Location / link", value: "change_location" },
    );
  }
  return {
    message: {
      role: "assistant",
      text: langDe ? "Was möchtest du ändern?" : "What do you want to change?",
      clarifyOptions: options.slice(0, 6),
    },
    actionCards: [],
    toolUsed: "ask_clarification",
    viaAgent: "scheduler",
    routeSource: "orchestrator",
    meetingDraft: {
      ...draft,
      status: "collecting",
      step: "change",
      returnToSummary: true,
    },
  };
}

function askDuration(draft: MeetingDraft, langDe: boolean): MeetingFlowResult {
  const options: ClarifyOption[] = [
    { label: "15 min", value: "duration 15" },
    { label: "30 min", value: "duration 30" },
    { label: "45 min", value: "duration 45" },
    { label: "60 min", value: "duration 60" },
  ];
  return {
    message: {
      role: "assistant",
      text: langDe ? "Wie lange?" : "How long should it be?",
      clarifyOptions: options,
    },
    actionCards: [],
    toolUsed: "ask_clarification",
    viaAgent: "scheduler",
    routeSource: "orchestrator",
    meetingDraft: {
      ...draft,
      status: "collecting",
      step: "change",
      changeField: "duration",
      returnToSummary: true,
    },
  };
}

function buildSummary(draft: MeetingDraft, langDe: boolean, now: Date, tz: string): MeetingFlowResult {
  const title =
    draft.title?.trim() ||
    (draft.attendees[0]
      ? langDe
        ? `Meeting mit ${draft.attendees[0].name}`
        : `Meeting with ${draft.attendees[0].name}`
      : "Meeting");
  const titleDefaulted = !draft.title?.trim();
  const filled: MeetingDraft = {
    ...draft,
    title,
    status: "summary",
    step: "summary",
    durationMinutes: draft.durationMinutes ?? DEFAULT_DURATION,
    returnToSummary: false,
    changeField: undefined,
  };
  const day = formatDayLabel(filled.date!, langDe, now, tz);
  const who = filled.blockForSelf
    ? langDe
      ? "Nur für dich blockiert"
      : "Blocked for you"
    : filled.attendees.length
      ? filled.attendees.map((a) => (a.email ? `${a.name} <${a.email}>` : a.name)).join(", ")
      : langDe
        ? "Keine Gäste"
        : "No guests";
  const endLabel = formatTimeInTz(
    slotRangeIso(
      filled.date!,
      filled.start!,
      filled.durationMinutes ?? DEFAULT_DURATION,
      tz,
    ).end,
    tz,
  );
  const lines = [
    langDe ? "Kurz zusammengefasst:" : "Here's the plan:",
    "",
    `- ${title}${titleDefaulted ? (langDe ? " (Standardtitel)" : " (default title)") : ""}`,
    `- ${day} · ${filled.start}–${endLabel} · ${formatDurationLabel(filled.durationMinutes ?? DEFAULT_DURATION)}`,
    `- ${who}`,
  ];
  if (filled.agenda) lines.push(`- ${langDe ? "Agenda" : "Agenda"}: ${filled.agenda}`);
  if (filled.attendeeAvailabilityNote) lines.push(`- ${filled.attendeeAvailabilityNote}`);
  lines.push("");
  lines.push(langDe ? "Passt das?" : "Does this look right?");
  const options: ClarifyOption[] = langDe
    ? [
        { label: "Bestätigen", value: "confirm" },
        { label: "Ändern", value: "change" },
        { label: "Abbrechen", value: "cancel" },
      ]
    : [
        { label: "Confirm", value: "confirm" },
        { label: "Change", value: "change" },
        { label: "Cancel", value: "cancel" },
      ];
  return {
    message: {
      role: "assistant",
      text: lines.join("\n"),
      clarifyOptions: options,
    },
    actionCards: [],
    toolUsed: "create_meeting",
    viaAgent: "scheduler",
    routeSource: "orchestrator",
    meetingDraft: filled,
  };
}

function confirmCreate(
  draft: MeetingDraft,
  langDe: boolean,
  now: Date,
  tz: string,
): MeetingFlowResult {
  const title = draft.title || "Meeting";
  const dateIso = draft.date!;
  const [hh, mm] = (draft.start ?? "12:00").split(":").map(Number);
  const [y, m, d] = dateIso.split("-").map(Number);
  const startDt = zonedLocalToUtc(y!, m!, d!, hh!, mm!, tz);
  const dur = draft.durationMinutes ?? DEFAULT_DURATION;
  const endDt = new Date(startDt.getTime() + dur * 60_000);
  const attendees = draft.blockForSelf
    ? undefined
    : draft.attendees.map((a) => a.email || a.name).filter(Boolean).join(", ");
  const card = meetingIntakeToActionCard({
    title,
    durationMinutes: dur,
    start: startDt.toISOString(),
    end: endDt.toISOString(),
    attendees,
    conferenceLink: draft.videoLink,
  });
  card.viaAgent = "scheduler";
  if (draft.agenda) card.payload.description = draft.agenda;

  const dayLabel = formatInTz(startDt, { weekday: "short", day: "numeric", month: "short" }, tz);
  const startLabel = formatTimeInTz(startDt, tz);
  const endLabel = formatTimeInTz(endDt, tz);
  const whoBit =
    draft.blockForSelf || !draft.attendees.length
      ? ""
      : langDe
        ? ` mit ${draft.attendees.map((a) => a.name).join(", ")}`
        : ` with ${draft.attendees.map((a) => a.name).join(", ")}`;

  const lastCreatedEvent = lastCreatedFromDraft({
    title,
    date: dateIso,
    startHhmm: draft.start ?? "12:00",
    durationMinutes: dur,
    attendees: draft.blockForSelf ? [] : draft.attendees,
    tz,
    approved: false,
  });

  return {
    message: {
      role: "assistant",
      text: langDe
        ? `Fertig — „${title}“ am ${dayLabel}, ${startLabel}–${endLabel}${whoBit} steht in deinem Kalender.`
        : `Done — ${title} on ${dayLabel}, ${startLabel}–${endLabel}${whoBit} is in your calendar.`,
    },
    actionCards: [card],
    toolUsed: "create_meeting",
    viaAgent: "scheduler",
    routeSource: "orchestrator",
    meetingDraft: { ...draft, status: "confirmed", step: "summary" },
    lastCreatedEvent,
  };
}

function nextMissingStep(draft: MeetingDraft): MeetingDraftStep {
  if (!draft.date) return "date";
  if (!draft.start) return "time";
  if (draft.step === "conflict" && draft.conflictEventId && !draft.keepBoth) {
    return "conflict";
  }
  // Subject is required — never skip without a title.
  if (!draft.title?.trim()) return "title";
  if (draft.blockForSelf !== true && draft.attendees.length === 0 && !draft.askedSteps.includes("who")) {
    return "who";
  }
  if (!draft.askedSteps.includes("agenda")) return "agenda";
  return "summary";
}

function checkStartClash(
  draft: MeetingDraft,
  ctx: AssistantContext,
  now: Date,
  langDe: boolean,
): MeetingFlowResult | null {
  if (!draft.date || !draft.start) return null;
  const tz = ctx.timeZone ?? DEFAULT_TZ;
  const dur = draft.durationMinutes ?? DEFAULT_DURATION;
  const range = slotRangeIso(draft.date, draft.start, dur, tz);
  // Requested start already in the past
  if (new Date(range.start).getTime() <= now.getTime()) {
    return askTime(
      {
        ...draft,
        start: undefined,
        pastTimeNote: langDe
          ? `Diese Uhrzeit (${draft.start}) ist schon vorbei.`
          : `That time (${draft.start}) has already passed.`,
      },
      ctx,
      now,
      langDe,
    );
  }
  if (draft.keepBoth) return null;
  const clash = findOverlappingEvent(ctx.events, range.start, range.end);
  if (!clash) return null;
  return askConflict(draft, clash, langDe, now, tz, ctx);
}

function advance(
  draft: MeetingDraft,
  ctx: AssistantContext,
  now: Date,
  langDe: boolean,
): MeetingFlowResult {
  if (draft.returnToSummary && draft.date && draft.start && draft.step !== "conflict") {
    const clashResult = checkStartClash(draft, ctx, now, langDe);
    if (clashResult) {
      return {
        ...clashResult,
        meetingDraft: clashResult.meetingDraft
          ? { ...clashResult.meetingDraft, returnToSummary: true }
          : clashResult.meetingDraft,
      };
    }
    return buildSummary(draft, langDe, now, ctx.timeZone ?? DEFAULT_TZ);
  }
  if (draft.date && draft.start && draft.step !== "conflict") {
    const clashResult = checkStartClash(draft, ctx, now, langDe);
    if (clashResult) return clashResult;
  }
  const step = nextMissingStep(draft);
  if (step === "date") return askDate(draft, langDe);
  if (step === "time") {
    return askTime(draft, ctx, now, langDe, constraintFromPartOfDay(draft.partOfDay));
  }
  if (step === "conflict") {
    const ev = ctx.events.find((e) => e.sourceEventId === draft.conflictEventId);
    if (ev) return askConflict(draft, ev, langDe, now, ctx.timeZone ?? DEFAULT_TZ, ctx);
    return askTime(
      { ...draft, start: undefined, conflictEventId: undefined },
      ctx,
      now,
      langDe,
      constraintFromPartOfDay(draft.partOfDay),
    );
  }
  if (step === "title") return askSubject(draft, ctx, langDe);
  if (step === "who") return askWho(draft, ctx, langDe);
  if (step === "agenda") return askAgenda(draft, langDe);
  return buildSummary(draft, langDe, now, ctx.timeZone ?? DEFAULT_TZ);
}

function stampLog(text: string, result: MeetingFlowResult, draft: MeetingDraft | null | undefined) {
  logIntentRoute({
    userText: text,
    tool: result.toolUsed ?? "create_meeting",
    args: {
      date: draft?.date,
      start: draft?.start && draft.date ? `${draft.date}T${draft.start}` : draft?.start,
      title: draft?.title,
      step: draft?.step,
    },
    source: "clarify",
  });
}

export interface ConfirmStepEdit {
  durationMinutes?: number;
  start?: string;
  date?: string;
  title?: string;
  agenda?: string;
  attendees?: MeetingDraftAttendee[];
  blockForSelf?: boolean;
}

/** Single-field edits typed at the summary step. Returns null when nothing was recognised. */
export function parseConfirmStepEdit(
  text: string,
  draft: MeetingDraft,
  now: Date,
  tz: string,
  ctx: AssistantContext,
): ConfirmStepEdit | null {
  const lower = normalizeIntentText(text);
  const edit: ConfirmStepEdit = {};
  const dur = parseDurationMinutes(lower);
  if (dur !== undefined && dur !== draft.durationMinutes) edit.durationMinutes = dur;
  const clock = resolveClockFromText(lower, now, tz, draft.date);
  if (clock && clock !== draft.start) edit.start = clock;
  const title = text
    .trim()
    .match(
      /^(?:rename(?: it)?(?: to)?|call it|title:?|titel:?|nenn(?:e)? (?:es|das)|umbenennen (?:in|zu))\s+(.{2,120})$/i,
    );
  if (title) edit.title = title[1]!.trim();
  const agenda = text.trim().match(/^(?:agenda:?|notes?:?)\s*(.{1,200})$/i);
  if (agenda) edit.agenda = agenda[1]!.trim();
  if (
    /\b(today|tomorrow|heute|morgen|übermorgen|monday|tuesday|wednesday|thursday|friday|montag|dienstag|mittwoch|donnerstag|freitag|\d{4}-\d{2}-\d{2})\b/.test(
      lower,
    ) ||
    /\b(next week|nächste woche)\b/.test(lower)
  ) {
    const x = extractFromUtterance(text, now, tz, ctx);
    if (x.date && x.date !== draft.date) edit.date = x.date;
  }
  if (/\b(add|füg|füge|with|mit)\b/.test(lower) && !title) {
    const x = extractFromUtterance(
      /\b(with|mit)\b/.test(lower)
        ? text
        : `with ${text.replace(/^(add|füge?)\s+/i, "")}`,
      now,
      tz,
      ctx,
    );
    if (x.attendees?.length) {
      edit.attendees = x.attendees;
      edit.blockForSelf = false;
    }
  }
  return Object.keys(edit).length ? edit : null;
}

/**
 * Patch the draft in place (never clear start/date unless she changed them),
 * re-run the clash check on the NEW range, and re-render the summary.
 * Never calls askTime for a duration-only edit.
 */
export function applyConfirmStepEdit(
  draft: MeetingDraft,
  edit: ConfirmStepEdit,
  ctx: AssistantContext,
  now: Date,
  langDe: boolean,
): MeetingFlowResult {
  const tz = ctx.timeZone ?? DEFAULT_TZ;
  const before = {
    durationMinutes: draft.durationMinutes,
    start: draft.start,
    date: draft.date,
  };
  const next: MeetingDraft = {
    ...draft,
    ...(edit.durationMinutes !== undefined ? { durationMinutes: edit.durationMinutes } : {}),
    ...(edit.start ? { start: edit.start } : {}),
    ...(edit.date ? { date: edit.date } : {}),
    ...(edit.title ? { title: edit.title } : {}),
    ...(edit.agenda ? { agenda: edit.agenda } : {}),
    ...(edit.attendees ? { attendees: edit.attendees, blockForSelf: false } : {}),
    ...(edit.blockForSelf === true ? { blockForSelf: true, attendees: [] } : {}),
    status: "summary",
    step: "summary",
    returnToSummary: true,
    editBackup: before,
    keepBoth: false,
  };
  const timeChanged =
    edit.durationMinutes !== undefined || edit.start !== undefined || edit.date !== undefined;
  if (timeChanged && next.date && next.start) {
    const clash = checkStartClash(next, ctx, now, langDe);
    if (clash) {
      if (clash.meetingDraft?.step === "conflict") {
        return relabelEditClash(clash, next, langDe, tz);
      }
      return clash;
    }
  }
  const range = slotRangeIso(
    next.date!,
    next.start!,
    next.durationMinutes ?? DEFAULT_DURATION,
    tz,
  );
  const endLabel = formatTimeInTz(range.end, tz);
  const note = timeChanged
    ? langDe
      ? `Aktualisiert — ${next.start}–${endLabel} ist frei.`
      : `Updated — ${next.start}–${endLabel} is free.`
    : langDe
      ? "Aktualisiert."
      : "Updated.";
  const summary = buildSummary(
    { ...next, returnToSummary: false, editBackup: undefined },
    langDe,
    now,
    tz,
  );
  return {
    ...summary,
    message: { ...summary.message, text: `${note}\n\n${summary.message.text}` },
    meetingDraft: { ...summary.meetingDraft!, editBackup: undefined },
  };
}

function relabelEditClash(
  clash: MeetingFlowResult,
  draft: MeetingDraft,
  langDe: boolean,
  tz: string,
): MeetingFlowResult {
  const d = clash.meetingDraft!;
  const dur = draft.durationMinutes ?? DEFAULT_DURATION;
  const prev = draft.editBackup?.durationMinutes;
  const durChanged = prev !== undefined && prev !== dur;
  const options: ClarifyOption[] = [
    { label: langDe ? "Beide behalten" : "Keep both", value: "keep_both" },
    { label: langDe ? "Andere Zeit" : "Pick another time", value: "choose_another_time" },
    ...(durChanged
      ? [
          {
            label: langDe
              ? `Bei ${formatDurationLabel(prev!)} bleiben`
              : `Keep ${formatDurationLabel(prev!)}`,
            value: "keep_previous",
          },
        ]
      : []),
  ];
  const free = (d.offeredSlots ?? []).join(", ");
  const endLabel = formatTimeInTz(
    slotRangeIso(draft.date!, draft.start!, dur, tz).end,
    tz,
  );
  const text = langDe
    ? `„${d.conflictTitle}“ überschneidet sich mit ${draft.start}–${endLabel}.${free ? ` Freie ${formatDurationLabel(dur)}-Zeiten: ${free}.` : ""}\n\nWas soll ich tun?`
    : `“${d.conflictTitle}” overlaps ${draft.start}–${endLabel}.${free ? ` Free ${formatDurationLabel(dur)} slots: ${free}.` : ""}\n\nWhat should I do?`;
  return {
    ...clash,
    message: { ...clash.message, text, clarifyOptions: options },
    meetingDraft: {
      ...d,
      returnToSummary: true,
      editBackup: draft.editBackup,
      durationMinutes: dur,
      start: draft.start,
      date: draft.date,
    },
  };
}

/** Start or continue the guided meeting flow. */
export function runMeetingFlow(
  userText: string,
  ctx: AssistantContext,
  existing?: MeetingDraft | null,
): MeetingFlowResult {
  const text = userText.trim();
  const now = ctx.now ?? new Date();
  const tz = ctx.timeZone ?? DEFAULT_TZ;
  const langDe = de(text);
  const lower = normalizeIntentText(text);

  if (isMeetingFlowCancel(text) && existing && existing.status !== "confirmed") {
    const result: MeetingFlowResult = {
      message: {
        role: "assistant",
        text: langDe ? "Alles klar — Meeting-Entwurf verworfen." : "Okay — meeting draft cleared.",
      },
      actionCards: [],
      toolUsed: "create_meeting",
      viaAgent: "scheduler",
      routeSource: "orchestrator",
      meetingDraft: null,
    };
    stampLog(text, result, null);
    return result;
  }

  // New booking request (chip / “set a meeting with…”) always starts over.
  // Slot-duration refinements (“need a slot for 1 hour”) keep the open draft.
  const restartFresh =
    !existing ||
    existing.status === "cancelled" ||
    existing.status === "confirmed" ||
    isBareMeetingPrompt(text) ||
    (isMeetingBookingIntent(text) && !isSlotDurationAsk(text));

  let draft: MeetingDraft =
    !restartFresh && existing && (existing.status === "collecting" || existing.status === "summary")
      ? { ...existing, attendees: [...(existing.attendees ?? [])] }
      : emptyDraft();

  // Fresh booking utterance — merge extracted slots
  if (restartFresh) {
    const extracted = extractFromUtterance(text, now, tz, ctx);
    let date = extracted.date;
    // After a plan/briefing, “need a slot for 1 hour” defaults to lastDate or today.
    if (!date && isSlotDurationAsk(text)) {
      const lastDate = ctx.focus?.lastDate;
      if (lastDate && /^\d{4}-\d{2}-\d{2}$/.test(lastDate) && !isPastCalendarDay(lastDate, now, tz)) {
        date = lastDate;
      } else {
        date = localDateInTz(now, tz);
      }
    }
    draft = emptyDraft({
      ...extracted,
      date,
      attendees: extracted.attendees ?? [],
      durationMinutes: extracted.durationMinutes ?? DEFAULT_DURATION,
      partOfDay: extracted.partOfDay,
      offeredSlots: undefined,
    });
  } else {
    // Answer to current step
    const step = draft.step;

    if (step === "summary") {
      if (/^(confirm|yes|ok|okay|bestätigen|passt|ja)[.!?]*$/i.test(lower) || lower === "confirm") {
        const result = confirmCreate(draft, langDe, now, tz);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      if (
        /^(change|ändern|edit|bearbeiten)[.!?]*$/i.test(lower) ||
        lower === "change" ||
        /^(change it|change that|änder das|aendere das|ändere das)[.!?]*$/i.test(lower)
      ) {
        const result = askChangeMenu(draft, langDe);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      // Single-field edit at confirm — keep start/date unless she changed them; never askTime for duration-only.
      const edit = parseConfirmStepEdit(text, draft, now, tz, ctx);
      if (edit) {
        const result = applyConfirmStepEdit(draft, edit, ctx, now, langDe);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      const result = askChangeMenu(draft, langDe);
      stampLog(text, result, result.meetingDraft);
      return result;
    }

    if (step === "change") {
      if (/change_datetime|date\s*&\s*time|datum/i.test(lower)) {
        draft = {
          ...draft,
          returnToSummary: true,
          changeField: "datetime",
          start: undefined,
          step: "date",
        };
        const result = askDate(draft, langDe);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      if (/change_attendees|attendees|teilnehmer/i.test(lower)) {
        draft = { ...draft, returnToSummary: true, changeField: "attendees", step: "who" };
        const result = askWho(draft, ctx, langDe);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      if (/change_title|titel|^title$/i.test(lower)) {
        draft = { ...draft, returnToSummary: true, changeField: "title", step: "title" };
        const result = askSubject(draft, ctx, langDe);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      if (/change_agenda|agenda/i.test(lower)) {
        draft = { ...draft, returnToSummary: true, changeField: "agenda", step: "agenda" };
        const result = askAgenda(draft, langDe);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      if (/change_duration|dauer|duration/i.test(lower)) {
        const result = askDuration(draft, langDe);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      if (/change_location|location|ort|link/i.test(lower)) {
        draft = { ...draft, returnToSummary: true, changeField: "location", step: "change" };
        const result: MeetingFlowResult = {
          message: {
            role: "assistant",
            text: langDe ? "Ort oder Video-Link?" : "Location or video link?",
            clarifyOptions: [{ label: langDe ? "Überspringen" : "Skip", value: "skip" }],
          },
          actionCards: [],
          toolUsed: "ask_clarification",
          viaAgent: "scheduler",
          routeSource: "orchestrator",
          meetingDraft: draft,
        };
        stampLog(text, result, draft);
        return result;
      }
      // Editing a field while on change step (duration chips / title text)
      if (draft.changeField === "duration") {
        const durMins = parseDurationMinutes(text);
        if (durMins != null) {
          draft.durationMinutes = durMins;
          const result = buildSummary(draft, langDe, now, tz);
          stampLog(text, result, result.meetingDraft);
          return result;
        }
      }
      if (draft.changeField === "title") {
        if (/^(skip|überspringen)/i.test(lower)) {
          // Keep existing subject when changing from summary.
          const result = buildSummary(draft, langDe, now, tz);
          stampLog(text, result, result.meetingDraft);
          return result;
        }
        const nextTitle = text.trim().slice(0, 120);
        if (!nextTitle) {
          const result = askSubject(draft, ctx, langDe);
          stampLog(text, result, result.meetingDraft);
          return result;
        }
        draft.title = nextTitle;
        const result = buildSummary(draft, langDe, now, tz);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      if (draft.changeField === "agenda") {
        if (!/^(skip|überspringen)/i.test(lower)) {
          draft.agenda = text.trim().slice(0, 200);
        }
        const result = buildSummary(draft, langDe, now, tz);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      if (draft.changeField === "location") {
        if (!/^(skip|überspringen)/i.test(lower)) {
          if (/^https?:\/\//i.test(text.trim())) draft.videoLink = text.trim();
          else draft.location = text.trim().slice(0, 120);
        }
        const result = buildSummary(draft, langDe, now, tz);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
    }

    if (step === "conflict") {
      if (/cancel_existing|cancel existing|absagen|bestehenden/i.test(lower)) {
        const target = ctx.events.find((e) => e.sourceEventId === draft.conflictEventId);
        const cards: ActionCard[] = [];
        if (target) {
          cards.push({
            type: "update_event",
            title: langDe ? `„${target.title}“ absagen` : `Cancel “${target.title}”`,
            summary: langDe
              ? "Absage vorschlagen — Approve zum Bestätigen."
              : "Propose cancelling this event — Approve to confirm.",
            payload: {
              eventId: target.sourceEventId,
              cancel: true,
              title: target.title,
            },
            status: "proposed",
            sources: [target.sourceEventId],
            viaAgent: "scheduler",
          });
        }
        draft = {
          ...draft,
          conflictEventId: undefined,
          conflictTitle: undefined,
          keepBoth: true,
          step: "who",
        };
        const cont = advance(draft, ctx, now, langDe);
        const result: MeetingFlowResult = {
          ...cont,
          actionCards: [...cards, ...(cont.actionCards ?? [])],
          message: {
            ...cont.message,
            text: [
              langDe
                ? `Absage für „${target?.title ?? "Termin"}“ vorbereitet — Approve nötig.`
                : `Prepared cancelling “${target?.title ?? "the event"}” — Approve required.`,
              cont.message.text,
            ].join("\n\n"),
          },
        };
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      if (/keep_previous|bei \d+.*bleiben|keep \d+/i.test(lower) && draft.editBackup) {
        draft = {
          ...draft,
          ...draft.editBackup,
          conflictEventId: undefined,
          conflictTitle: undefined,
          keepBoth: false,
          editBackup: undefined,
          status: "summary",
          step: "summary",
        };
        const result = buildSummary(draft, langDe, now, tz);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      if (/choose_another|andere zeit|another time|pick another time/i.test(lower)) {
        draft = {
          ...draft,
          start: undefined,
          conflictEventId: undefined,
          conflictTitle: undefined,
          keepBoth: false,
          step: "time",
          returnToSummary: draft.returnToSummary || Boolean(draft.editBackup),
        };
        const result = askTime(
          draft,
          ctx,
          now,
          langDe,
          constraintFromPartOfDay(draft.partOfDay),
        );
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      if (/keep_both|beide|keep both/i.test(lower)) {
        draft = {
          ...draft,
          keepBoth: true,
          conflictEventId: undefined,
          conflictTitle: undefined,
        };
        if (draft.returnToSummary || draft.editBackup) {
          draft.status = "summary";
          draft.step = "summary";
          draft.editBackup = undefined;
          const result = buildSummary(draft, langDe, now, tz);
          stampLog(text, result, result.meetingDraft);
          return result;
        }
        draft.step = "who";
        const result = advance(draft, ctx, now, langDe);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      // Chip values / slot pick while in conflict → treat as new time
      const picked = resolveClockFromText(lower, now, tz, draft.date);
      if (picked || draft.offeredSlots?.includes(text.trim())) {
        draft.start = picked ?? text.trim();
        draft.conflictEventId = undefined;
        draft.keepBoth = false;
        if (draft.returnToSummary || draft.editBackup) {
          draft.editBackup = undefined;
          const result = advance({ ...draft, returnToSummary: true }, ctx, now, langDe);
          stampLog(text, result, result.meetingDraft);
          return result;
        }
        const result = advance(draft, ctx, now, langDe);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
    }

    if (step === "date" || (!draft.date && /today|tomorrow|heute|morgen|pick a date|\d{4}-\d{2}-\d{2}/i.test(lower))) {
      if (/pick a date|datum wählen/i.test(lower)) {
        const result: MeetingFlowResult = {
          message: {
            role: "assistant",
            text: langDe
              ? "Welches Datum? (z. B. Freitag oder 2026-12-05)"
              : "Which date? (e.g. Friday or 2026-12-05)",
          },
          actionCards: [],
          toolUsed: "ask_clarification",
          viaAgent: "scheduler",
          routeSource: "orchestrator",
          meetingDraft: draft,
        };
        stampLog(text, result, draft);
        return result;
      }
      if (/^\d{4}-\d{2}-\d{2}/.test(lower)) {
        draft.date = lower.slice(0, 10);
      } else {
        draft.date = resolveMeetingDateIso(meetingDateFromText(lower), now, tz);
      }
      if (draft.returnToSummary) {
        draft.start = undefined;
        const result = askTime(
          draft,
          ctx,
          now,
          langDe,
          constraintFromPartOfDay(draft.partOfDay),
        );
        stampLog(text, result, result.meetingDraft);
        return result;
      }
    } else if (step === "time") {
      const constraint = parseSlotConstraint(text, draft.offeredSlots);
      const isOtherTimeChip = /^(other time|andere zeit)$/i.test(lower.trim());
      const wantsRefine =
        Boolean(constraint.partOfDay) ||
        Boolean(constraint.earliest) ||
        Boolean(constraint.exclude?.length) ||
        isOtherTimeChip;
      // Prefer daypart / after-N / other-time refine over treating “ab 15 Uhr” as a clock pick.
      if (wantsRefine) {
        const prev = [...(draft.offeredSlots ?? [])];
        if (isOtherTimeChip || /other time|andere zeit|another time|sonst wann/i.test(lower)) {
          // Chip value must always exclude every start already shown — even if the list was empty.
          constraint.exclude = [...new Set([...(constraint.exclude ?? []), ...prev])];
          if (!constraint.earliest && prev.length) {
            const last = prev[prev.length - 1]!;
            const [hh, mm] = last.split(":").map(Number);
            let m = (mm ?? 0) + 15;
            let h = hh ?? 0;
            if (m >= 60) {
              m -= 60;
              h += 1;
            }
            if (h < 21) {
              constraint.earliest = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
            }
          }
        }
        const result = askTime(draft, ctx, now, langDe, constraint);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      const picked = resolveClockFromText(lower, now, tz, draft.date);
      if (picked) {
        draft.start = picked;
      } else if (draft.offeredSlots?.some((s) => s === text.trim() || lower.includes(s.toLowerCase()))) {
        const hit = draft.offeredSlots.find((s) => lower.includes(s.toLowerCase()) || text.trim() === s);
        if (hit) draft.start = hit;
      } else {
        const extracted = extractFromUtterance(text, now, tz, ctx);
        if (extracted.start) draft.start = extracted.start;
      }
    } else if (step === "who") {
      if (/block for myself|nur für mich|just me|skip|überspringen/i.test(lower)) {
        draft.blockForSelf = true;
        draft.attendees = [];
      } else {
        const extracted = extractFromUtterance(
          /\bwith\b|\bmit\b/i.test(lower) ? text : `with ${text}`,
          now,
          tz,
          ctx,
        );
        if (extracted.attendees?.length) {
          draft.attendees = extracted.attendees;
          draft.blockForSelf = false;
          const email = extracted.attendees[0]?.email;
          if (email && draft.date && draft.start) {
            const avail = checkAttendeeAvailabilityLocal({
              events: ctx.events,
              email,
              date: draft.date,
              start: draft.start,
              durationMinutes: draft.durationMinutes,
              tz,
            });
            if (avail.available === "no" && avail.commonFreeStarts?.length) {
              draft.start = undefined;
              draft.offeredSlots = avail.commonFreeStarts;
              draft.attendeeAvailabilityNote = avail.note;
              const options = avail.commonFreeStarts.map((t) => ({ label: t, value: t }));
              const result: MeetingFlowResult = {
                message: {
                  role: "assistant",
                  text: langDe
                    ? `${avail.note ?? "Belegt."} ${avail.commonFreeStarts.join(", ")} — welche Zeit?`
                    : `${avail.note ?? "Busy then."} ${avail.commonFreeStarts.join(", ")} — which time?`,
                  clarifyOptions: options,
                },
                actionCards: [],
                toolUsed: "check_attendee_availability",
                viaAgent: "scheduler",
                routeSource: "orchestrator",
                meetingDraft: { ...draft, step: "time", askedSteps: [...draft.askedSteps, "who"] },
              };
              stampLog(text, result, result.meetingDraft);
              return result;
            }
            if (avail.available === "unknown") {
              draft.attendeeAvailabilityNote = avail.note;
            }
          }
        } else if (!/skip|überspringen/i.test(lower)) {
          draft.attendees = [resolvePerson(text.replace(/^with\s+/i, "").trim(), ctx)];
          draft.blockForSelf = false;
        } else {
          draft.blockForSelf = true;
        }
      }
      if (!draft.askedSteps.includes("who")) draft.askedSteps = [...draft.askedSteps, "who"];
      if (draft.returnToSummary) {
        const result = buildSummary(draft, langDe, now, tz);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
    } else if (step === "title") {
      if (/^(skip|überspringen|no|nein)[.!?]*$/i.test(lower)) {
        if (draft.returnToSummary && draft.title?.trim()) {
          const result = buildSummary(draft, langDe, now, tz);
          stampLog(text, result, result.meetingDraft);
          return result;
        }
        // Subject is required — ask again.
        const result = askSubject(draft, ctx, langDe);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      const nextTitle = text.trim().slice(0, 120);
      if (!nextTitle) {
        const result = askSubject(draft, ctx, langDe);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
      draft.title = nextTitle;
      if (!draft.askedSteps.includes("title")) draft.askedSteps = [...draft.askedSteps, "title"];
      if (draft.returnToSummary) {
        const result = buildSummary(draft, langDe, now, tz);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
    } else if (step === "agenda") {
      if (!/^(skip|überspringen|no|nein)[.!?]*$/i.test(lower)) {
        draft.agenda = text.trim().slice(0, 200);
      }
      if (!draft.askedSteps.includes("agenda")) draft.askedSteps = [...draft.askedSteps, "agenda"];
      if (draft.returnToSummary) {
        const result = buildSummary(draft, langDe, now, tz);
        stampLog(text, result, result.meetingDraft);
        return result;
      }
    } else {
      // Multi-slot answer while collecting
      const extracted = extractFromUtterance(text, now, tz, ctx);
      if (extracted.date) draft.date = extracted.date;
      if (extracted.start) draft.start = extracted.start;
      if (extracted.durationMinutes) draft.durationMinutes = extracted.durationMinutes;
      if (extracted.blockForSelf) {
        draft.blockForSelf = true;
        draft.attendees = [];
      } else if (extracted.attendees?.length) {
        draft.attendees = extracted.attendees;
        draft.blockForSelf = false;
      }
      if (extracted.title) draft.title = extracted.title;
      if (extracted.agenda) draft.agenda = extracted.agenda;
    }
  }

  // If who was answered via multi-extract on start, mark asked
  if (draft.blockForSelf || draft.attendees.length) {
    if (!draft.askedSteps.includes("who")) draft.askedSteps = [...draft.askedSteps, "who"];
  }
  if (draft.title?.trim() && !draft.askedSteps.includes("title")) {
    draft.askedSteps = [...draft.askedSteps, "title"];
  }
  if (draft.agenda?.trim() && !draft.askedSteps.includes("agenda")) {
    draft.askedSteps = [...draft.askedSteps, "agenda"];
  }

  const result = advance(draft, ctx, now, langDe);
  stampLog(text, result, result.meetingDraft);
  return result;
}

/** True when focus is mid booking and the utterance is an answer (not a new topic). */
export function shouldContinueMeetingFlow(
  text: string,
  draft: MeetingDraft | null | undefined,
): boolean {
  if (!draft || (draft.status !== "collecting" && draft.status !== "summary")) return false;
  if (isMeetingFlowCancel(text)) return true;
  // Bare / full new booking → start over (caller passes null draft).
  // Slot-duration asks refine an open draft (confirm-step / time) — keep going.
  if (isBareMeetingPrompt(text)) return false;
  if (isMeetingBookingIntent(text) && !isSlotDurationAsk(text)) return false;
  // Clear topic switch → leave flow
  if (isMeetingTopicSwitch(text)) return false;
  return true;
}
