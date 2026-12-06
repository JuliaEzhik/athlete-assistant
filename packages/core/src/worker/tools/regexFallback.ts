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

/** Levenshtein distance (small strings only). */
function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 0; i < a.length; i++) {
    let prev = i + 1;
    for (let j = 0; j < b.length; j++) {
      const cur =
        a[i] === b[j] ? row[j]! : 1 + Math.min(row[j]!, prev, row[j + 1]!);
      row[j] = prev;
      prev = cur;
    }
    row[b.length] = prev;
  }
  return row[b.length]!;
}

const TYPO_TARGETS = [
  "today",
  "tomorrow",
  "tonight",
  "conflicts",
  "conflict",
  "calendar",
  "meeting",
  "termin",
  "morgen",
  "heute",
  "woche",
  "erinnerung",
  "erinnerungen",
  "reminder",
  "reminders",
  "physio",
  "weekend",
] as const;

/** Never rewrite these — “monday”↔“today”, “welche”↔“woche” are Levenshtein-2. */
const TYPO_SAFE = new Set([
  ...TYPO_TARGETS,
  "every",
  "jeden",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "montag",
  "dienstag",
  "mittwoch",
  "donnerstag",
  "freitag",
  "samstag",
  "sonntag",
  "remind",
  "email",
  "emails",
  "mails",
  "mail",
  "slot",
  "slots",
  "free",
  "busy",
  "week",
  "cheers",
  "thanks",
  "danke",
  "passt",
  "perfekt",
  "welche",
  "welcher",
  "welches",
  "brauchen",
  "braucht",
  "liegt",
  "steht",
  "zeige",
  "zeig",
  "meine",
  "meinen",
  "meinem",
  "kalender",
  "nachmittag",
  "vormittag",
  "abend",
  "about",
  "what",
  "when",
  "where",
  "which",
  "with",
  "write",
  "that",
  "this",
  "then",
  "than",
  "from",
  "have",
  "make",
  "more",
  "most",
  "next",
  "left",
  "looking",
  "prepare",
  "please",
  "after",
  "before",
  "there",
  "their",
  "anything",
  "something",
  "clashes",
  "clash",
  "absolutely",
  "answer",
  "friday",
]);

/** Fix key-word typos within Levenshtein ≤ 2 (word tokens ≥ 4 chars). */
function correctTypos(lower: string): string {
  return lower
    .split(/(\s+)/)
    .map((tok) => {
      if (!/^[a-zäöüß]{4,}$/i.test(tok)) return tok;
      if (TYPO_SAFE.has(tok)) return tok;
      let best: string | null = null;
      let bestDist = 3;
      for (const t of TYPO_TARGETS) {
        if (Math.abs(t.length - tok.length) > 2) continue;
        const d = levenshtein(tok, t);
        if (d > 0 && d <= 2 && d < bestDist) {
          bestDist = d;
          best = t;
        }
      }
      return best ?? tok;
    })
    .join("");
}

/** Normalize casual typos before intent checks. */
export function normalizeIntentText(userText: string): string {
  const base = userText
    .trim()
    .toLowerCase()
    .replace(/tmorrow/g, "tomorrow")
    .replace(/tomorow/g, "tomorrow")
    .replace(/tommorow/g, "tomorrow")
    .replace(/tommorrow/g, "tomorrow")
    .replace(/tday\b/g, "today")
    .replace(/\bwat\b/g, "what")
    .replace(/\bwats\b/g, "whats")
    .replace(/conflcts?/g, "conflicts")
    .replace(/calender/g, "calendar")
    .replace(/’/g, "'");
  return correctTypos(base);
}

/** Strip a leading greeting (+ optional Iselle) so the rest can be routed. */
export function stripGreetingPrefix(userText: string): string {
  const stripped = userText
    .trim()
    .replace(
      /^(?:hi|hello|hey|hallo|moin|servus|guten\s+(?:morgen|tag|abend)|good\s+(?:morning|evening|afternoon))(?:\s+iselle)?\s*[,!.:]+\s*/i,
      "",
    )
    .replace(
      /^(?:hi|hello|hey|hallo|moin|servus|guten\s+(?:morgen|tag|abend)|good\s+(?:morning|evening|afternoon))(?:\s+iselle)?\s+/i,
      "",
    )
    .trim();
  return stripped;
}

/** True when the whole utterance is only a greeting (+ optional name). */
export function isGreetingOnly(userText: string): boolean {
  const t = userText.trim();
  if (!t) return false;
  return /^(?:hi|hello|hey|hallo|moin|servus|guten\s+(?:morgen|tag|abend)|good\s+(?:morning|evening|afternoon))(?:\s+iselle)?\s*[!?.]*$/i.test(
    t,
  );
}

/** Emoji-only / reaction turns — never subject search. */
export function isEmojiOnly(userText: string): boolean {
  const t = userText.trim();
  if (!t || t.length > 12) return false;
  // Strip common emoji + ZWJ / variation selectors; leftover must be empty or punctuation
  const without = t
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, "")
    .replace(/[\s!?.]+/g, "");
  return without.length === 0 && /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(t);
}

export function emojiReplyHint(userText: string): "thanks" | "clarify" {
  if (/[👍👌✅🙏]/u.test(userText)) return "thanks";
  return "clarify";
}

const WEEKDAY =
  "monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag";

/** Day token for daily_briefing from casual phrasing (today/tomorrow/weekend/week; weekdays via parseBriefingDateArg). */
export function briefingDateFromText(
  lower: string,
): "today" | "tomorrow" | "weekend" | "week" {
  const t = normalizeIntentText(lower);
  if (/\b(this\s+)?weekend\b|\bam\s+wochenende\b|\bwochenende\b/i.test(t)) return "weekend";
  if (
    /\b(my week|this week|diese woche|calendar for this week|what does my week|zeig .{0,20}woche)\b/i.test(
      t,
    )
  ) {
    return "week";
  }
  if (/\btomorrow\b|\bmorgen\b/i.test(t)) return "tomorrow";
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
    // "45 min", "45-minute", "45-minütiges", "45 minütigen"
    const mins = t.match(
      /(\d{1,3})\s*[-]?\s*(?:min|mins|minute|minutes|minuten|minütig\w*|minuetig\w*)\b/,
    );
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
  // Duration / soft modifiers between verb and noun: "book a 45 minute call", "schedule a quick sync"
  const enModifier =
    "(?:\\d+[\\s-]?(?:min|mins|minute|minutes|hour|hours|h)|quick|short|30-minute|30\\s*min(?:ute)?s?)";
  return (
    new RegExp(
      String.raw`\b(?:book|set(?:\s+up)?|schedule|plan|add|arrange)\s+(?:an?\s+)?(?:${enModifier}\s+)?(?:call|meeting|sync|catch-?up|event|termin)\b`,
      "i",
    ).test(t) ||
    /\b(schedule\s+coffee|meeting\s+with|meet\s+with|termin\s+mit|termin\s+für|termin vereinbaren|wanna\s+schedule|want\s+to\s+schedule)\b/i.test(
      t,
    ) ||
    // DE: "ein 45-minütiges Meeting / einen Call … buchen/planen"
    /\b(?:ein(?:en|em|e)?\s+)?(?:\d+[\s-]?minütig\w*\s+)?(?:meeting|call|sync|termin|treffen|catch-?up)\b.{0,80}\b(?:buch(?:e|en)?|plan(?:e|en)?|anleg(?:e|en)?|eintrag(?:e|en)?|vereinbar(?:e|en)?)\b/i.test(
      t,
    ) ||
    /\b(?:buch(?:e|en)?|plan(?:e|en)?|anleg(?:e|en)?|eintrag(?:e|en)?|vereinbar(?:e|en)?)\b.{0,80}\b(?:ein(?:en|em|e)?\s+)?(?:\d+[\s-]?minütig\w*\s+)?(?:meeting|call|sync|termin|treffen)\b/i.test(
      t,
    ) ||
    /\b(termin|meeting).{0,40}\b(anlegen|eintragen|machen|planen|vereinbaren|buchen)\b/i.test(t) ||
    /\b(anlegen|eintragen|planen|vereinbaren|buchen)\b.{0,40}\b(termin|meeting|call)\b/i.test(t) ||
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
  // Compound DE: "donnerstagnachmittag", "freitagvormittag"
  if (/\bwed(?:nesday)?\b|\bmittwoch(?:vormittag|nachmittag|abend)?\b/i.test(t)) return "wednesday";
  if (/\btue(?:sday)?\b|\bdienstag(?:vormittag|nachmittag|abend)?\b/i.test(t)) return "tuesday";
  if (/\bmon(?:day)?\b|\bmontag(?:vormittag|nachmittag|abend)?\b/i.test(t)) return "monday";
  if (/\bthu(?:rsday)?\b|\bdonnerstag(?:vormittag|nachmittag|abend)?\b/i.test(t)) return "thursday";
  if (/\bfri(?:day)?\b|\bfreitag(?:vormittag|nachmittag|abend)?\b/i.test(t)) return "friday";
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
  // Cancel / rename a named meeting — not a day-plan briefing
  if (
    (isCancelEventPhrase(lower) || /\b(rename|umbenennen|nenn)\b/i.test(lower)) &&
    /\b(meeting|call|termin|event|physio|squad|apex|camp)\b/i.test(lower)
  ) {
    return true;
  }
  return false;
}

/** Lightweight event shape for offline title/attendee matching in the regex router. */
export type RegexEventHint = {
  title: string;
  attendees?: string[];
  start?: string;
};

const EVENT_LOOKUP_CUES =
  /\b(call|meeting|termin|event|physio|squad|apex(?:wear)?|hydro|camp|interview|medical|committee)\b/i;

/** EN cancel / DE absagen / “sag … ab”. */
export function isCancelEventPhrase(text: string): boolean {
  const t = text.toLowerCase();
  return (
    /\b(cancel|absagen)\b/i.test(t) ||
    /\bsag\b[\s\S]{0,80}\bab\b/i.test(t) ||
    /\bsag ab\b/i.test(t)
  );
}

/** Best title fragments from utterance + optional ctx.events (call/meeting/physio/squad…). */
export function extractEventTitleHint(
  lower: string,
  events?: RegexEventHint[],
): string | undefined {
  const scored: Array<{ title: string; score: number }> = [];
  if (events?.length) {
    for (const e of events) {
      const title = (e.title ?? "").trim();
      if (!title) continue;
      const tLower = title.toLowerCase();
      let score = 0;
      for (const token of tLower.split(/[^a-z0-9äöüß]+/).filter((w) => w.length >= 3)) {
        if (token === "the" || token === "with" || token === "and" || token === "und") continue;
        if (lower.includes(token)) score += token.length >= 5 ? 4 : 2;
      }
      for (const a of e.attendees ?? []) {
        const local = a.split("@")[0]?.toLowerCase() ?? "";
        const parts = local.split(/[._-]/).filter((p) => p.length >= 3);
        for (const p of parts) {
          if (lower.includes(p)) score += 3;
        }
        if (lower.includes(local) && local.length >= 3) score += 2;
      }
      if (score > 0) scored.push({ title, score });
    }
    scored.sort((a, b) => b.score - a.score);
    if (scored[0] && scored[0].score >= 2) {
      // Prefer a short distinctive fragment from the best title
      const best = scored[0].title;
      const frag =
        best.match(/\b(apexwear|physio|squad|hydro|nike|medical|selection|camp)\b/i)?.[0] ??
        best.split(/[—–-]/)[0]?.trim() ??
        best;
      return frag.slice(0, 80);
    }
  }

  const named =
    lower.match(
      /\b(?:the\s+)?((?:apex(?:wear)?|physio|squad|hydro(?:fuel)?|nike|federation|medical|selection|camp)(?:\s+(?:call|meeting|termin|check|committee))?)/i,
    )?.[1] ??
    lower.match(
      /\b(?:rename|cancel|move|reschedule|verschieb(?:en|e)?|absagen|umbenennen)\s+(?:the\s+)?(.+?)(?:\s+on\s+|\s+am\s+|\s+to\s+|\s+auf\s+|\s+to\b|$)/i,
    )?.[1];
  if (named) {
    return named
      .replace(/\b(on|am|to|auf|the|den|die|das)\b.*$/i, "")
      .replace(/\b(call|meeting|termin)\b/i, (m) => m)
      .trim()
      .slice(0, 80) || undefined;
  }
  if (EVENT_LOOKUP_CUES.test(lower)) {
    return (
      lower.match(EVENT_LOOKUP_CUES)?.[0]?.replace(/\btermin\b/i, "meeting") ?? undefined
    );
  }
  return undefined;
}

function extractRenameTitle(text: string): string | undefined {
  const m = text.match(
    /\b(?:rename|umbenennen|nenn(?:e)?)\s+(?:the\s+)?(?:.+?)\s+(?:to|in|zu|als)\s+["']?(.+?)["']?\s*$/i,
  );
  return m?.[1]?.replace(/[?.!]+$/, "").trim().slice(0, 120);
}

/** Parse reminder when + clean text (strip remind me to / erinnere mich an). */
export function parseReminderSlots(
  raw: string,
  now: Date,
  tz = DEFAULT_TZ,
): { text: string; when: string } {
  const lower = normalizeIntentText(raw);
  let text = raw.trim();

  // Strip lead-ins
  text = text
    .replace(
      /^(?:please\s+)?(?:remind\s+me(?:\s+to)?|set\s+a\s+reminder(?:\s*:)?|don'?t\s+let\s+me\s+forget(?:\s+to)?)\s*/i,
      "",
    )
    .replace(
      /^(?:erinner(?:e)?\s*mich(?:\s+(?:bitte|daran|an))?|erinnerung(?:\s*:)?)\s*/i,
      "",
    )
    .replace(/^an\s+/i, "")
    .trim();

  // Recurrence: every Monday / jeden Montag / täglich / weekly
  const every =
    lower.match(
      /\b(?:every|jeden|jede|jedes)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i,
    ) ??
    lower.match(/\b(täglich|taeglich|daily|weekly|wöchentlich|woechentlich)\b/i);
  let recurrence: string | undefined;
  if (every) {
    const day = every[1]?.toLowerCase();
    if (!day || /täglich|taeglich|daily/i.test(day)) recurrence = "Every day";
    else if (/weekly|wöchentlich|woechentlich/i.test(day)) recurrence = "Weekly";
    else {
      const en: Record<string, string> = {
        monday: "Monday",
        montag: "Monday",
        tuesday: "Tuesday",
        dienstag: "Tuesday",
        wednesday: "Wednesday",
        mittwoch: "Wednesday",
        thursday: "Thursday",
        donnerstag: "Thursday",
        friday: "Friday",
        freitag: "Friday",
        saturday: "Saturday",
        samstag: "Saturday",
        sunday: "Sunday",
        sonntag: "Sunday",
      };
      recurrence = `Every ${en[day] ?? day}`;
    }
  }

  // Time: at 10 / um 9 / 10:00 / 18 Uhr
  const timeMatch =
    lower.match(/\b(?:at|um)\s+([01]?\d|2[0-3])(?::([0-5]\d))?\s*(?:uhr|am|pm)?\b/i) ||
    lower.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/) ||
    lower.match(/\b([01]?\d|2[0-3])\s*uhr\b/i);
  let hh = 9;
  let mm = 0;
  let hasTime = false;
  if (timeMatch) {
    hasTime = true;
    hh = Number(timeMatch[1]);
    mm = timeMatch[2] ? Number(timeMatch[2]) : 0;
    const ap = (timeMatch[3] ?? "").toLowerCase();
    if (ap === "pm" && hh < 12) hh += 12;
    if (ap === "am" && hh === 12) hh = 0;
  }

  // Date: tomorrow / weekday / today
  let dateIso: string | undefined;
  if (/\btomorrow\b|\bmorgen\b/i.test(lower)) {
    dateIso = addDaysToIsoDate(localDateInTz(now, tz), 1);
  } else if (/\btoday\b|\bheute\b/i.test(lower)) {
    dateIso = localDateInTz(now, tz);
  } else if (!recurrence) {
    const wd = meetingDateFromText(lower);
    if (wd !== "today" || new RegExp(`\\b(${WEEKDAY})\\b`, "i").test(lower)) {
      dateIso = resolveMeetingDateIso(wd, now, tz);
    }
  }

  // Strip when/recurrence crumbs from the reminder text
  text = text
    .replace(
      /\b(?:every|jeden|jede|jedes)\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/gi,
      "",
    )
    .replace(/\b(?:täglich|taeglich|daily|weekly|wöchentlich|woechentlich)\b/gi, "")
    .replace(/\b(?:tomorrow|today|morgen|heute)\b/gi, "")
    .replace(
      /\b(?:on|am|at|um)\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/gi,
      "",
    )
    .replace(/\b(?:at|um)\s+[01]?\d(?::[0-5]\d)?\s*(?:uhr|am|pm)?\b/gi, "")
    .replace(/\b[01]?\d:[0-5]\d\b/g, "")
    .replace(/\b[01]?\d\s*uhr\b/gi, "")
    .replace(
      /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/gi,
      "",
    )
    .replace(/\b(?:to|an|den|die|das)\b/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, "")
    .trim();

  if (text) {
    text = text.charAt(0).toUpperCase() + text.slice(1);
  } else {
    text = "Reminder";
  }

  const timeLabel = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  let when: string;
  if (recurrence) {
    when = hasTime ? `${recurrence} ${timeLabel}` : recurrence;
  } else if (dateIso) {
    const [y, m, d] = dateIso.split("-").map(Number);
    const label = new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
    when = hasTime || /\btomorrow\b|\bmorgen\b|\btoday\b|\bheute\b/i.test(lower)
      ? `${label} ${timeLabel}`
      : label;
    // Prefer ISO for machine use when we have a concrete stamp
    if (hasTime) when = `${dateIso}T${timeLabel}`;
  } else if (hasTime) {
    when = `${localDateInTz(now, tz)}T${timeLabel}`;
  } else {
    when = "soon";
  }

  return { text, when };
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

  // Day-plan families (EN): what's my day looking like / what's left / prepare me for …
  if (
    /\b(what'?s|what is|how'?s|how does|how is)\b.{0,24}\b(my )?(day|today|tomorrow|tonight|weekend|week)\b.{0,24}\b(look(ing)? like|have|hold|going|lined up)?/i.test(
      text,
    ) ||
    /\bwhat'?s left\b.{0,12}\b(today|tonight)?/i.test(text) ||
    /\bprepare me for\b.{0,20}\b(tomorrow|today|tonight|monday|tuesday|wednesday|thursday|friday|weekend|week)\b/i.test(
      text,
    ) ||
    /\banything (left|on|i should worry)\b.{0,24}\b(today|tonight|this week|this weekend)?/i.test(
      text,
    ) ||
    /\b(show me|walk me through)\b.{0,20}\b(my )?(calendar|day|week|agenda|schedule)\b/i.test(text)
  ) {
    return true;
  }

  // Day-plan families (DE): was liegt/steht … an, zeig mir meine Woche, was ist heute
  if (
    /\bwas (liegt|steht)\b.{0,24}\b(heute|morgen|heute abend|heute noch|(am )?(montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|wochenende))\b.{0,12}\ban\b/i.test(
      text,
    ) ||
    /\bwas (liegt|steht) (heute|morgen).{0,8}an\b/i.test(text) ||
    /\bzeig( mir)?( meine)?(n|m)?\b.{0,16}\b(woche|tag|kalender|termine)\b/i.test(text) ||
    /\bwas ist (heute|morgen|am \w+)\b/i.test(text) ||
    /\bwas hab(?:e)? ich\b.{0,20}\b(heute|morgen|übermorgen|diese woche)\b/i.test(text)
  ) {
    return true;
  }

  // Bare day after a brief is handled by follow-up; still accept bare "tomorrow" / "morgen" as briefing
  if (/^(tomorrow|morgen|today|heute|tonight)\s*[?.!]*$/i.test(text)) return true;

  const hasDay =
    /\b(tomorrow|today|tonight|morgen|heute|weekend|wochenende|next week|nächste woche)\b/i.test(
      text,
    ) || new RegExp(`\\b(${WEEKDAY})\\b`, "i").test(text);

  const hasPlanSense =
    /\b(plan|plans|agenda|schedule|calendar|appointments?|meetings?|termine|terminplan|programm|day|lined up|walk me through|how's my day|how is my day|what's on|whats on|what do i have|what i have|what have i|was steht|was liegt|was hab(?:e)? ich|was ist|wie sieht|my week|this week|diese woche|looking like)\b/i.test(
      text,
    );

  // “what i have tomorrow”, “anything tomorrow?”, “what's on Friday?”, “tell me about tomorrow”
  if (hasDay && hasPlanSense) return true;
  if (hasDay && /\b(have|has|got|having|anything|doing|happening|going on|look like|up to|left)\b/i.test(text)) {
    return true;
  }
  if (hasDay && /\b(tell me about|show me|walk me through|wie sieht|prepare me)\b/i.test(text)) {
    return true;
  }
  if (
    hasDay &&
    (/\?/.test(text) ||
      /\b(what|whats|what's|which|any|tell|show|give|can you|could you|please|how|wie|was)\b/i.test(text)) &&
    hasPlanSense
  ) {
    return true;
  }

  if (
    /\b(my plan|the plan|plan for|day plan|agenda|what's on|whats on|what do i have|what i have|what have i|schedule for|terminplan|was steht|was liegt|was hab(?:e)? ich|was ist morgen|walk me through|my week|this week|diese woche|calendar for|what's on this weekend)\b/i.test(
      text,
    )
  ) {
    return true;
  }

  return false;
}

/** Free-time / availability check (read-only Scheduler). */
export function wantsAvailabilityCheck(text: string): boolean {
  const t = normalizeIntentText(text);
  if (!t) return false;
  // Week free-window overview is daily_briefing with freeWindows mode
  if (/\b(diese woche|this week|my week)\b/i.test(t) && /\b(zeit|free|frei)\b/i.test(t)) {
    return false;
  }
  // Open slot hunts ("wann hab ich zeit morgen") stay find_free_slots
  if (/\b(slots?|spots?|termini|fenster|find .{0,20}free)\b/i.test(t)) return false;
  if (
    /\bwann hab(?:e)? ich .{0,24}zeit\b/i.test(t) &&
    !/\b(um\s+\d|at\s+\d|\d{1,2}:\d{2}|\d\s*uhr|drei|busy)\b/i.test(t)
  ) {
    return false;
  }
  return (
    /\b(am i (free|busy)|when am i free|bin ich .{0,40}(frei|busy)|habe ich zeit)\b/i.test(t) ||
    /\b(am i (free|busy)|bin ich)\b.{0,40}\b(thursday|wednesday|monday|tuesday|friday|saturday|sunday|donnerstag|mittwoch|dienstag|montag|freitag|samstag|sonntag)\b/i.test(
      t,
    ) ||
    // Yes/no with a day + time: "hab ich Donnerstag um drei Zeit?"
    /\bhab(?:e)? ich\b.{0,30}\b(montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|heute|morgen)\b.{0,30}\b(zeit|frei)\b/i.test(
      t,
    ) ||
    (/\b(free|busy|frei)\b.{0,30}\b(\d{1,2}(?::\d{2})?\s*(?:am|pm|uhr)?|drei)\b/i.test(t) &&
      !/\b(slots?|spots?|termini)\b/i.test(t))
  );
}

/** List / cancel reminder asks — before set_reminder. */
export function wantsListReminders(text: string): boolean {
  const t = normalizeIntentText(text);
  return (
    /\b(what|which|show|list|any)\b.{0,24}\breminders?\b/i.test(t) ||
    /\breminders?\b.{0,16}\b(do i have|have i|outstanding|open)\b/i.test(t) ||
    /\b(welche|zeig|meine|hast du)\b.{0,24}\berinnerungen?\b/i.test(t) ||
    /\berinnerungen?\b.{0,16}\b(habe ich|offen|stehen)\b/i.test(t) ||
    /^(reminders?|erinnerungen?)\s*[?.!]*$/i.test(t)
  );
}

export function wantsCancelReminder(text: string): boolean {
  const t = normalizeIntentText(text);
  return (
    /\b(cancel|delete|remove|drop|clear)\b.{0,40}\breminders?\b/i.test(t) ||
    /\b(lösch|loesch|streich|absag|nehm .+ weg|entferne)\b.{0,40}\berinnerung/i.test(t) ||
    /\berinnerung\b.{0,24}\b(löschen|loeschen|streichen|absagen|weg)\b/i.test(t)
  );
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
  opts?: { contextRef?: string; now?: Date; events?: RegexEventHint[] },
): RegexRoute {
  const rawText = userText.trim();
  // Greeting prefix with a request → strip and route the rest
  if (!isGreetingOnly(rawText) && stripGreetingPrefix(rawText) !== rawText) {
    const rest = stripGreetingPrefix(rawText);
    if (rest) return regexRouteIntent(rest, opts);
  }
  const text = rawText;
  const lower = normalizeIntentText(text);
  const now = opts?.now ?? new Date();
  const events = opts?.events;

  // Emoji-only reactions — never draft_reply / subject search
  if (isEmojiOnly(text)) {
    return {
      tool: "general_chat",
      args: { replyHint: emojiReplyHint(text) === "thanks" ? "thanks" : "hmm" },
    };
  }

  if (
    /^(thanks|thank you|thanks a lot|thx|cheers|cool|nice|ok|okay|great|perfect|perfekt|super|top|alles klar|danke|danke dir|vielen dank|dankeschön|passt|passt danke|passt,? danke)[!?.]*$/i.test(
      lower,
    )
  ) {
    return { tool: "general_chat", args: { replyHint: "thanks" } };
  }

  // Help / hmm / soft clarify BEFORE any draft or focus heuristic
  if (
    /\b(what can you do|was kannst du|help me\b|capabilities)\b/i.test(lower) ||
    /^help\??$/i.test(lower)
  ) {
    return { tool: "general_chat", args: { replyHint: "help" } };
  }
  if (/^(hmm|hm+|äh+|eh+|asdf+[a-z]*|do the thing)\s*[?.!]*$/i.test(lower)) {
    return { tool: "general_chat", args: { replyHint: "hmm" } };
  }
  if (
    /^(how are you|how're you|how's it going|wie geht'?s|wie geht es)\s*[?.!]*$/i.test(lower)
  ) {
    return { tool: "general_chat", args: { replyHint: "smalltalk" } };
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

  // Waiting / needs-you inbox BEFORE “welche mail…” priority (brauchen mich ≠ prioritize)
  if (
    /\b(waiting on me|owing a reply|haven'?t answered|threads? i haven|emails? (are )?waiting|needs? (me|you)|unanswered)\b/i.test(
      lower,
    ) ||
    /\b(welche mails? brauchen mich|was wartet auf mich|unbeantwortet)\b/i.test(lower)
  ) {
    return { tool: "search_email", args: { query: "needs_you" } };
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

  // Inbox summary (read-only — never a reply card)
  if (
    /\b(summarize|summary|zusammenfass)\b.{0,40}\b(inbox|mails?|emails?|posteingang)\b/i.test(
      lower,
    ) ||
    /\b(fass|fasse)\b.{0,20}\b(meine\s+)?(mails?|emails?|posteingang)\b.{0,12}\bzusammen\b/i.test(
      lower,
    )
  ) {
    return { tool: "search_email", args: { query: "inbox_summary" } };
  }

  if (
    isGreetingOnly(text) ||
    /\bwho are you\b/.test(lower) ||
    /\byour name\b/.test(lower)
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
  // Skip when the utterance is clearly a multi-intent day/conflict + mail ask
  const multiIntentLong =
    lower.length > 80 &&
    /\b(wednesday|thursday|friday|mittwoch|donnerstag|freitag|day|looks like|steht|clashes?|konflikt)\b/i.test(
      lower,
    ) &&
    /\b(email|mail|e-?mail)\b/i.test(lower);
  if (
    !multiIntentLong &&
    isAskingAboutEmailContent(lower, { hasFocusedEmail: Boolean(opts?.contextRef) })
  ) {
    const qMatch =
      lower.match(
        /\b(?:the\s+)?([a-zäöüß][\wäöüß.-]{2,40})\s+(?:e-?mail|mail|message|thread)\b/i,
      )?.[1] ??
      lower.match(
        /\b(?:e-?mail|mail|message|thread)\s+(?:from\s+|von\s+)?([a-zäöüß][\wäöüß.-]{2,40})\b/i,
      )?.[1];
    const query =
      qMatch &&
      !/^(the|this|that|original|meine|my|eine|an|die|der|das|about|say|said)$/i.test(qMatch)
        ? qMatch
        : undefined;
    return {
      tool: "read_email",
      args: {
        messageId: opts?.contextRef,
        ...(query ? { query } : {}),
      },
    };
  }

  // Sticky focus alone is not enough for draft_reply — need explicit reply words
  // or a clear refine of an already-open draft (style cues only, not short gibberish).
  if (
    opts?.contextRef &&
    !wantsTrackReply(text) &&
    (/\b(reply|respond|antwort|antworte|answer them|accept)\b/i.test(lower) ||
      (isDraftRefineRequest(text) &&
        /\b(make (it|this)|shorter|kürzer|rewrite|rephrase|nicer|softer|formal|concise)\b/i.test(
          lower,
        )))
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
    const hasWeekday = new RegExp(`\\b(${WEEKDAY})\\b`, "i").test(lower);
    const day =
      /\btoday\b|\bheute\b/i.test(lower)
        ? "today"
        : /\btomorrow\b|\bmorgen\b/i.test(lower)
          ? "tomorrow"
          : hasWeekday
            ? meetingDateFromText(lower)
            : undefined;
    const fixMode = /\b(fix|resolve|lösen|loesen|auflösen|aufloesen|how do i fix)\b/i.test(
      lower,
    );
    return {
      tool: "list_conflicts",
      args: {
        range: /\btoday\b|\bheute\b/i.test(lower)
          ? "today"
          : /\bweek\b|\bwoche\b/i.test(lower)
            ? "week"
            : "all",
        ...(day ? { day } : {}),
        ...(fixMode ? { mode: "fix" } : {}),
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
  // Calendar "draft an invite" after free-slot → not draft_reply
  const calendarInvite =
    /\b(draft|schreib).{0,24}\b(invite|einladung)\b/i.test(lower) &&
    /\b(slot|free|availability|termin|meeting|find)\b/i.test(lower);
  if (
    !calendarInvite &&
    (/\b(draft|write).{0,40}\b(reply|antwort)\b/i.test(lower) ||
      /\b(email|mail|reply|antwort).{0,20}\b(draft|schreiben|entwurf)\b/i.test(lower) ||
      /\b(draft a reply|reply to|antwort(en)? (auf|an)|entwurf)\b/i.test(lower) ||
      /\bcan you (write|draft)\b/i.test(lower) ||
      /\b(write|draft).{0,20}\bdraft of (an? )?(email|mail)\b/i.test(lower) ||
      /\b(tell|sag)\s+\S+.{0,40}\b(i'?m in|yes|zu)\b/i.test(lower) ||
      /\breply to .{0,40}(saying|that)\b/i.test(lower) ||
      /\bantworte\s+\S+/i.test(lower) ||
      (/\b(draft|write).{0,40}\b(email|mail)\b/i.test(lower) &&
        /\b(reply|antwort|this email|that email|diese mail|draft)\b/i.test(lower) &&
        !/\binvite|einladung\b/i.test(lower)))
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

  // Weekend Sat+Sun combined
  if (/\b(this\s+)?weekend\b|\bam\s+wochenende\b|\bwochenende\b/i.test(lower) && wantsDailyBriefing(lower)) {
    return { tool: "daily_briefing", args: { date: "weekend" } };
  }

  // Week overview / free windows before free-slot / availability heuristics
  if (
    /\b(my week|this week|diese woche|calendar for this week|what does my week|zeig .{0,20}woche)\b/i.test(
      lower,
    ) ||
    /\bwann hab(?:e)? ich diese woche\b/i.test(lower)
  ) {
    const freeWindows =
      /\b(zeit|free|frei|availability|windows?)\b/i.test(lower) ||
      /\bwann hab(?:e)? ich diese woche\b/i.test(lower);
    return {
      tool: "daily_briefing",
      args: { date: "week", ...(freeWindows ? { mode: "free_windows" } : {}) },
    };
  }

  // “Am I free/busy Thursday 3pm?” / “Hab ich Donnerstag um drei Zeit?” before free-slot search
  if (wantsAvailabilityCheck(text) || wantsAvailabilityCheck(lower)) {
    const dateToken =
      /\btoday\b|\bheute\b/i.test(lower)
        ? "today"
        : /\btomorrow\b|\bmorgen\b/i.test(lower)
          ? "tomorrow"
          : meetingDateFromText(lower);
    const timeMatch =
      lower.match(/\b([01]?\d|2[0-3]):([0-5]\d)\s*(uhr|am|pm)?\b/i) ||
      lower.match(/\b(?:at|um)\s+([01]?\d)(?::([0-5]\d))?\s*(am|pm|uhr)?\b/i) ||
      lower.match(/\b([01]?\d|2[0-3])\s*(uhr)\b/i) ||
      lower.match(/\b(drei|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|eins|zwei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf)\b/i);
    let start: string | undefined;
    if (timeMatch) {
      const wordHour: Record<string, number> = {
        one: 1,
        two: 2,
        three: 3,
        four: 4,
        five: 5,
        six: 6,
        seven: 7,
        eight: 8,
        nine: 9,
        ten: 10,
        eleven: 11,
        twelve: 12,
        eins: 1,
        zwei: 2,
        drei: 3,
        vier: 4,
        fünf: 5,
        sechs: 6,
        sieben: 7,
        acht: 8,
        neun: 9,
        zehn: 10,
        elf: 11,
        zwölf: 12,
      };
      const raw = timeMatch[1]!.toLowerCase();
      let h = wordHour[raw] ?? Number(raw);
      const mm = timeMatch[2] && /^\d+$/.test(timeMatch[2]) ? Number(timeMatch[2]) : 0;
      const ap = (timeMatch[3] ?? "").toLowerCase();
      if (ap === "pm" && h < 12) h += 12;
      if (ap === "am" && h === 12) h = 0;
      // DE "um drei" without am/pm → afternoon if ≤ 7
      if (!ap && wordHour[raw] != null && h > 0 && h < 8) h += 12;
      if (!ap && /\bpm\b|nachmittag|abend/i.test(lower) && h < 12) h += 12;
      start = `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
    }
    // "3pm" / "15 Uhr" without at/um
    if (!start) {
      const pm = lower.match(/\b([01]?\d)\s*(am|pm)\b/i);
      if (pm) {
        let h = Number(pm[1]);
        if (pm[2]!.toLowerCase() === "pm" && h < 12) h += 12;
        if (pm[2]!.toLowerCase() === "am" && h === 12) h = 0;
        start = `${String(h).padStart(2, "0")}:00`;
      }
    }
    return {
      tool: "check_attendee_availability",
      args: {
        email: "self",
        date: dateToken || "today",
        ...(start ? { start, durationMinutes: 30 } : {}),
      },
    };
  }

  const slotWithDuration = isSlotDurationAsk(lower);
  const wantsSlots =
    !wantsAvailabilityCheck(lower) &&
    (slotWithDuration ||
      /\b(free\s*(slots?|spots?|times?)|open\s*(slots?|spots?)|availability|find .{0,40}(slot|spot|time)|gap|frei(?:e(?:[rn])?)?\s*(termine?|zeit(?:en)?|slot|spot)|termini|wann hab ich zeit|nachmittags zeit)\b/i.test(
        lower,
      ) ||
      (/\b(free|open|available|any|frei(?:e(?:[rn])?)?|gap)\b/i.test(lower) &&
        /\b(spot|slot|time|window|termine?|zeit(?:en)?|afternoon|nachmittag)\b/i.test(lower) &&
        hasDayHint) ||
      (/\b(spot|slot)s?\b/i.test(lower) && hasDayHint) ||
      (/\b(wed|wednesday|mittwoch)\b/i.test(lower) &&
        /\b(free|gap|zeit|afternoon|nachmittag|after lunch)\b/i.test(lower)));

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

  // List / cancel reminders BEFORE create (so "cancel the stretch reminder" ≠ new reminder)
  if (wantsListReminders(text) || wantsListReminders(lower)) {
    return { tool: "list_reminders", args: {} };
  }
  if (wantsCancelReminder(text) || wantsCancelReminder(lower)) {
    const hint =
      lower
        .replace(
          /\b(cancel|delete|remove|drop|clear|lösch(?:e|en)?|loesch(?:e|en)?|streich(?:e|en)?|die|the|mein(?:e)?|my)\b/gi,
          " ",
        )
        .replace(/\breminders?\b|\berinnerungen?\b/gi, " ")
        .replace(/\s+/g, " ")
        .trim() || undefined;
    return { tool: "cancel_reminder", args: { ...(hint ? { query: hint } : {}) } };
  }

  if (
    /\bremind(er| me)?\b|\bset a reminder\b|\berinner(e)?\s*mich\b|\berinnerung\b|\bdon'?t let me forget\b/i.test(
      lower,
    )
  ) {
    return { tool: "set_reminder", args: parseReminderSlots(text, now) };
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

  // Calendar event lookup BEFORE brand email search (when is / move / cancel / rename)
  const eventHint = extractEventTitleHint(lower, events);
  const looksLikeEventAsk =
    Boolean(eventHint) ||
    (EVENT_LOOKUP_CUES.test(lower) &&
      (/\b(when is|wann (ist|geht|findet)|move|reschedule|verschieb|rename|umbenennen|nenn)\b/i.test(
        lower,
      ) ||
        isCancelEventPhrase(lower)));

  if (looksLikeEventAsk) {
    // “when is the ApexWear call?” → read-only day/time/overlaps
    if (
      /\b(when is|when's|wann (ist|geht|findet)|what time is)\b/i.test(lower) ||
      (/\b(when|wann)\b/i.test(lower) && EVENT_LOOKUP_CUES.test(lower))
    ) {
      return {
        tool: "general_chat",
        args: {
          replyHint: "when_is_event",
          eventName: eventHint ?? extractEventTitleHint(lower) ?? "meeting",
        },
      };
    }

    // Rename → edit_event
    const newTitle = extractRenameTitle(text);
    if (
      newTitle &&
      /\b(rename|umbenennen|nenn(?:e)?)\b/i.test(lower)
    ) {
      return {
        tool: "edit_event",
        args: {
          change: "rename",
          newTitle,
          ...(eventHint ? { titleHint: eventHint } : {}),
        },
      };
    }

    // Cancel named meeting (incl. DE “sag … ab”)
    if (
      isCancelEventPhrase(lower) &&
      (eventHint || /\b(meeting|call|termin|event|physio|squad)\b/i.test(lower))
    ) {
      return {
        tool: "move_meeting",
        args: {
          titleHint: eventHint ?? "meeting",
        },
      };
    }

    // Move / reschedule with title (+ optional day)
    if (
      /\b(move|reschedule|verschieb(?:en)?|verschiebe)\b/i.test(lower) &&
      !/\b(remind|draft|brief)\b/i.test(lower)
    ) {
      const toDay =
        lower.match(
          /\b(?:to|auf|nach)\s+(today|tomorrow|heute|morgen|monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i,
        )?.[1] ?? undefined;
      return {
        tool: "move_meeting",
        args: {
          titleHint: eventHint,
          ...(toDay ? { newTime: toDay.toLowerCase() } : {}),
        },
      };
    }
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
    return {
      tool: "move_meeting",
      args: {
        titleHint: eventHint,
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

  // Cancel named meeting that missed the event-ask branch (e.g. no cue word matched)
  if (
    isCancelEventPhrase(lower) &&
    /\b(meeting|call|termin|event|physio|squad)\b/i.test(lower)
  ) {
    return {
      tool: "move_meeting",
      args: {
        titleHint: eventHint ?? extractEventTitleHint(lower) ?? "meeting",
      },
    };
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
