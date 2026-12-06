import {
  DEFAULT_TZ,
  addDaysToIsoDate,
  localDateInTz,
  localPartsInTz,
  nextWeekdayIso,
} from "../time.ts";
import { lastAssistantText, type RecentTurn } from "./contextRoute.ts";
import {
  isScheduleMeetingIntent,
  isSlotDurationAsk,
  normalizeIntentText,
  type RegexRoute,
  wantsDailyBriefing,
} from "./regexFallback.ts";
import {
  briefingDateFromSlots,
  extractTemporalSlots,
  hasTemporalSlots,
} from "./extractTemporalSlots.ts";

export function lastUserText(recentTurns?: RecentTurn[]): string | undefined {
  if (!recentTurns?.length) return undefined;
  for (let i = recentTurns.length - 1; i >= 0; i--) {
    const t = recentTurns[i];
    if (t?.role === "user" && t.text?.trim()) return t.text;
  }
  return undefined;
}

/** Prior turn was a read-only calendar answer (briefing, week, conflicts, next-meeting). */
export function wasBriefingContext(
  recentTurns?: RecentTurn[],
  opts?: { lastTool?: string | null; lastResultKind?: string | null },
): boolean {
  if (
    opts?.lastResultKind === "briefing" ||
    opts?.lastResultKind === "recap" ||
    opts?.lastResultKind === "calendar" ||
    opts?.lastTool === "daily_briefing" ||
    opts?.lastTool === "recap" ||
    opts?.lastTool === "list_conflicts" ||
    opts?.lastTool === "prep_next_meeting"
  ) {
    return true;
  }
  const lastAsst = lastAssistantText(recentTurns);
  if (lastAsst) {
    const first = lastAsst.split("\n")[0]?.trim() ?? "";
    if (/^(Today|Tomorrow)\s·/i.test(first)) return true;
    // Markdown / prose plan leads (“here is your plan”, “Here's the plan:”)
    if (
      /\b(here is your plan|here's your plan|here's the plan|here is the plan|hier (ist|kommt) (dein|ihr|der) plan|kurz zusammengefasst)\b/i.test(
        lastAsst,
      )
    ) {
      return true;
    }
    // Weekday headings like "Fri 5 Dec" from absolute dates
    if (/^[A-Z][a-z]{2}\s+\d{1,2}\s+[A-Z][a-z]{2}/.test(first) && /^Schedule$/m.test(lastAsst)) {
      return true;
    }
    if (/^Schedule$/m.test(lastAsst) && !/^I can help with$/m.test(lastAsst)) {
      return true;
    }
  }
  const lastUser = lastUserText(recentTurns);
  if (lastUser && wantsDailyBriefing(lastUser)) return true;
  return false;
}

const MONTH_INDEX: Record<string, number> = {
  january: 0,
  jan: 0,
  february: 1,
  feb: 1,
  march: 2,
  mar: 2,
  april: 3,
  apr: 3,
  may: 4,
  june: 5,
  jun: 5,
  july: 6,
  jul: 6,
  august: 7,
  aug: 7,
  september: 8,
  sep: 8,
  sept: 8,
  october: 9,
  oct: 9,
  november: 10,
  nov: 10,
  december: 11,
  dec: 11,
  dezember: 11,
  dez: 11,
};

/**
 * Parse a calendar day from casual follow-ups:
 * "5th of december", "december 5", "5.12", "2026-12-05", "monday", "tomorrow".
 */
export function parseBriefingDateArg(userText: string, now: Date = new Date()): string | null {
  const text = normalizeIntentText(userText);
  // übermorgen / day after tomorrow BEFORE morgen (morgen is a substring of übermorgen)
  if (
    /(?:^|[^a-z0-9äöü])(übermorgen|uebermorgen)(?:[^a-z0-9äöü]|$)/i.test(text) ||
    /\bday after tomorrow\b/i.test(text)
  ) {
    return addDaysToIsoDate(localDateInTz(now, DEFAULT_TZ), 2);
  }
  if (/\btomorrow\b|(?:^|[^a-züäö])morgen(?:[^a-züäö]|$)/.test(text)) return "tomorrow";
  if (/\btoday\b|\bheute\b/.test(text)) return "today";

  const berlinYear = localPartsInTz(now, DEFAULT_TZ).year;

  const iso = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  const dotted = text.match(/\b(\d{1,2})[./](\d{1,2})(?:[./](20\d{2}))?\b/);
  if (dotted) {
    const day = Number(dotted[1]);
    const month = Number(dotted[2]) - 1;
    const year = dotted[3] ? Number(dotted[3]) : berlinYear;
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31) {
      return formatYmd(year, month, day);
    }
  }

  const monthName = Object.keys(MONTH_INDEX).join("|");
  // “24. Dezember” / “24 Dez”
  const deDayMonth = text.match(
    new RegExp(`\\b(\\d{1,2})\\.\\s*(${monthName})(?:\\s+(20\\d{2}))?\\b`, "i"),
  );
  if (deDayMonth) {
    const day = Number(deDayMonth[1]);
    const month = MONTH_INDEX[deDayMonth[2]!.toLowerCase()]!;
    const year = deDayMonth[3] ? Number(deDayMonth[3]) : berlinYear;
    return formatYmd(year, month, day);
  }
  const dmy = text.match(
    new RegExp(
      `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?(${monthName})(?:\\s+(20\\d{2}))?\\b`,
      "i",
    ),
  );
  if (dmy) {
    const day = Number(dmy[1]);
    const month = MONTH_INDEX[dmy[2]!.toLowerCase()]!;
    const year = dmy[3] ? Number(dmy[3]) : berlinYear;
    return formatYmd(year, month, day);
  }
  const mdy = text.match(
    new RegExp(`\\b(${monthName})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(20\\d{2}))?\\b`, "i"),
  );
  if (mdy) {
    const month = MONTH_INDEX[mdy[1]!.toLowerCase()]!;
    const day = Number(mdy[2]);
    const year = mdy[3] ? Number(mdy[3]) : berlinYear;
    return formatYmd(year, month, day);
  }

  // “the 5th” after a briefing — assume current Berlin month
  const ordinal = text.match(/\b(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/);
  if (ordinal && !new RegExp(monthName, "i").test(text)) {
    const day = Number(ordinal[1]);
    const month = localPartsInTz(now, DEFAULT_TZ).month - 1;
    if (day >= 1 && day <= 31) return formatYmd(berlinYear, month, day);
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
  const wantsPast =
    /\b(last|previous|letzten|vergangenen|letzte[rn]?|vorherige[rn]?)\b/i.test(text);
  for (const [re, target] of weekdays) {
    if (re.test(text)) {
      if (wantsPast) {
        // Previous occurrence of that weekday (not next)
        const today = localDateInTz(now, DEFAULT_TZ);
        const parts = localPartsInTz(now, DEFAULT_TZ);
        const jsDow = new Date(
          Date.UTC(parts.year, parts.month - 1, parts.day, 12, 0),
        ).getUTCDay();
        let delta = (jsDow - target + 7) % 7;
        if (delta === 0) delta = 7;
        return addDaysToIsoDate(today, -delta);
      }
      return nextWeekdayIso(now, target, DEFAULT_TZ);
    }
  }

  return null;
}

function formatYmd(year: number, month: number, day: number): string {
  const mm = String(month + 1).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${year}-${mm}-${dd}`;
}

function isBriefingExcludedFollowUp(text: string): boolean {
  if (isScheduleMeetingIntent(text)) return true;
  if (isSlotDurationAsk(text)) return true;
  return /\b(remind|draft|reply|free slot|need a slot|slot for|termin für|meeting with|track|move|reschedule|verschieb|change it|änder das)\b/.test(
    text,
  );
}

/** Vague “change it” after a plan — clarify, don’t reprint the briefing. */
export function isAmbiguousPlanChangeAsk(text: string): boolean {
  const t = normalizeIntentText(text);
  return /^(change it|change that|change this|änder das|aendere das|ändere das|ändern|edit it)[.!?]*$/i.test(
    t,
  );
}

/** Short continuations after a briefing: "and for 5th of december", "what about monday". */
export function isBriefingDayFollowUp(userText: string, now: Date = new Date()): boolean {
  const text = normalizeIntentText(userText);
  if (!text || text.length > 100) return false;
  if (isBriefingExcludedFollowUp(text)) return false;

  const slots = extractTemporalSlots(text, now);
  const dateArg = parseBriefingDateArg(text, now) ?? briefingDateFromSlots(slots);
  if (!dateArg && !(slots.range === "weekend" || slots.range === "week")) return false;

  // Explicit continuation phrasing — plus bare day / weekend after a calendar answer
  return (
    /^(and|also|what about|how about|same for|same on|und|auch|was ist mit|wie sieht|was ist mit)\b/.test(
      text,
    ) ||
    /^(for|on|am|für)\b/.test(text) ||
    /^(tomorrow|today|tonight|morgen|heute|übermorgen|uebermorgen)[?.!]*/i.test(text) ||
    /^(und\s+)?(am\s+)?wochenende[?.!]*$/i.test(text) ||
    /^(morgen|heute)\s+(früh|frueh|vormittag|nachmittag|abend)[?.!]*$/i.test(text) ||
    new RegExp(
      `^(and |und )?(${"monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag"})[?.!]*$`,
      "i",
    ).test(text) ||
    (hasTemporalSlots(slots) &&
      /^(and|also|what about|how about|und|auch)\b/i.test(text))
  );
}

/** Continue daily_briefing when the user shifts the day mid-conversation. */
export function resolveBriefingFollowUp(
  userText: string,
  recentTurns: RecentTurn[] | undefined,
  now: Date = new Date(),
  opts?: { lastTool?: string | null; lastResultKind?: string | null },
): RegexRoute | null {
  if (!wasBriefingContext(recentTurns, opts)) return null;
  if (!isBriefingDayFollowUp(userText, now)) return null;
  const slots = extractTemporalSlots(userText, now);
  const date =
    briefingDateFromSlots(slots) ?? parseBriefingDateArg(userText, now);
  if (!date) return null;
  return {
    tool: "daily_briefing",
    args: {
      date,
      ...(slots.daypart ? { partOfDay: slots.daypart } : {}),
    },
  };
}

const WORD_N: Record<string, number> = {
  a: 1,
  one: 1,
  einem: 1,
  einer: 1,
  two: 2,
  zwei: 2,
  three: 3,
  drei: 3,
  four: 4,
  vier: 4,
  five: 5,
  funf: 5,
  fünf: 5,
};

const WEEKDAYS: Array<[RegExp, number]> = [
  [/\b(sunday|sun|sonntag)\b/, 0],
  [/\b(monday|mon|montag)\b/, 1],
  [/\b(tuesday|tue|dienstag)\b/, 2],
  [/\b(wednesday|wed|mittwoch)\b/, 3],
  [/\b(thursday|thu|donnerstag)\b/, 4],
  [/\b(friday|fri|freitag)\b/, 5],
  [/\b(saturday|sat|samstag)\b/, 6],
];

/** Infer last briefing ISO date from the prior assistant heading when focus.lastDate is missing. */
export function inferLastBriefingDate(
  recentTurns: RecentTurn[] | undefined,
  now: Date,
  tz = DEFAULT_TZ,
): string | undefined {
  const last = lastAssistantText(recentTurns);
  if (!last) return undefined;
  const first = last.split("\n")[0]?.trim() ?? "";
  const today = localDateInTz(now, tz);
  if (/^Tomorrow\b/i.test(first)) return addDaysToIsoDate(today, 1);
  if (/^Today\b/i.test(first)) return today;
  const iso = first.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  // "Fri 4 Dec" / "Sat 5 Dec"
  const labeled = first.match(/^([A-Z][a-z]{2})\s+(\d{1,2})\s+([A-Z][a-z]{2})\b/);
  if (labeled) {
    const day = Number(labeled[2]);
    const monthName = labeled[3]!.toLowerCase();
    const month = MONTH_INDEX[monthName];
    if (month !== undefined && day >= 1 && day <= 31) {
      return formatYmd(localPartsInTz(now, tz).year, month, day);
    }
  }
  return undefined;
}

/**
 * Offline-only general relative-day resolver.
 * Follow-ups ("day after/before") count from lastDate; absolute relatives count from today.
 * Always returns YYYY-MM-DD.
 */
export function resolveRelativeDay(
  userText: string,
  now: Date,
  lastDate: string | undefined,
  tz = DEFAULT_TZ,
): RegexRoute | null {
  const t = normalizeIntentText(userText);
  if (!t || t.length > 120) return null;
  if (isScheduleMeetingIntent(t)) return null;
  if (
    /\b(remind|draft|reply|free slot|meeting with|track|move|reschedule|verschieb)\b/.test(t)
  ) {
    return null;
  }

  const today = localDateInTz(now, tz);
  const briefing = (date: string): RegexRoute => ({
    tool: "daily_briefing",
    args: { date },
  });

  // Fixed offsets from today (check before bare "day after").
  // No leading \b before umlauts — JS \b is ASCII-only and misses "übermorgen".
  if (/(?:^|[^a-z0-9])(übermorgen|uebermorgen)(?:[^a-z0-9]|$)/i.test(t) ||
    /\bday\s+after\s+tomorrow\b/.test(t)) {
    return briefing(addDaysToIsoDate(today, 2));
  }
  if (/(?:^|[^a-z0-9])vorgestern(?:[^a-z0-9]|$)/i.test(t) ||
    /\bday\s+before\s+yesterday\b/.test(t)) {
    return briefing(addDaysToIsoDate(today, -2));
  }
  if (
    /\b(yesterday|gestern)\b/.test(t) &&
    !/\bday\s+before\b|\btag\s+davor\b|\bvortag\b/.test(t)
  ) {
    if (
      /^(and|also|what about|how about|und|auch|was|wie|yesterday|gestern)\b/.test(t) ||
      t === "yesterday" ||
      t === "gestern"
    ) {
      return briefing(addDaysToIsoDate(today, -1));
    }
  }

  const inN = t.match(
    /\bin\s+(\d+|one|two|a|einem|einer|zwei|three|drei|four|vier|five|fünf|funf)\s+(days?|tagen?|weeks?|wochen?)\b/i,
  );
  if (inN) {
    const raw = inN[1]!.toLowerCase();
    const n = /^\d+$/.test(raw) ? Number(raw) : (WORD_N[raw] ?? NaN);
    if (Number.isFinite(n) && n > 0) {
      const unit = inN[2]!.toLowerCase();
      const mult = /week|woch/.test(unit) ? 7 : 1;
      return briefing(addDaysToIsoDate(today, n * mult));
    }
  }

  // Relative to last discussed day (or today if unknown)
  if (
    /\b((the\s+)?day\s+before(\s+that)?|tag\s+davor|vortag|der\s+tag\s+davor)\b/.test(t)
  ) {
    const base = lastDate && /^\d{4}-\d{2}-\d{2}$/.test(lastDate) ? lastDate : today;
    return briefing(addDaysToIsoDate(base, -1));
  }
  if (
    /\b((the\s+)?day\s+after(\s+that)?|next\s+day|following\s+day|tag\s+danach|n(ä|ae)chsten?\s+tag|am\s+tag\s+danach)\b/.test(
      t,
    )
  ) {
    const base = lastDate && /^\d{4}-\d{2}-\d{2}$/.test(lastDate) ? lastDate : today;
    return briefing(addDaysToIsoDate(base, 1));
  }

  // "next Monday" / "nächsten Montag"
  const nextWd = t.match(
    /\b(?:next|n(?:ä|ae)chsten?)\s+(sunday|sun|sonntag|monday|mon|montag|tuesday|tue|dienstag|wednesday|wed|mittwoch|thursday|thu|donnerstag|friday|fri|freitag|saturday|sat|samstag)\b/i,
  );
  if (nextWd?.[1]) {
    for (const [re, dow] of WEEKDAYS) {
      if (re.test(nextWd[1])) {
        return briefing(nextWeekdayIso(now, dow, tz));
      }
    }
  }

  // Follow-up weekday: "what about Friday then", "und Montag?"
  if (
    /^(and|also|what about|how about|same for|same on|und|auch|was ist mit|wie sieht)\b/.test(t)
  ) {
    for (const [re, dow] of WEEKDAYS) {
      if (re.test(t)) return briefing(nextWeekdayIso(now, dow, tz));
    }
  }

  return null;
}

/** Offline entry: relative day first, using focus.lastDate or inferred briefing heading. */
export function resolveRelativeDayFollowUp(
  userText: string,
  recentTurns: RecentTurn[] | undefined,
  lastDate: string | undefined,
  now: Date = new Date(),
  tz = DEFAULT_TZ,
): RegexRoute | null {
  const base =
    (lastDate && /^\d{4}-\d{2}-\d{2}$/.test(lastDate) ? lastDate : undefined) ??
    inferLastBriefingDate(recentTurns, now, tz);
  return resolveRelativeDay(userText, now, base, tz);
}
