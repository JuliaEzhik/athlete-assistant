import { isDraftRefineRequest } from "../draftReply.ts";
import { wantsNextMeetingBrief } from "../nextMeetingBrief.ts";
import {
  addDaysToIsoDate,
  DEFAULT_TZ,
  localDateInTz,
  nextWeekdayIso,
  previousWeekdayIso,
} from "../time.ts";
import { trackReplyQuery, wantsTrackReply } from "../trackReply.ts";
import { parseComposeSlots, wantsComposeEmail } from "../composeEmail.ts";
import { isAskingAboutEmailContent } from "./contextRoute.ts";
import type { ToolName } from "./registry.ts";

export interface RegexRoute {
  tool: ToolName;
  args: Record<string, unknown>;
}

/** Normalize casual typos before intent checks. */
export function normalizeIntentText(userText: string): string {
  return userText
    .trim()
    .toLowerCase()
    .replace(/tmorrow/g, "tomorrow")
    .replace(/tomorow/g, "tomorrow")
    .replace(/tommorow/g, "tomorrow")
    .replace(/tommorrow/g, "tomorrow")
    .replace(/’/g, "'");
}

const WEEKDAY =
  "monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag";

/** Day token for daily_briefing from casual phrasing (today/tomorrow only; weekdays via parseBriefingDateArg). */
export function briefingDateFromText(lower: string): "today" | "tomorrow" {
  if (/\btomorrow\b|\bmorgen\b/i.test(lower)) return "tomorrow";
  return "today";
}

/**
 * Booking / creating a calendar event — never a day-plan briefing.
 * Shared by briefing exclusions and follow-up guards.
 */
const WORD_NUM: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  ein: 1,
  eine: 1,
  einer: 1,
  einen: 1,
  zwei: 2,
  drei: 3,
};

/**
 * Parse meeting duration from EN/DE.
 * “1 hour”, “one hour”, “1h”, “1,5 h”, “eine Stunde”, “anderthalb Stunden”,
 * “90 Minuten”, “half an hour”, “duration 90”, “dauer 2” (≤8 → hours).
 */
export function parseDurationMinutes(raw: string): number | undefined {
  const t = normalizeIntentText(raw).replace(/(\d),(\d)/g, "$1.$2");
  let n: number | undefined;
  if (/\b(half an hour|halbe stunde|halbe std)\b/.test(t)) n = 30;
  else if (/\banderthalb\s*(stunden?|std)\b/.test(t)) n = 90;
  else {
    const hrs = t.match(/(\d{1,2}(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours|std|stunde|stunden)\b/);
    const word = t.match(
      /\b(a|an|one|two|three|ein|eine|einer|einen|zwei|drei)\s+(?:hours?|stunden?|stunde)\b/,
    );
    const mins = t.match(/(\d{1,3})\s*(?:min|mins|minute|minutes|minuten)\b/);
    const bare = t.match(
      /\b(?:duration|dauer|länge|laenge)\s*(?:of|von|auf|to|:)?\s*(\d{1,3})\b(?!\s*[:.]\d)/,
    );
    if (hrs) n = Math.round(Number(hrs[1]) * 60);
    else if (word) n = WORD_NUM[word[1]!]! * 60;
    else if (mins) n = Number(mins[1]);
    else if (bare) n = Number(bare[1]) <= 8 ? Number(bare[1]) * 60 : Number(bare[1]);
  }
  return n !== undefined && n >= 5 && n <= 480 ? n : undefined;
}

/** Human duration label: `45 min` / `1 h` / `1 h 30 min`. */
export function formatDurationLabel(min: number): string {
  if (min < 60) return `${min} min`;
  if (min % 60 === 0) return `${min / 60} h`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** “Need a slot for 1 hour” / “Termin für eine Stunde” — booking without saying “meeting”. */
export function isSlotDurationAsk(text: string): boolean {
  const t = normalizeIntentText(text);
  if (!t) return false;
  const hasSlotOrTermin =
    /\b(slot|spots?|termin|termine|fenster|zeitfenster|window)\b/i.test(t) ||
    /\b(need|find|book|brauche|suche|brauch)\b.{0,48}\b(slot|termin|fenster|window)\b/i.test(t);
  return hasSlotOrTermin && parseDurationMinutes(t) != null;
}

export function isScheduleMeetingIntent(text: string): boolean {
  const t = normalizeIntentText(text);
  return (
    /\b((schedule|plan|book|set(\s+up)?|add)\s+(a\s+)?(meeting|call|event|termin)|schedule\s+coffee|meeting\s+with|meet\s+with|termin\s+mit|termin\s+für|termin vereinbaren|wanna\s+schedule|want\s+to\s+schedule)\b/i.test(
      t,
    ) ||
    /\b(termin|meeting).{0,40}\b(anlegen|eintragen|machen|planen|vereinbaren)\b/i.test(t) ||
    /\b(anlegen|eintragen|planen|vereinbaren)\b.{0,40}\b(termin|meeting)\b/i.test(t) ||
    // Slot + duration (e.g. “need a slot for 1 hour”) — not bare “find a slot” alone
    isSlotDurationAsk(t)
  );
}

/** Resolve a meeting day token to YYYY-MM-DD (Europe/Berlin). */
export function resolveMeetingDateIso(token: string, now: Date, tz = DEFAULT_TZ): string {
  const t = normalizeIntentText(token);
  if (t === "today" || t === "heute") return localDateInTz(now, tz);
  if (t === "tomorrow" || t === "morgen") return addDaysToIsoDate(localDateInTz(now, tz), 1);
  if (t === "next week" || t === "nächste woche" || t === "naechste woche") {
    return addDaysToIsoDate(localDateInTz(now, tz), 7);
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  const map: Record<string, number> = {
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
  const want = map[t];
  if (want === undefined) return addDaysToIsoDate(localDateInTz(now, tz), 1);
  return nextWeekdayIso(now, want, tz);
}

/** Resolve the day token for slot/meeting booking (defaults tomorrow if none). */
export function meetingDateFromText(lower: string): string {
  const t = normalizeIntentText(lower);
  if (/\btoday\b|\bheute\b/i.test(t)) return "today";
  if (/\btomorrow\b|\bmorgen\b/i.test(t)) return "tomorrow";
  if (/\bnext week\b|\bnächste woche\b/i.test(t)) return "next week";
  if (/\bwed\b|\bwednesday\b|\bmittwoch\b/i.test(t)) return "wednesday";
  if (/\btue\b|\btuesday\b|\bdienstag\b/i.test(t)) return "tuesday";
  if (/\bmon\b|\bmonday\b|\bmontag\b/i.test(t)) return "monday";
  if (/\bthu\b|\bthursday\b|\bdonnerstag\b/i.test(t)) return "thursday";
  if (/\bfri\b|\bfriday\b|\bfreitag\b/i.test(t)) return "friday";
  if (/\bsat\b|\bsaturday\b|\bsamstag\b/i.test(t)) return "saturday";
  if (/\bsun\b|\bsunday\b|\bsonntag\b/i.test(t)) return "sunday";
  // Booking with no day → today (soon), not next week
  return "today";
}

function isBriefingExcluded(lower: string): boolean {
  if (/\bremind(er| me)?\b|\berinner/i.test(lower)) return true;
  if (/\bwhat's up with\b|\bwhats up with\b/i.test(lower)) return true;
  // Next-meeting brief — not today's day plan
  if (
    /\b(what should i know|what'?s next|whats next|was steht als nächstes|nächste[rsn]? termin|nächste[rsn]? meeting)\b/i.test(
      lower,
    )
  ) {
    return true;
  }
  // Free-slot hunts (EN/DE) — leave for scheduler
  if (
    /\b(free|open|available|frei(?:e(?:[rn])?)?|gap|zeit(?:en)?)\b/i.test(lower) &&
    /\b(slot|spots?|spot|time|window|termine?|termini|afternoon|nachmittag|wed|wednesday|mittwoch)\b/i.test(
      lower,
    )
  ) {
    return true;
  }
  if (/\b(wann hab ich zeit|find .{0,40}(slot|spot|time)|availability|nachmittags zeit)\b/i.test(lower)) {
    return true;
  }
  // “need a slot for 1 hour” / “Termin für eine Stunde”
  if (isSlotDurationAsk(lower)) return true;
  if (
    /\b(slot|termin|fenster)\b/i.test(lower) &&
    parseDurationMinutes(lower) != null
  ) {
    return true;
  }
  if (/\b(draft|reply|track reply|follow.?up|search (mail|email))\b/i.test(lower)) return true;
  if (isScheduleMeetingIntent(lower)) return true;
  if (/\b(move .{0,40}(call|meeting)|reschedule|verschieb)\b/i.test(lower)) return true;
  return false;
}

/**
 * Day-plan / agenda asks — require plan/agenda sense; bare “today” / “what's up” alone are not enough.
 */
export function wantsDailyBriefing(lower: string): boolean {
  const text = normalizeIntentText(lower);
  if (isBriefingExcluded(text)) return false;

  // Explicit urgency / briefing asks (still OK with “today”)
  if (
    /\b(urgent|briefing|priorit(?:y|ies)?|wichtig|heute wichtig|what's urgent|whats urgent)\b/i.test(
      text,
    )
  ) {
    return true;
  }

  const hasDay =
    /\b(tomorrow|today|tonight|morgen|heute|next week|nächste woche)\b/i.test(text) ||
    new RegExp(`\\b(${WEEKDAY})\\b`, "i").test(text);

  const hasPlanSense =
    /\b(plan|plans|agenda|schedule|calendar|appointments?|meetings?|termine|terminplan|programm|day|lined up|walk me through|how's my day|how is my day|what's on|whats on|what do i have|what i have|what have i|was steht|was hab ich|wie sieht)\b/i.test(
      text,
    );

  // “what i have tomorrow”, “anything tomorrow?”, “what's on Friday?”, “tell me about tomorrow”
  if (hasDay && hasPlanSense) return true;
  if (hasDay && /\b(have|has|got|having|anything|doing|happening|going on|look like|up to)\b/i.test(text)) {
    return true;
  }
  if (hasDay && /\b(tell me about|show me|walk me through|wie sieht)\b/i.test(text)) return true;
  if (
    hasDay &&
    (/\?/.test(text) ||
      /\b(what|whats|what's|which|any|tell|show|give|can you|could you|please|how|wie|was)\b/i.test(text)) &&
    hasPlanSense
  ) {
    return true;
  }

  if (
    /\b(my plan|the plan|plan for|day plan|agenda|what's on|whats on|what do i have|what i have|what have i|schedule for|terminplan|was steht|was hab ich|walk me through)\b/i.test(
      text,
    )
  ) {
    return true;
  }

  return false;
}

/**
 * Offline intent fallback when the LLM call fails.
 * Prefer the LLM path in production — this is a safety net only.
 */
/** Resolve recap from/to (Europe/Berlin). Defaults to yesterday. */
export function resolveRecapArgs(
  lower: string,
  now: Date = new Date(),
  tz = DEFAULT_TZ,
): { from: string; to?: string } {
  const today = localDateInTz(now, tz);
  const yesterday = addDaysToIsoDate(today, -1);

  if (/\b(last week|letzte woche|last 7 days|letzten 7)\b/i.test(lower)) {
    return { from: addDaysToIsoDate(today, -7), to: yesterday };
  }

  if (/\byesterday\b|\bgestern\b/.test(lower)) {
    return { from: yesterday };
  }

  const weekdays: Array<[RegExp, number]> = [
    [/\b(sunday|sun|sonntag)\b/, 0],
    [/\b(monday|mon|montag)\b/, 1],
    [/\b(tuesday|tue|dienstag)\b/, 2],
    [/\b(wednesday|wed|mittwoch)\b/, 3],
    [/\b(thursday|thu|donnerstag)\b/, 4],
    [/\b(friday|fri|freitag)\b/, 5],
    [/\b(saturday|sat|samstag)\b/, 6],
  ];
  for (const [re, dow] of weekdays) {
    if (re.test(lower)) {
      return { from: previousWeekdayIso(now, dow, tz) };
    }
  }

  return { from: yesterday };
}

export function regexRouteIntent(
  userText: string,
  opts?: { contextRef?: string; now?: Date },
): RegexRoute {
  const text = userText.trim();
  const lower = normalizeIntentText(text);
  const now = opts?.now ?? new Date();

  if (
    /^(thanks|thank you|thx|cool|nice|ok|okay|great|perfect|danke|dankeschön|super)[!?.]*$/i.test(
      lower,
    )
  ) {
    return { tool: "general_chat", args: { replyHint: "thanks" } };
  }

  // Track reply BEFORE contextRef “reply” draft heuristic (word “reply” is in the phrase)
  if (wantsTrackReply(text) || wantsTrackReply(lower)) {
    return {
      tool: "track_reply",
      args: {
        messageId: opts?.contextRef,
        query: trackReplyQuery(text),
      },
    };
  }

  // New compose (not a thread reply) before draft_reply steals “write … email”
  if (wantsComposeEmail(text) || wantsComposeEmail(lower)) {
    const slots = parseComposeSlots(text);
    return {
      tool: "compose_email",
      args: {
        ...(slots.recipientHint ? { to: slots.recipientHint } : {}),
        ...(slots.intent ? { intent: slots.intent } : {}),
      },
    };
  }

  // Priority / ordinal follow-ups about the last briefing or email list
  if (
    /\b(most important|more important|priorit|welche mail|wichtigst|am wichtigsten|what's the priority|whats the priority)\b/i.test(
      lower,
    ) ||
    (/\b(important|wichtig)\b/i.test(lower) && /\b(email|mail|mails|emails|thread)\b/i.test(lower)) ||
    /^(and |und )?(the |die |der )?(first|second|third|1st|2nd|3rd|erste|zweite|dritte)\b/i.test(
      lower,
    ) ||
    /\b(and the second|und die zweite|the second one|die zweite)\b/i.test(lower)
  ) {
    const ordMatch = lower.match(
      /\b(first|1st|erste[rn]?|second|2nd|zweite[rn]?|third|3rd|dritte[rn]?)\b/i,
    );
    let ordinal: number | undefined;
    if (ordMatch) {
      const w = ordMatch[1]!.toLowerCase();
      if (/first|1st|erst/.test(w)) ordinal = 1;
      else if (/second|2nd|zweit/.test(w)) ordinal = 2;
      else if (/third|3rd|dritt/.test(w)) ordinal = 3;
    }
    // "reply to the first" is a write — draft_reply (handler resolves id from lastResult)
    if (/\b(reply|respond|answer|draft|antworte|antwort)\b/i.test(lower) && ordinal) {
      return { tool: "draft_reply", args: { intent: text } };
    }
    return {
      tool: "prioritize_emails",
      args: ordinal ? { ordinal, focus: "emails" } : { focus: "emails" },
    };
  }

  // Waiting / needs-you inbox (not greeting — “which emails…” must not match hi)
  if (
    /\b(waiting on me|owing a reply|haven'?t answered|threads? i haven|emails? (are )?waiting|needs? (me|you)|unanswered)\b/i.test(
      lower,
    )
  ) {
    return { tool: "search_email", args: { query: "needs_you" } };
  }

  if (
    /^(hi|hello|hey|hallo|moin)\b/.test(lower) ||
    /\bwho are you\b/.test(lower) ||
    /\byour name\b/.test(lower) ||
    /\bhallo iselle\b/.test(lower)
  ) {
    return { tool: "general_chat", args: { replyHint: "greeting" } };
  }

  // Contact lookup (after “who are you” so that doesn’t match)
  const contactWho = lower.match(/\b(?:who is|who's|wer ist)\s+(.+?)\s*\??$/i);
  const contactFind = lower.match(
    /\b(?:find contact(?: for)?|lookup|look up|kontakt(?:daten)?(?: (?:von|für))?|contact for)\s+(.+)$/i,
  );
  if (contactWho?.[1] || contactFind?.[1]) {
    const q = (contactWho?.[1] ?? contactFind?.[1] ?? "").replace(/[?.!]+$/, "").trim();
    // Don’t steal free-slot / mail phrasing (“who is free…”, “who is waiting…”)
    if (
      q &&
      !/^(you|iselle|that|this|it)$/i.test(q) &&
      !/\b(free|slot|spot|waiting|owing|email|mail)\b/i.test(q)
    ) {
      return { tool: "find_contact", args: { query: q } };
    }
  }

  // One-word noise without day → chat
  if (/^(slot|spot|time|termin)\??$/.test(lower)) {
    return { tool: "general_chat", args: { replyHint: text.slice(0, 120) } };
  }

  // Show / explain original email text before draft heuristics
  if (isAskingAboutEmailContent(lower, { hasFocusedEmail: Boolean(opts?.contextRef) })) {
    return {
      tool: "read_email",
      args: {
        messageId: opts?.contextRef,
        query: undefined,
      },
    };
  }

  // Topic Ask / pinned email: infer draft + natural tone tweaks from context.
  // Never steal “track reply …” (handled above).
  if (
    opts?.contextRef &&
    !wantsTrackReply(text) &&
    (isDraftRefineRequest(text) ||
      /\b(reply|respond|accept|draft)\b/i.test(lower) ||
      (/^(yes|ok|okay|please|do it)\b/i.test(lower) && lower.length < 24))
  ) {
    return {
      tool: "draft_reply",
      args: {
        messageId: opts.contextRef,
        intent: text,
      },
    };
  }

  // Catch-up / deadlines / "did I miss" → recap (before conflicts & briefing)
  const RECAP_CUES =
    /\b(miss|missed|catch me up|recap|what happened|anything important|open (deadlines?|tasks?|items?)|deadlines?|due|overdue|verpasst|zusammenfassung|fristen?|fällig(e|en)?|offen(e|en)? (fristen|aufgaben))\b/i;
  if (RECAP_CUES.test(lower) || /\bwas war\b.{0,40}\blos\b/i.test(lower) || /\bhab ich .{0,20}verpasst\b/i.test(lower)) {
    const args = resolveRecapArgs(lower, now) as Record<string, unknown>;
    if (/\bdeadline|frist|fällig|due\b/i.test(lower)) args.focus = "deadlines";
    return { tool: "recap", args };
  }

  if (
    /\b(conflict|conflicts|overlap|overlaps|double[- ]?book(?:ing|ed)?|kollision|konflikte?|clashes?|clash|doppelt gebucht|kollidiert|kollidieren)\b/i.test(
      lower,
    ) ||
    /überschneid/i.test(lower) ||
    (/calendar|termin|schedule/i.test(lower) && /clash|collide|same time|gleichzeitig/i.test(lower))
  ) {
    return {
      tool: "list_conflicts",
      args: {
        range: /\btoday\b|\bheute\b/i.test(lower)
          ? "today"
          : /\bweek\b|\bwoche\b/i.test(lower)
            ? "week"
            : "all",
      },
    };
  }

  if (wantsDailyBriefing(lower)) {
    return { tool: "daily_briefing", args: { date: briefingDateFromText(lower) } };
  }

  // "reply to him/her" without a name → clarify which message (handler builds options)
  if (/^(reply to him|reply to her|reply to them|antworte (ihm|ihr|denen))\b/i.test(lower)) {
    return {
      tool: "draft_reply",
      args: {
        messageId: opts?.contextRef,
        intent: text,
      },
    };
  }

  // Draft / reply asks → mail specialist intake (compose_email already handled above)
  if (
    /\b(draft|write).{0,40}\b(reply|antwort)\b/i.test(lower) ||
    /\b(email|mail|reply|antwort).{0,20}\b(draft|schreiben|entwurf)\b/i.test(lower) ||
    /\b(draft a reply|reply to|antwort(en)? (auf|an)|entwurf)\b/i.test(lower) ||
    /\bcan you (write|draft)\b/i.test(lower) ||
    /\b(write|draft).{0,20}\bdraft of (an? )?(email|mail)\b/i.test(lower) ||
    /\b(tell|sag)\s+\S+.{0,40}\b(i'?m in|yes|zu)\b/i.test(lower) ||
    /\breply to .{0,40}(saying|that)\b/i.test(lower) ||
    /\bantworte\s+\S+/i.test(lower) ||
    (/\b(draft|write).{0,40}\b(email|mail|einladung|invite)\b/i.test(lower) &&
      /\b(reply|antwort|this email|that email|diese mail|draft)\b/i.test(lower))
  ) {
    const fromRaw =
      lower.match(/\b(?:from|von|by)\s+([a-z0-9._@+-]+(?:\s+[a-z0-9._@+-]+)?)/i)?.[1] ??
      lower.match(/\b(?:to|für|reply(?:ing)?\s+to)\s+([a-z0-9._@+-]+(?:\s+[a-z0-9._@+-]+)?)/i)?.[1] ??
      lower.match(/\ban\s+(?!email\b|mail\b|reply\b)([a-z0-9._@+-]+(?:\s+[a-z0-9._@+-]+)?)/i)?.[1] ??
      lower.match(/\b(?:tell|sag|antworte)\s+([a-z0-9._@+-]+)/i)?.[1];
    const from =
      fromRaw && !/^(email|mail|reply|a|an|the|for|of|him|her|them|ihm|ihr|denen|kurz)$/i.test(fromRaw)
        ? fromRaw
        : undefined;
    const topic = lower.match(/\b(?:about|re|bezüglich|wegen)\s+(.+)$/i)?.[1]?.trim();
    const shortTone = /\b(kurz|short|brief)\b/i.test(lower);
    return {
      tool: "draft_reply",
      args: {
        messageId: opts?.contextRef,
        fromHint: from,
        topic,
        query: from || topic || undefined,
        intent: shortTone ? `${text} (short)` : text,
      },
    };
  }

  const hasDayHint =
    /\b(tomorrow|today|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tue|mon|wed|thu|fri|afternoon|morning|evening|next week|arvo|morgen|heute|mittwoch|nachmittag)\b/i.test(
      lower,
    );

  const slotWithDuration = isSlotDurationAsk(lower);
  const wantsSlots =
    slotWithDuration ||
    /\b(free\s*(slots?|spots?|times?)|open\s*(slots?|spots?)|availability|find .{0,40}(slot|spot|time)|gap|frei(?:e(?:[rn])?)?\s*(termine?|zeit(?:en)?|slot|spot)|termini|wann hab ich zeit|nachmittags zeit)\b/i.test(
      lower,
    ) ||
    (/\b(free|open|available|any|frei(?:e(?:[rn])?)?|gap)\b/i.test(lower) &&
      /\b(spot|slot|time|window|termine?|zeit(?:en)?|afternoon|nachmittag)\b/i.test(lower) &&
      hasDayHint) ||
    (/\b(spot|slot)s?\b/i.test(lower) && hasDayHint) ||
    (/\b(wed|wednesday|mittwoch)\b/i.test(lower) &&
      /\b(free|gap|zeit|afternoon|nachmittag|after lunch)\b/i.test(lower));

  if (wantsSlots) {
    const date = /\btomorrow\b|\bmorgen\b/i.test(lower)
      ? "tomorrow"
      : /\btoday\b|\bheute\b/i.test(lower)
        ? "today"
        : /\bwed\b|\bwednesday\b|\bmittwoch\b/i.test(lower)
          ? "wednesday"
          : /\btue\b|\btuesday\b|\bdienstag\b/i.test(lower)
            ? "tuesday"
            : /\bnext week\b/i.test(lower)
              ? "next week"
              : slotWithDuration
                ? "today"
                : "tomorrow";
    const partOfDay = /\barvo\b|\bafternoon\b|\bnachmittag\b|\bafter lunch\b/i.test(lower)
      ? "afternoon"
      : /\bmorning\b/i.test(lower)
        ? "morning"
        : /\bevening\b/i.test(lower)
          ? "evening"
          : undefined;
    const durMins = parseDurationMinutes(lower);
    return {
      tool: "find_free_slots",
      args: {
        date,
        durationMinutes: durMins,
        partOfDay,
      },
    };
  }

  const wantsMeeting =
    isScheduleMeetingIntent(lower) ||
    /\b(coffee with|meet with|meeting with|wanna schedule|want to schedule|termin .+ machen|termin mit|set up a .{0,20}call)\b/i.test(
      lower,
    ) ||
    (/\b(meeting|call|coffee|termin)\b/i.test(lower) &&
      hasDayHint &&
      /\b(schedule|plan|book|set|add|anlegen|planen)\b/i.test(lower));

  if (wantsMeeting) {
    const durMins = parseDurationMinutes(lower);
    const called = lower.match(/\b(?:called|titled|namens?|namens|heißt|heisst)\s+["']?([^"'.,!?]+)/i);
    const hasTitle =
      Boolean(called?.[1]?.trim()) ||
      /coffee|sync|call with|meeting with|mit manager|with anna/i.test(lower);
    const hasClock = /\b([01]?\d|2[0-3])[:.][0-5]\d\b/.test(lower);
    const date = meetingDateFromText(lower);
    // Missing time (or title) → free slots on the named day (never default next week when today said)
    if (!hasClock || !hasTitle) {
      return {
        tool: "find_free_slots",
        args: {
          date,
          durationMinutes: durMins,
          partOfDay: /\bafternoon\b|\barvo\b|\bnachmittag\b/i.test(lower)
            ? "afternoon"
            : /\bmorning\b|\bvormittag\b/i.test(lower)
              ? "morning"
              : undefined,
          attendee: /manager/i.test(lower) ? "manager" : /anna/i.test(lower) ? "Anna" : undefined,
        },
      };
    }
    const title =
      called?.[1]?.trim() ||
      (/coffee/i.test(lower)
        ? "Coffee"
        : /sync/i.test(lower)
          ? "Sync"
          : text.slice(0, 80));
    const clock = lower.match(/\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/);
    const hhmm = clock ? `${clock[1]!.padStart(2, "0")}:${clock[2]}` : undefined;
    const dateIso = resolveMeetingDateIso(date, now);
    return {
      tool: "create_meeting",
      args: {
        title,
        start: hhmm ? `${dateIso}T${hhmm}` : `${dateIso}`,
        durationMinutes: durMins ?? 30,
        attendees: /manager/i.test(lower) ? "manager" : /anna/i.test(lower) ? "Anna" : undefined,
      },
    };
  }

  if (
    /\bremind(er| me)?\b|\bset a reminder\b|\berinner(e)?\s*mich\b|\berinnerung\b|\bdon'?t let me forget\b/i.test(
      lower,
    )
  ) {
    return {
      tool: "set_reminder",
      args: {
        text,
        when: /\btomorrow\b|\bmorgen\b/i.test(lower) ? "tomorrow" : "soon",
      },
    };
  }

  // Next / named meeting prep before brand search (and before daily_briefing steals “was steht als nächstes”)
  if (wantsNextMeetingBrief(text) || wantsNextMeetingBrief(lower)) {
    return { tool: "prep_next_meeting", args: {} };
  }
  if (/\b(prep(?: me)? for|brief(?:ing)?(?: me)? for|meeting brief)\b/i.test(lower)) {
    const named = lower.match(
      /\b(?:prep(?: me)? for|brief(?:ing)?(?: me)? for|meeting brief(?: for)?)\s+(?:the\s+)?(.+?)(?:\s+interview)?\s*$/i,
    );
    const hint = named?.[1]?.trim();
    if (hint && !/^my next meeting$|^mein nächste/i.test(hint)) {
      return { tool: "prep_next_meeting", args: { titleHint: hint.slice(0, 80) } };
    }
    return { tool: "prep_next_meeting", args: {} };
  }

  // Word boundaries — don’t let “camp” match inside “campaign”.
  if (
    /\b(federation|camp|nominier|nike|apex(?:wear)?|hydro|interview|media|sagte|contract)\b/i.test(
      lower,
    )
  ) {
    const q =
      lower.match(
        /\b(federation|camp|nominier|nike|apex(?:wear)?|hydro|interview|media|contract)\b/i,
      )?.[0] ?? text;
    return { tool: "search_email", args: { query: q } };
  }

  // "search X" / bare brand queries
  if (/^search\s+\S+/i.test(lower)) {
    return { tool: "search_email", args: { query: text.replace(/^search\s+/i, "") } };
  }

  // Move / reschedule without a clear event → move_meeting (handler asks which)
  if (
    /\b(move|reschedule|verschieb(?:en)?|verschiebe)\b/i.test(lower) &&
    !/\b(remind|draft|brief)\b/i.test(lower)
  ) {
    const monday = /\b(monday|montag)\b/i.test(lower);
    return {
      tool: "move_meeting",
      args: {
        newTime: monday ? undefined : undefined,
        titleHint: undefined,
      },
    };
  }

  // Cancel focused event (write → confirm via move/update card path in handler later)
  if (/^(cancel that|cancel it|absagen|sag ab)\b/i.test(lower)) {
    return {
      tool: "move_meeting",
      args: { eventId: opts?.contextRef, titleHint: "cancel" },
    };
  }

  // Explicit capability help
  if (/\b(what can you do|was kannst du|help me\b|capabilities)\b/i.test(lower) || /^help\??$/i.test(lower)) {
    return { tool: "general_chat", args: { replyHint: "help" } };
  }

  // Soft “hmm” → clarify with context options (not help menu)
  if (/^(hmm|hm+|äh+|eh+)\s*[?.!]*$/i.test(lower)) {
    return { tool: "general_chat", args: { replyHint: "hmm" } };
  }

  // Book with named person, date unknown → free slots with attendee (intake asks rest)
  if (
    /\b(book|schedule|termin).{0,40}\b(with|mit)\s+([a-zäöü]+)/i.test(lower) ||
    /\b(book something with|termin mit)\s+([a-zäöü]+)/i.test(lower)
  ) {
    const who =
      lower.match(/\b(?:with|mit)\s+([a-zäöü][a-zäöü\-']+)/i)?.[1] ??
      lower.match(/\banna\b/i)?.[0];
    return {
      tool: "find_free_slots",
      args: {
        date: /\btomorrow\b|\bmorgen\b/i.test(lower) ? "tomorrow" : "tomorrow",
        attendee: who ? who[0]!.toUpperCase() + who.slice(1) : "Anna",
        durationMinutes: undefined,
      },
    };
  }

  return { tool: "general_chat", args: { replyHint: text.slice(0, 120) } };
}
