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
import {
  briefingDateFromSlots,
  extractTemporalSlots,
  hasTemporalSlots,
} from "./extractTemporalSlots.ts";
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
  "forget",
  "forgot",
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
  if (/[👍👌✅🙏❤️❤💕♥]/u.test(userText)) return "thanks";
  return "clarify";
}

/** Filler-only ack (ok cool / alles klar danke / emoji) — never clarify. */
export function isFillerOnlyMessage(userText: string): boolean {
  const t = userText.trim();
  if (!t) return false;
  if (isEmojiOnly(t) && emojiReplyHint(t) === "thanks") return true;
  const normalized = t
    .toLowerCase()
    .replace(/[👍👌✅🙏❤️❤💕♥]/gu, " ")
    .replace(/[!.?,]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return true;
  return /^(ok|okay|okey|cool|nice|great|thanks|thank you|thx|cheers|perfect|perfekt|super|top|alles klar|passt|danke|danke dir|dankeschön|vielen dank|dank|dir|gerne|gern)(\s+(ok|okay|cool|nice|great|thanks|thank you|thx|cheers|perfect|perfekt|super|top|alles klar|passt|danke|dir|dankeschön|vielen dank|dank))*\s*$/i.test(
    normalized,
  );
}

const WEEKDAY =
  "monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag";

/** Day token for daily_briefing from casual phrasing (today/tomorrow/weekend/week; weekdays via slots). */
export function briefingDateFromText(
  lower: string,
  now: Date,
  tz = DEFAULT_TZ,
): string {
  const slots = extractTemporalSlots(lower, now, tz);
  const fromSlots = briefingDateFromSlots(slots);
  if (fromSlots) return fromSlots;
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

/** Calendar-question noun family (EN/DE). Avoid bare "plan" — it's also a booking verb. */
const CAL_QUESTION_NOUN =
  /\b(day|week|weekend|schedule|calendar|plans|agenda|packed|busy|free|open|woche|tag|termine?|frei|zeit|los|an|rundown|overview|überblick|ueberblick|zusammenfassung|programm|day plan|my plan)\b/i;

/** Question / ask shape (EN/DE). */
const CAL_QUESTION_SHAPE =
  /\b(what|what's|whats|how|how's|hows|anything|any|is|am|do|does|did|can|could|give|show|tell|was|wie|hab|habe|bin|gibt|muss|sieht)\b/i;

/** Noun + question shape + temporal → day/week briefing (not free-slot / booking). */
export function wantsTemporalBriefing(text: string, now: Date, tz = DEFAULT_TZ): boolean {
  const t = normalizeIntentText(text);
  if (!t || isBriefingExcluded(t, now, tz)) return false;
  const slots = extractTemporalSlots(t, now, tz);
  if (!hasTemporalSlots(slots) && !slots.range) return false;
  // Need a day / range cue (daypart alone is not enough without a day)
  if (!slots.dayIso && !slots.range) return false;
  // Booking: duration or meeting noun with with/mit → not a briefing
  if (
    (slots.durationMin != null ||
      /\b(meeting|call|sync|gespräch|treffen|termin|session|catch-?up)\b/i.test(t)) &&
    /\b(with|mit)\b/i.test(t)
  ) {
    return false;
  }
  if (CAL_QUESTION_NOUN.test(t) && CAL_QUESTION_SHAPE.test(t)) return true;
  // rundown / overview / Überblick of <day>
  if (/\b(rundown|overview|überblick|ueberblick|zusammenfassung)\b/i.test(t)) return true;
  // packed / busy / happening / wissen + temporal
  if (
    /\b(packed|happening|going on|wissen|looking like|look like|lined up)\b/i.test(t) &&
    (slots.dayIso || slots.range)
  ) {
    return true;
  }
  return false;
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
  const dur = parseDurationMinutes(t);
  if (dur == null) return false;
  const hasSlotOrTermin =
    /\b(slot|spots?|termin|termine|fenster|zeitfenster|window)\b/i.test(t) ||
    /\b(need|find|book|brauche|suche|brauch)\b.{0,48}\b(slot|termin|fenster|window)\b/i.test(t) ||
    /\b(fit|squeeze|free hour|freie stunde|platz)\b/i.test(t) ||
    /\b(session|block|workout|training)\b/i.test(t);
  return hasSlotOrTermin;
}

const MEETING_NOUN =
  "call|meeting|sync|catch-?up|check-?in|chat|session|event|termin|treffen|gespr[aä]ch|abstimmung";
const MEETING_VERB_EN =
  "book|set(?:\\s+up)?|schedule|plan|add|arrange|organis[sz]e|put\\s+in|find\\s+time\\s+for";
const MEETING_VERB_DE =
  "buch(?:e|en)?|plan(?:e|en)?|anleg(?:e|en)?|eintrag(?:e|en)?|vereinbar(?:e|en)?|organisier(?:e|en)?|trag(?:e|en)?\\s+ein|leg(?:e|en)?\\s+an";

export function isScheduleMeetingIntent(text: string): boolean {
  const t = normalizeIntentText(text);
  // Compose refine ("add that I'll call…") is not a meeting book.
  if (/\badd\s+that\b|\bfüg(?:e)?\s+hinzu\b|\bergänz/i.test(t)) {
    return isSlotDurationAsk(t);
  }
  // Verb family + noun family with modifiers allowed between them.
  // EN keeps a bounded word window so "add that … call" cannot match via loose dots.
  const enBetween = String.raw`(?:(?:\d+[\s-]?(?:min|mins|minute|minutes|hour|hours|h)|quick|short|minütig\w*|eine?n?|a|an|the|den|dem|das|der|die)\s+){0,6}`;
  const deBetween = String.raw`[\s\S]{0,64}?`;
  return (
    new RegExp(
      String.raw`\b(?:${MEETING_VERB_EN})\s+(?:an?\s+)?${enBetween}(?:${MEETING_NOUN})\b`,
      "i",
    ).test(t) ||
    /\b(schedule\s+coffee|meeting\s+with|meet\s+with|termin\s+mit|termin\s+für|termin vereinbaren|wanna\s+schedule|want\s+to\s+schedule)\b/i.test(
      t,
    ) ||
    // DE: "Plan ein 30-minütiges Gespräch…", "ein … Meeting buchen"
    new RegExp(
      String.raw`\b(?:ein(?:en|em|e)?\s+)?(?:\d+[\s-]?minütig\w*\s+)?(?:${MEETING_NOUN})\b${deBetween}\b(?:${MEETING_VERB_DE})\b`,
      "i",
    ).test(t) ||
    new RegExp(
      String.raw`\b(?:${MEETING_VERB_DE})\b${deBetween}\b(?:ein(?:en|em|e)?\s+)?(?:\d+[\s-]?minütig\w*\s+)?(?:${MEETING_NOUN})\b`,
      "i",
    ).test(t) ||
    new RegExp(
      String.raw`\b(?:${MEETING_NOUN}).{0,40}\b(?:anlegen|eintragen|machen|planen|vereinbaren|buchen)\b`,
      "i",
    ).test(t) ||
    // Separable DE verbs: "Leg einen Termin … an", "Trag den Call … ein"
    (/\bleg(?:e|en)?\b[\s\S]{0,80}\ban\b/i.test(t) &&
      new RegExp(String.raw`\b(?:${MEETING_NOUN})\b`, "i").test(t)) ||
    (/\btrag(?:e|en)?\b[\s\S]{0,80}\bein\b/i.test(t) &&
      new RegExp(String.raw`\b(?:${MEETING_NOUN})\b`, "i").test(t)) ||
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

function isBriefingExcluded(lower: string, now: Date, tz = DEFAULT_TZ): boolean {
  if (/\bremind(er| me)?\b|\berinner/i.test(lower)) return true;
  // Yes/no free/busy with a clock → availability, not day plan
  if (wantsAvailabilityCheck(lower, now, tz)) return true;
  // Recap / catch-up — not today's briefing
  if (
    /\b(miss|missed|catch me up|recap|what happened|verpasst|zusammenfassung)\b/i.test(lower) ||
    /\bwas war\b.{0,40}\blos\b/i.test(lower)
  ) {
    return true;
  }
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
  // Booking verb + person / meeting noun (incl. Gespräch) — never a day briefing
  if (
    /\b(book|set(?:\s+up)?|schedule|plan(?:e|en)?|arrang|organis|buch(?:e|en)?|leg(?:e|en)?\s+an|vereinbar)\b/i.test(
      lower,
    ) &&
    (/\b(with|mit)\b/i.test(lower) ||
      /\b(meeting|call|sync|gespräch|treffen|termin|session|catch-?up|abstimmung)\b/i.test(lower))
  ) {
    return true;
  }
  if (/\b(draft|reply|track reply|follow.?up|search (mail|email))\b/i.test(lower)) return true;
  if (isScheduleMeetingIntent(lower)) return true;
  if (/\b(move .{0,40}(call|meeting)|push .{0,40}(call|meeting|committee)|reschedule|verschieb|schieb)\b/i.test(lower)) return true;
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
  /\b(call|meeting|termin|event|physio|squad|apex(?:wear)?|hydro|camp|interview|medical|committee|training|logistics)\b/i;

/** EN cancel / DE absagen / “sag … ab”. */
export function isCancelEventPhrase(text: string): boolean {
  const t = text.toLowerCase();
  return (
    /\b(cancel|absagen|streich(?:e|en)?|lösch(?:e|en)?|loesch(?:e|en)?)\b/i.test(t) ||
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
      const best = scored[0].title;
      // Prefer a title token that actually appears in the utterance (never “camp” from
      // “Training camp” when she said “Training”). Skip generic meeting/call/event —
      // “Squad-Meeting” must yield “squad”, not “meeting”.
      const GENERIC_TITLE =
        /^(with|block|from|the|call|meeting|termin|event|session|check)$/i;
      const uttered = best
        .toLowerCase()
        .split(/[^a-z0-9äöüß]+/)
        .filter((w) => w.length >= 4 && lower.includes(w) && !GENERIC_TITLE.test(w));
      const frag =
        uttered.sort((a, b) => b.length - a.length)[0] ??
        best.match(/\b(apexwear|physio|squad|hydro|nike|medical|selection|training|logistics|camp)\b/i)?.[0] ??
        best.split(/[—–-]/)[0]?.trim() ??
        best;
      return frag.slice(0, 80);
    }
  }

  const named =
    lower.match(
      /\b(?:the\s+|das\s+|den\s+|die\s+)?((?:apex(?:wear)?|physio|squad|hydro(?:fuel)?|nike|federation|medical|selection|camp|training|logistics)(?:\s+(?:call|meeting|termin|check|committee|block))?)/i,
    )?.[1] ??
    lower.match(
      /\b(?:rename|cancel|move|push|reschedule|verschieb(?:en|e)?|schieb(?:e)?|absagen|umbenennen|streich(?:e|en)?)\s+(?:the\s+|das\s+|den\s+|die\s+)?(.+?)(?:\s+on\s+|\s+am\s+|\s+to\s+|\s+auf\s+|\s+to\b|$)/i,
    )?.[1] ??
    // DE “sag das Training am Freitag ab”
    lower.match(/\bsag\s+(?:das\s+|den\s+|die\s+)?(.+?)\s+am\s+\w+/i)?.[1];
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

const RRULE_BYDAY: Record<string, string> = {
  monday: "MO",
  montag: "MO",
  tuesday: "TU",
  dienstag: "TU",
  wednesday: "WE",
  mittwoch: "WE",
  thursday: "TH",
  donnerstag: "TH",
  friday: "FR",
  freitag: "FR",
  saturday: "SA",
  samstag: "SA",
  sunday: "SU",
  sonntag: "SU",
};

/** Parse reminder when + clean text (strip remind me to / erinnere mich an). */
export function parseReminderSlots(
  raw: string,
  now: Date,
  tz = DEFAULT_TZ,
): { text: string; when: string } {
  const lower = normalizeIntentText(raw);
  let text = raw.trim();

  // Strip lead-ins (remind / ping me / nudge / denk dran / erinnere)
  text = text
    .replace(
      /^(?:please\s+)?(?:remind\s+me(?:\s+to\b)?|set\s+a\s+reminder(?:\s+for\b)?(?:\s*:)?|ping\s+me(?:\s+to\b)?|nudge\s+me(?:\s+to\b)?|don'?t\s+let\s+me\s+forget(?:\s+to\b)?)\s*/i,
      "",
    )
    .replace(
      /^(?:erinner(?:e)?\s*mich(?:\s+(?:bitte|daran|an))?|erinnerung(?:\s*:)?|denk(?:e)?\s+dran(?:\s+(?:mich|an))?)\s*/i,
      "",
    )
    .replace(/^an\s+/i, "")
    .replace(/^(?:to|ans?)\s+/i, "")
    .trim();

  // Relative: in 2 Stunden / in 30 Minuten → absolute local when
  const relative =
    lower.match(/\bin\s+(\d+)\s*(stunden?|hours?|h)\b/i) ||
    lower.match(/\bin\s+(\d+)\s*(minuten?|minutes?|mins?|m)\b/i);
  if (relative) {
    const n = Number(relative[1]);
    const unit = relative[2]!.toLowerCase();
    const ms = /min|m\b/.test(unit) && !/h|stund|hour/.test(unit) ? n * 60_000 : n * 3_600_000;
    const target = new Date(now.getTime() + ms);
    const { year, month, day, hour, minute } = (() => {
      const p = new Intl.DateTimeFormat("en-GB", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).formatToParts(target);
      const get = (t: string) => p.find((x) => x.type === t)?.value ?? "00";
      return {
        year: get("year"),
        month: get("month"),
        day: get("day"),
        hour: get("hour"),
        minute: get("minute"),
      };
    })();
    text = text
      .replace(/\bin\s+\d+\s*(stunden?|hours?|h|minuten?|minutes?|mins?|m)\b/gi, "")
      .replace(/\b(?:ans?|to)\s+/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (text) text = text.charAt(0).toUpperCase() + text.slice(1);
    else text = "Reminder";
    return { text, when: `${year}-${month}-${day}T${hour}:${minute}` };
  }

  // Recurrence: every Monday / jeden Montag / täglich / weekly → canonical RRULE
  const every =
    lower.match(
      /\b(?:every|jeden|jede|jedes)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i,
    ) ??
    lower.match(/\b(täglich|taeglich|daily|weekly|wöchentlich|woechentlich)\b/i);
  let recurrence: string | undefined;
  if (every) {
    const day = every[1]?.toLowerCase();
    if (!day || /täglich|taeglich|daily/i.test(day)) {
      recurrence = "RRULE:FREQ=DAILY";
    } else if (/weekly|wöchentlich|woechentlich/i.test(day)) {
      recurrence = "RRULE:FREQ=WEEKLY";
    } else {
      const by = RRULE_BYDAY[day] ?? "FR";
      recurrence = `RRULE:FREQ=WEEKLY;BYDAY=${by}`;
    }
  }

  // Time: at 10 / um 9 / 10:00 / 18 Uhr / 9am
  const ampm = lower.match(/\b([1-9]|1[0-2])\s*(am|pm)\b/i);
  const timeMatch =
    lower.match(/\b(?:at|um)\s+([01]?\d|2[0-3])(?::([0-5]\d))?\s*(?:uhr)?\b/i) ||
    lower.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/) ||
    lower.match(/\b([01]?\d|2[0-3])\s*uhr\b/i);
  let hh = 9;
  let mm = 0;
  let hasTime = false;
  if (ampm) {
    hasTime = true;
    hh = Number(ampm[1]);
    mm = 0;
    const ap = ampm[2]!.toLowerCase();
    if (ap === "pm" && hh < 12) hh += 12;
    if (ap === "am" && hh === 12) hh = 0;
  } else if (timeMatch) {
    hasTime = true;
    hh = Number(timeMatch[1]);
    mm = timeMatch[2] ? Number(timeMatch[2]) : 0;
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
      /\b(?:on|am|at|um|for)\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/gi,
      "",
    )
    .replace(/\b(?:at|um)\s+[01]?\d(?::[0-5]\d)?\s*(?:uhr|am|pm)?\b/gi, "")
    .replace(/\b[01]?\d:[0-5]\d\b/g, "")
    .replace(/\b[1-9]|1[0-2]\s*(am|pm)\b/gi, "")
    .replace(/\b[01]?\d\s*uhr\b/gi, "")
    .replace(
      /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/gi,
      "",
    )
    .replace(/\b(?:to|an|ans|den|die|das)\b/gi, " ")
    .replace(/^:\s*/, "")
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
    when = hasTime ? `${recurrence};BYHOUR=${hh};BYMINUTE=${mm}` : recurrence;
  } else if (dateIso) {
    when = `${dateIso}T${timeLabel}`;
  } else if (hasTime) {
    when = `${localDateInTz(now, tz)}T${timeLabel}`;
  } else {
    when = "soon";
  }

  return { text, when };
}

/** Reminder create triggers (family, not full sentences). */
export function wantsSetReminder(text: string): boolean {
  const t = normalizeIntentText(text);
  if (wantsListReminders(t) || wantsCancelReminder(t)) return false;
  // "remind me what they wrote" = recall content, not create a reminder
  if (/\bremind(?:er| me)?\s+(?:me\s+)?(what|which|who|wenn|was|welche)\b/i.test(t)) {
    return false;
  }
  return (
    /\bremind(er| me)?\b/i.test(t) ||
    /\bset a reminder\b/i.test(t) ||
    /\bping me\b/i.test(t) ||
    /\bnudge me\b/i.test(t) ||
    /\bdon'?t let me forget\b/i.test(t) ||
    /\berinner(?:e)?\s*mich\b/i.test(t) ||
    /\berinnerung\b/i.test(t) ||
    /\bdenk(?:e)?\s+dran\b/i.test(t)
  );
}

/**
 * Day-plan / agenda asks — require plan/agenda sense; bare “today” / “what's up” alone are not enough.
 */
export function wantsDailyBriefing(lower: string, now: Date, tz = DEFAULT_TZ): boolean {
  const text = normalizeIntentText(lower);
  if (isBriefingExcluded(text, now, tz)) return false;

  // Shared temporal + calendar-question routing
  if (wantsTemporalBriefing(text, now, tz)) return true;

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
    /\bhow packed\b.{0,24}\b(my )?(day|today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|week)\b/i.test(
      text,
    ) ||
    /\b(quick )?rundown\b.{0,24}\b(of |for )?(today|tomorrow|tonight|my day|the day)\b/i.test(text) ||
    /\b(overview|zusammenfassung|überblick|ueberblick)\b.{0,24}\b(of |für |fuer )?(today|tomorrow|heute|morgen|my day|meine[rn]? tag)?/i.test(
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
    /\bwie sieht\b.{0,20}\b(meine )?(woche|tag|kalender)\b/i.test(text) ||
    /\bund am wochenende\b|\bam wochenende\b/i.test(text) ||
    /\bwas muss ich\b.{0,20}\b(morgen|heute|früh|frueh)\b/i.test(text) ||
    /\bwas ist (heute|morgen|am \w+|nächsten \w+|naechsten \w+)\b/i.test(text) ||
    /\bwas hab(?:e)? ich\b.{0,20}\b(heute|morgen|übermorgen|diese woche)\b/i.test(text)
  ) {
    return true;
  }

  // Bare day after a brief is handled by follow-up; still accept bare "tomorrow" / "morgen" as briefing
  if (/^(tomorrow|morgen|today|heute|tonight)\s*[?.!]*$/i.test(text)) return true;

  const slots = extractTemporalSlots(text, now, tz);
  const hasDay =
    Boolean(slots.dayIso || slots.range) ||
    /\b(tomorrow|today|tonight|morgen|heute|weekend|wochenende|next week|nächste woche)\b/i.test(
      text,
    ) ||
    new RegExp(`\\b(${WEEKDAY})\\b`, "i").test(text);

  const hasPlanSense =
    /\b(plan|plans|agenda|schedule|calendar|appointments?|meetings?|termine|terminplan|programm|day|lined up|walk me through|how's my day|how is my day|what's on|whats on|what do i have|what i have|what have i|was steht|was liegt|was hab(?:e)? ich|was ist|wie sieht|my week|this week|diese woche|looking like|packed|rundown|overview|überblick|happening)\b/i.test(
      text,
    );

  // “what i have tomorrow”, “anything tomorrow?”, “what's on Friday?”, “tell me about tomorrow”
  if (hasDay && hasPlanSense) return true;
  if (
    hasDay &&
    /\b(have|has|got|having|anything|doing|happening|going on|look like|up to|left|packed|wissen)\b/i.test(
      text,
    )
  ) {
    return true;
  }
  if (
    hasDay &&
    /\b(tell me about|show me|walk me through|wie sieht|prepare me|give me|rundown)\b/i.test(text)
  ) {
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
export function wantsAvailabilityCheck(
  text: string,
  now: Date,
  tz = DEFAULT_TZ,
): boolean {
  const t = normalizeIntentText(text);
  if (!t) return false;
  const slots = extractTemporalSlots(t, now, tz);
  // Duration + free/fit → slot search, not yes/no
  if (slots.durationMin != null && /\b(free|fit|platz|session|slot|spot)\b/i.test(t)) {
    return false;
  }
  // Week free-window overview is daily_briefing with freeWindows mode
  if (/\b(diese woche|this week|my week)\b/i.test(t) && /\b(zeit|free|frei)\b/i.test(t)) {
    return false;
  }
  // Daypart / after-lunch free asks → find_free_slots, not yes/no clock check
  if (
    !slots.time &&
    (slots.daypart || /\b(after lunch|afternoon|nachmittag|vormittag|morning|evening|abend)\b/i.test(t)) &&
    /\b(when am i free|am i free|wann .{0,20}frei|habe ich zeit|bin ich .{0,20}frei)\b/i.test(t)
  ) {
    return false;
  }
  // Open slot hunts ("wann hab ich zeit morgen") stay find_free_slots
  if (/\b(slots?|spots?|termini|fenster|find .{0,20}free)\b/i.test(t)) return false;
  if (
    /\bwann hab(?:e)? ich .{0,24}zeit\b/i.test(t) &&
    !slots.time &&
    !/\b(um\s+\d|at\s+\d|\d{1,2}:\d{2}|\d\s*uhr|drei|busy)\b/i.test(t)
  ) {
    return false;
  }
  // free/open/Zeit/frei + explicit clock → yes/no availability
  if (
    slots.time &&
    /\b(free|open|busy|zeit|frei)\b/i.test(t) &&
    !/\b(slots?|spots?|termini|fit|session)\b/i.test(t)
  ) {
    return true;
  }
  return (
    /\b(am i (free|busy)|when am i free|bin ich .{0,40}(frei|busy)|habe ich zeit)\b/i.test(t) ||
    /\bis\b.{0,40}\b(open|free|busy)\b/i.test(t) ||
    /\b(am i (free|busy)|bin ich)\b.{0,40}\b(thursday|wednesday|monday|tuesday|friday|saturday|sunday|donnerstag|mittwoch|dienstag|montag|freitag|samstag|sonntag)\b/i.test(
      t,
    ) ||
    // Yes/no with a day + time
    /\bhab(?:e)? ich\b.{0,30}\b(montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|heute|morgen)\b.{0,30}\b(zeit|frei)\b/i.test(
      t,
    ) ||
    (/\b(free|busy|frei|open)\b.{0,30}\b(\d{1,2}(?::\d{2})?\s*(?:am|pm|uhr)?|drei)\b/i.test(t) &&
      !/\b(slots?|spots?|termini)\b/i.test(t))
  );
}

/** free/fit + duration → find_free_slots (never legacy intake). */
export function wantsDurationSlotSearch(
  text: string,
  now: Date,
  tz = DEFAULT_TZ,
): boolean {
  const t = normalizeIntentText(text);
  if (!t) return false;
  const slots = extractTemporalSlots(t, now, tz);
  if (slots.durationMin == null) return false;
  return (
    /\b(free|fit|open|available|platz|session|slot|spot|zeit|frei)\b/i.test(t) ||
    isSlotDurationAsk(t)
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
  now: Date,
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

  if (/\btoday\b|\bheute\b|\btonight\b|\bheute\s*abend\b/.test(lower)) {
    return { from: today, to: today };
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

  if (isFillerOnlyMessage(text) || isFillerOnlyMessage(lower)) {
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

  // Reminders before calendar/slot/meeting steals “set a … for Friday”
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
  if (wantsSetReminder(text) || wantsSetReminder(lower)) {
    return { tool: "set_reminder", args: parseReminderSlots(text, now) };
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

  // Calendar verbs / pronouns beat sticky email focus (never draft_reply for “move it”)
  if (
    /\b(move|push|shift|reschedule|verschieb(?:en|e)?|schieb(?:e)?|cancel|absagen|rename|umbenennen|nenn(?:e)?)\b/i.test(
      lower,
    ) &&
    /\b(it|that|this|ihn|ihm|es|das|den|die|sie|termin|meeting|call|event)\b/i.test(lower)
  ) {
    const toDay =
      lower.match(
        /\b(?:to|auf|nach)\s+(today|tomorrow|heute|morgen|monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|afternoon|morning|evening|nachmittag|vormittag|abend)\b/i,
      )?.[1] ?? undefined;
    const toClock =
      lower.match(/\b(?:to|auf|nach|um)\s+([01]?\d|2[0-3])(?::([0-5]\d))?\s*(?:uhr|am|pm)?\b/i) ||
      lower.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
    let newTime: string | undefined = toDay?.toLowerCase();
    if (toClock && !toDay) {
      let h = Number(toClock[1]);
      const mm = toClock[2] ? Number(toClock[2]) : 0;
      const ap = (toClock[3] ?? "").toLowerCase();
      if (ap === "pm" && h < 12) h += 12;
      if (ap === "am" && h === 12) h = 0;
      newTime = `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
    }
    if (/\b(rename|umbenennen|nenn(?:e)?)\b/i.test(lower)) {
      const newTitle = extractRenameTitle(text);
      if (newTitle) {
        return { tool: "edit_event", args: { change: "rename", newTitle } };
      }
    }
    return {
      tool: "move_meeting",
      args: {
        titleHint: isCancelEventPhrase(lower) ? "cancel" : undefined,
        ...(newTime ? { newTime } : {}),
      },
    };
  }

  // Reply / answer named email (with or without sticky focus)
  if (
    /\b(reply|respond|answer|get back|antworte|beantworte)\b.{0,40}\b(e-?mail|mail|message|thread)\b/i.test(
      lower,
    ) ||
    /\b(antworte|beantworte)\s+auf\b/i.test(lower)
  ) {
    // Possessive: "Pia's email"; compound: "Nominierungs-Mail"; spaced: "selection email"
    const qMatch =
      lower.match(/\b([a-zäöüß][\wäöüß.-]*)['’]s\s+(?:e-?mail|mail|message|thread)\b/i)?.[1] ??
      lower.match(
        /\b(?:the\s+|die\s+|der\s+|das\s+)?([a-zäöüß][\wäöüß]{2,40})-(?:e-?mail|mail)\b/i,
      )?.[1] ??
      lower.match(
        /\b(?:the\s+|die\s+|der\s+|das\s+)?([a-zäöüß][\wäöüß.-]{2,40})\s+(?:e-?mail|mail|message|thread)\b/i,
      )?.[1] ??
      lower.match(
        /\b(?:e-?mail|mail|message|thread)\s+(?:from\s+|von\s+|of\s+)?([a-zäöüß][\wäöüß.-]{2,40})\b/i,
      )?.[1];
    const query = qMatch?.replace(/-+$/g, "").trim();
    const fromHint =
      query &&
      !/^(selection|nominier|nominierung|nominierungs|fragebogen|auswahl|this|that|diese|diese)$/i.test(
        query,
      )
        ? query
        : undefined;
    return {
      tool: "draft_reply",
      args: {
        messageId: opts?.contextRef,
        intent: text,
        ...(query ? { query } : {}),
        ...(fromHint ? { fromHint } : {}),
        ...(query && !fromHint ? { topic: query } : {}),
      },
    };
  }

  // Sticky focus alone is not enough for draft_reply — need explicit reply words
  // or a clear refine of an already-open draft (style cues only, not short gibberish).
  if (
    opts?.contextRef &&
    !wantsTrackReply(text) &&
    (/\b(reply|respond|answer|get\s+back\s+to|antwort|antworte|beantworte|accept)\b/i.test(lower) ||
      (isDraftRefineRequest(text) &&
        /\b(make (it|this)|shorter|kürzer|warmer|wärmer|friendlier|freundlicher|förmlicher|more formal|rewrite|rephrase|nicer|softer|formal|concise)\b/i.test(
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

  const temporal = extractTemporalSlots(lower, now);

  if (
    /\b(conflict|conflicts|overlap|overlaps|double[- ]?book(?:ing|ed)?|kollision|konflikte?|clashes?|clash|doppelt gebucht|kollidiert|kollidieren)\b/i.test(
      lower,
    ) ||
    /überschneid/i.test(lower) ||
    (/calendar|termin|schedule/i.test(lower) && /clash|collide|same time|gleichzeitig/i.test(lower))
  ) {
    const day =
      temporal.dayIso ??
      (/\btoday\b|\bheute\b/i.test(lower)
        ? "today"
        : /\btomorrow\b|\bmorgen\b/i.test(lower)
          ? "tomorrow"
          : new RegExp(`\\b(${WEEKDAY})\\b`, "i").test(lower)
            ? meetingDateFromText(lower)
            : undefined);
    const fixMode = /\b(fix|resolve|lösen|loesen|auflösen|aufloesen|how do i fix)\b/i.test(
      lower,
    );
    return {
      tool: "list_conflicts",
      args: {
        range: temporal.range === "week"
          ? "week"
          : /\btoday\b|\bheute\b/i.test(lower)
            ? "today"
            : /\bweek\b|\bwoche\b/i.test(lower)
              ? "week"
              : "all",
        ...(day ? { day } : {}),
        ...(temporal.daypart ? { partOfDay: temporal.daypart } : {}),
        ...(fixMode ? { mode: "fix" } : {}),
      },
    };
  }

  if (wantsDailyBriefing(lower, now)) {
    const date = briefingDateFromText(lower, now);
    return {
      tool: "daily_briefing",
      args: {
        date,
        ...(temporal.daypart ? { partOfDay: temporal.daypart } : {}),
      },
    };
  }

  // "reply to him/her" without a name → clarify which message (handler builds options)
  if (
    /^(reply to him|reply to her|reply to them|answer (him|her|them)|antworte (ihm|ihr|denen)|beantworte (ihm|ihr|denen))\b/i.test(
      lower,
    )
  ) {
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
      /\b(draft a reply|reply to|answer|respond to|get back to|antwort(en)? (auf|an)|antworte|beantworte|entwurf)\b/i.test(
        lower,
      ) ||
      /\bcan you (write|draft)\b/i.test(lower) ||
      /\b(write|draft).{0,20}\bdraft of (an? )?(email|mail)\b/i.test(lower) ||
      /\b(tell|sag)\s+\S+.{0,40}\b(i'?m in|yes|zu)\b/i.test(lower) ||
      /\breply to .{0,40}(saying|that)\b/i.test(lower) ||
      /\b(antworte|beantworte)\s+\S+/i.test(lower) ||
      /\banswer\s+\S+['’]?s?\s*(e-?mail|mail)?/i.test(lower) ||
      (/\b(draft|write).{0,40}\b(email|mail)\b/i.test(lower) &&
        /\b(reply|antwort|this email|that email|diese mail|draft)\b/i.test(lower) &&
        !/\binvite|einladung\b/i.test(lower)))
  ) {
    const hints = (() => {
      try {
        // Lazy: avoid circular import at module top — inline extract
        const named =
          lower.match(
            /\b(?:answer|reply(?:ing)?\s+to|respond\s+to|get\s+back\s+to|antworte(?:\s+auf)?|beantworte(?:\s+auf)?)\s+(?:the\s+|die\s+|den\s+|das\s+)?([a-zäöüß][\wäöüß.'’-]*?)(?:['’]s)?\s*(?:e-?mail|mail)?\b/i,
          )?.[1] ??
          lower.match(/\b([a-zäöüß][\wäöüß.-]*)['’]s\s+(?:e-?mail|mail)\b/i)?.[1];
        return named;
      } catch {
        return undefined;
      }
    })();
    const fromRaw =
      lower.match(/\b(?:from|von|by)\s+([a-z0-9._@+-]+(?:\s+[a-z0-9._@+-]+)?)/i)?.[1] ??
      lower.match(/\b(?:to|für|reply(?:ing)?\s+to)\s+([a-z0-9._@+-]+(?:\s+[a-z0-9._@+-]+)?)/i)?.[1] ??
      lower.match(/\ban\s+(?!email\b|mail\b|reply\b)([a-z0-9._@+-]+(?:\s+[a-z0-9._@+-]+)?)/i)?.[1] ??
      lower.match(/\b(?:tell|sag)\s+([a-z0-9._@+-]+)/i)?.[1] ??
      (hints && !/^(selection|nominier|nominierung|nominierungs|fragebogen|auf|die|der|das)$/i.test(hints)
        ? hints
        : undefined);
    const from =
      fromRaw &&
      !/^(email|mail|reply|a|an|the|for|of|him|her|them|ihm|ihr|denen|kurz|auf|die|der|das)$/i.test(
        fromRaw,
      )
        ? fromRaw
        : undefined;
    const topic =
      lower.match(/\b(?:about|re|bezüglich|wegen)\s+(.+)$/i)?.[1]?.trim() ??
      (hints && /selection|nominier|fragebogen|auswahl/i.test(hints) ? hints : undefined) ??
      (hints && !from ? hints : undefined);
    const shortTone = /\b(kurz|short|brief)\b/i.test(lower);
    return {
      tool: "draft_reply",
      args: {
        messageId: opts?.contextRef,
        fromHint: from,
        topic,
        query: from || topic || hints || undefined,
        intent: shortTone ? `${text} (short)` : text,
      },
    };
  }

  const hasDayHint =
    /\b(tomorrow|today|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tue|mon|wed|thu|fri|afternoon|morning|evening|next week|arvo|morgen|heute|mittwoch|nachmittag)\b/i.test(
      lower,
    );

  // Weekend Sat+Sun combined
  if (
    (temporal.range === "weekend" ||
      /\b(this\s+)?weekend\b|\bam\s+wochenende\b|\bwochenende\b/i.test(lower)) &&
    wantsDailyBriefing(lower, now)
  ) {
    return { tool: "daily_briefing", args: { date: "weekend" } };
  }

  // Week overview / free windows before free-slot / availability heuristics
  if (
    temporal.range === "week" ||
    /\b(my week|this week|diese woche|calendar for this week|what does my week|zeig .{0,20}woche|wie sieht .{0,20}woche)\b/i.test(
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

  // free/open/Zeit + time → yes/no availability
  if (wantsAvailabilityCheck(text, now) || wantsAvailabilityCheck(lower, now)) {
    const dateToken =
      temporal.dayIso ??
      (/\btoday\b|\bheute\b/i.test(lower)
        ? "today"
        : /\btomorrow\b|\bmorgen\b/i.test(lower)
          ? "tomorrow"
          : meetingDateFromText(lower));
    const start = temporal.time;
    return {
      tool: "check_attendee_availability",
      args: {
        email: "self",
        date: dateToken || "today",
        ...(start ? { start, durationMinutes: 30 } : {}),
      },
    };
  }

  // free/fit + duration → find_free_slots (not legacy intake)
  const slotWithDuration = isSlotDurationAsk(lower) || wantsDurationSlotSearch(lower, now);
  const wantsSlots =
    !wantsAvailabilityCheck(lower, now) &&
    (slotWithDuration ||
      /\b(free\s*(slots?|spots?|times?)|open\s*(slots?|spots?)|availability|find .{0,40}(slot|spot|time)|gap|frei(?:e(?:[rn])?)?\s*(termine?|zeit(?:en)?|slot|spot)|termini|wann hab ich zeit|nachmittags zeit)\b/i.test(
        lower,
      ) ||
      (/\b(free|open|available|any|frei(?:e(?:[rn])?)?|gap|fit)\b/i.test(lower) &&
        /\b(spot|slot|time|window|termine?|zeit(?:en)?|afternoon|nachmittag|session|hour|stunde)\b/i.test(
          lower,
        ) &&
        (hasDayHint || Boolean(temporal.dayIso || temporal.daypart))) ||
      (/\b(spot|slot)s?\b/i.test(lower) && hasDayHint) ||
      (/\b(wed|wednesday|mittwoch)\b/i.test(lower) &&
        /\b(free|gap|zeit|afternoon|nachmittag|after lunch)\b/i.test(lower)));

  if (wantsSlots) {
    const date =
      temporal.dayIso ??
      (/\btomorrow\b|\bmorgen\b/i.test(lower)
        ? "tomorrow"
        : /\btoday\b|\bheute\b/i.test(lower)
          ? "today"
          : /\bwed\b|\bwednesday\b|\bmittwoch\b/i.test(lower)
            ? "wednesday"
            : /\btue\b|\btuesday\b|\bdienstag\b/i.test(lower)
              ? "tuesday"
              : temporal.range === "next_week" || /\bnext week\b/i.test(lower)
                ? "next week"
                : slotWithDuration
                  ? meetingDateFromText(lower)
                  : "tomorrow");
    const partOfDay = temporal.daypart;
    const durMins = temporal.durationMin ?? parseDurationMinutes(lower);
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

  if (wantsSetReminder(text) || wantsSetReminder(lower)) {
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
      (/\b(when is|wann (ist|geht|findet)|move|push|reschedule|verschieb|schieb|rename|umbenennen|nenn)\b/i.test(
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

    // Move / reschedule / push with title (+ optional day or clock)
    if (
      /\b(move|push|shift|reschedule|verschieb(?:en)?|verschiebe|schieb(?:e)?)\b/i.test(lower) &&
      !/\b(remind|draft|brief)\b/i.test(lower)
    ) {
      const toDay =
        lower.match(
          /\b(?:to|auf|nach)\s+(today|tomorrow|heute|morgen|monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i,
        )?.[1] ?? undefined;
      const toClock =
        lower.match(/\b(?:to|auf|nach|um)\s+([01]?\d|2[0-3])(?::([0-5]\d))?\s*(?:uhr)?\b/i) ||
        lower.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
      let newTime: string | undefined = toDay?.toLowerCase();
      if (!newTime && toClock) {
        const h = Number(toClock[1]);
        const mm = toClock[2] ? Number(toClock[2]) : 0;
        newTime = `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
      }
      return {
        tool: "move_meeting",
        args: {
          titleHint: eventHint,
          ...(newTime ? { newTime } : {}),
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

  // Move / reschedule / push without a clear event → move_meeting (handler asks which)
  if (
    /\b(move|push|reschedule|verschieb(?:en)?|verschiebe|schieb(?:e)?)\b/i.test(lower) &&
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
