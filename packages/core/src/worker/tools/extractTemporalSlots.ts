/**
 * Shared day / time / duration / daypart extractor (EN + DE).
 * Token families only — never full example sentences.
 */

import {
  DEFAULT_TZ,
  addDaysToIsoDate,
  localDateInTz,
  localPartsInTz,
  nextWeekdayIso,
} from "../time.ts";

/** Light normalize — avoid importing regexFallback (circular with routing). */
function norm(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/'/g, "'")
    .replace(/(\d),(\d)/g, "$1.$2");
}

export type TemporalDaypart = "morning" | "afternoon" | "evening";
export type TemporalRange = "week" | "weekend" | "next_week";

export type TemporalSlots = {
  dayIso?: string;
  range?: TemporalRange;
  daypart?: TemporalDaypart;
  /** Wall-clock HH:MM (24h) when an explicit time is present. */
  time?: string;
  durationMin?: number;
  /** Relative phrase like "in 2h" when absolute time isn't pinned to a day. */
  relative?: string;
};

const WEEKDAY_MAP: Record<string, number> = {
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

const WEEKDAY_STEM =
  "sunday|sun|sonntag|monday|mon|montag|tuesday|tue|dienstag|wednesday|wed|mittwoch|thursday|thu|donnerstag|friday|fri|freitag|saturday|sat|samstag";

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

const WORD_HOUR: Record<string, number> = {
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

const DAYPART_RE =
  /\b(morning|afternoon|evening|tonight|früh|frueh|vormittag|nachmittag|abend|arvo)\b/i;

function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function extractDaypart(t: string): TemporalDaypart | undefined {
  if (/\b(morning|früh|frueh|vormittag)\b/i.test(t)) return "morning";
  if (/\b(afternoon|nachmittag|arvo)\b/i.test(t)) return "afternoon";
  if (/\b(evening|abend|tonight)\b/i.test(t)) return "evening";
  // Compound weekday+daypart: donnerstagvormittag / freitagnachmittag
  if (/(?:vormittag)\b/i.test(t)) return "morning";
  if (/(?:nachmittag)\b/i.test(t)) return "afternoon";
  if (/(?:abend)\b/i.test(t) && !/\bheute\b/i.test(t)) return "evening";
  return undefined;
}

function extractRange(t: string): TemporalRange | undefined {
  if (/\bnext\s+week\b|\bn(?:ä|ae)chste(?:n|r)?\s+woche\b/i.test(t)) return "next_week";
  if (/\b(this\s+)?weekend\b|\bam\s+wochenende\b|\bwochenende\b/i.test(t)) return "weekend";
  if (
    /\b(this\s+week|my\s+week|diese(?:r|n)?\s+woche|meine\s+woche)\b/i.test(t) ||
    /\bwie sieht .{0,24}\bwoche\b/i.test(t) ||
    /\bzeig .{0,24}\bwoche\b/i.test(t)
  ) {
    return "week";
  }
  return undefined;
}

function extractWeekdayIso(t: string, now: Date, tz: string): string | undefined {
  const wantsPast =
    /\b(last|previous|letzten|vergangenen|letzte[rn]?|vorherige[rn]?)\b/i.test(t);
  const wantsNext = /\b(?:next|n(?:ä|ae)chsten?|n(?:ä|ae)chste)\b/i.test(t);
  // this/diesen before weekday — still upcoming occurrence
  const _wantsThis = /\b(?:this|diesen|diese[rn]?|diesem)\b/i.test(t);

  // Possessive / suffix: friday's, Freitags, donnerstags
  const possessive = t.match(
    new RegExp(
      `\\b(${WEEKDAY_STEM})(?:'?s|s)?(?:vormittag|nachmittag|abend)?\\b`,
      "i",
    ),
  );
  // Compound glued: Donnerstagvormittag
  const compound = t.match(
    new RegExp(`\\b(${WEEKDAY_STEM})(vormittag|nachmittag|abend)\\b`, "i"),
  );
  const raw = (compound?.[1] ?? possessive?.[1] ?? "").toLowerCase();
  if (!raw) return undefined;
  const dow = WEEKDAY_MAP[raw];
  if (dow === undefined) return undefined;

  if (wantsPast) {
    const today = localDateInTz(now, tz);
    const todayDow = new Date(
      Date.UTC(
        localPartsInTz(now, tz).year,
        localPartsInTz(now, tz).month - 1,
        localPartsInTz(now, tz).day,
        12,
        0,
      ),
    ).getUTCDay();
    let delta = (todayDow - dow + 7) % 7;
    if (delta === 0) delta = 7;
    return addDaysToIsoDate(today, -delta);
  }

  // "next Friday" when today is before Friday → that Friday; if today is Friday → +7
  // nextWeekdayIso always skips today — correct for both "next" and bare weekday asks.
  void wantsNext;
  void _wantsThis;
  return nextWeekdayIso(now, dow, tz);
}

function extractRelativeDay(t: string, now: Date, tz: string): string | undefined {
  // übermorgen before morgen (substring)
  if (
    /(?:^|[^a-z0-9äöü])(übermorgen|uebermorgen)(?:[^a-z0-9äöü]|$)/i.test(t) ||
    /\bday after tomorrow\b/i.test(t)
  ) {
    return addDaysToIsoDate(localDateInTz(now, tz), 2);
  }
  if (/\btomorrow\b|(?:^|[^a-züäö])morgen(?:[^a-züäö]|$)/i.test(t)) {
    return addDaysToIsoDate(localDateInTz(now, tz), 1);
  }
  if (/\btoday\b|\bheute\b/i.test(t)) {
    return localDateInTz(now, tz);
  }
  if (/\byesterday\b|\bgestern\b/i.test(t)) {
    return addDaysToIsoDate(localDateInTz(now, tz), -1);
  }
  return undefined;
}

function extractAbsoluteDate(t: string, now: Date, tz: string): string | undefined {
  const year = localPartsInTz(now, tz).year;
  const monthName = Object.keys(MONTH_INDEX).join("|");

  const iso = t.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  const dotted = t.match(/\b(\d{1,2})[./](\d{1,2})(?:[./](20\d{2}))?\b/);
  if (dotted) {
    const day = Number(dotted[1]);
    const month = Number(dotted[2]) - 1;
    const y = dotted[3] ? Number(dotted[3]) : year;
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31) {
      return formatYmd(y, month, day);
    }
  }

  const deDayMonth = t.match(
    new RegExp(`\\b(\\d{1,2})\\.\\s*(${monthName})(?:\\s+(20\\d{2}))?\\b`, "i"),
  );
  if (deDayMonth) {
    const day = Number(deDayMonth[1]);
    const month = MONTH_INDEX[deDayMonth[2]!.toLowerCase()]!;
    const y = deDayMonth[3] ? Number(deDayMonth[3]) : year;
    return formatYmd(y, month, day);
  }

  const dmy = t.match(
    new RegExp(
      `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?(${monthName})(?:\\s+(20\\d{2}))?\\b`,
      "i",
    ),
  );
  if (dmy) {
    const day = Number(dmy[1]);
    const month = MONTH_INDEX[dmy[2]!.toLowerCase()]!;
    const y = dmy[3] ? Number(dmy[3]) : year;
    return formatYmd(y, month, day);
  }

  const mdy = t.match(
    new RegExp(`\\b(${monthName})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(20\\d{2}))?\\b`, "i"),
  );
  if (mdy) {
    const month = MONTH_INDEX[mdy[1]!.toLowerCase()]!;
    const day = Number(mdy[2]);
    const y = mdy[3] ? Number(mdy[3]) : year;
    return formatYmd(y, month, day);
  }

  return undefined;
}

function padHhmm(h: number, m: number): string {
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function extractTime(t: string): string | undefined {
  // 4pm / 4 pm / 16:00 / 16.00
  const ampm = t.match(/\b([01]?\d)\s*(am|pm)\b/i);
  if (ampm) {
    let h = Number(ampm[1]);
    const ap = ampm[2]!.toLowerCase();
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    return padHhmm(h, 0);
  }

  const clock = t.match(/\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/);
  if (clock) {
    return padHhmm(Number(clock[1]), Number(clock[2]));
  }

  // um 15 Uhr / at 15 / 15 Uhr
  const uhr =
    t.match(/\b(?:at|um)\s+([01]?\d|2[0-3])(?::([0-5]\d))?\s*(?:uhr|am|pm)?\b/i) ||
    t.match(/\b([01]?\d|2[0-3])\s*uhr\b/i);
  if (uhr) {
    let h = Number(uhr[1]);
    const m = uhr[2] ? Number(uhr[2]) : 0;
    const ap = (uhr[3] ?? "").toLowerCase();
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    return padHhmm(h, m);
  }

  // um drei / at three
  const word = t.match(
    /\b(?:at|um)\s+(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|eins|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf)\b/i,
  );
  if (word) {
    let h = WORD_HOUR[word[1]!.toLowerCase()] ?? 0;
    // DE "um drei" without am/pm → afternoon if ≤ 7
    if (h > 0 && h < 8) h += 12;
    if (/\bpm\b|nachmittag|abend/i.test(t) && h < 12) h += 12;
    return padHhmm(h, 0);
  }

  return undefined;
}

function extractRelative(t: string): string | undefined {
  const m = t.match(
    /\bin\s+(\d+|eine?|one|two|zwei|drei|three)\s+(minuten?|minutes?|mins?|stunden?|hours?|hrs?|h)\b/i,
  );
  if (!m) return undefined;
  const raw = m[1]!.toLowerCase();
  const n =
    /^\d+$/.test(raw)
      ? Number(raw)
      : /^(eine?|one)$/.test(raw)
        ? 1
        : /^(two|zwei)$/.test(raw)
          ? 2
          : /^(three|drei)$/.test(raw)
            ? 3
            : NaN;
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const unit = m[2]!.toLowerCase();
  if (/min/.test(unit)) return `in ${n}m`;
  return `in ${n}h`;
}

const WORD_DUR: Record<string, number> = {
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

/** Mirror of regexFallback.parseDurationMinutes (kept local to avoid cycles). */
function extractDurationMin(t: string): number | undefined {
  let n: number | undefined;
  if (/\b(half an hour|halbe stunde|halbe std)\b/.test(t)) n = 30;
  else if (/\banderthalb\s*(stunden?|std)\b/.test(t)) n = 90;
  else {
    const hrs = t.match(/(\d{1,2}(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours|std|stunde|stunden)\b/);
    const word = t.match(
      /\b(a|an|one|two|three|ein|eine|einer|einen|zwei|drei)\s+(?:hours?|stunden?|stunde)\b/,
    );
    const mins = t.match(
      /(\d{1,3})\s*[-]?\s*(?:min|mins|minute|minutes|minuten|minütig\w*|minuetig\w*)\b/,
    );
    if (hrs) n = Math.round(Number(hrs[1]) * 60);
    else if (word) n = WORD_DUR[word[1]!]! * 60;
    else if (mins) n = Number(mins[1]);
  }
  return n !== undefined && n >= 5 && n <= 480 ? n : undefined;
}

/**
 * Extract temporal slots from free-form EN/DE text.
 * Prefer concrete dayIso over range when both appear; range wins for week/weekend overview asks.
 */
export function extractTemporalSlots(
  text: string,
  now: Date,
  tz: string = DEFAULT_TZ,
): TemporalSlots {
  const t = norm(text);
  if (!t) return {};

  const out: TemporalSlots = {};

  const range = extractRange(t);
  if (range) out.range = range;

  const daypart = extractDaypart(t);
  if (daypart) out.daypart = daypart;

  const time = extractTime(t);
  if (time) out.time = time;

  const durationMin = extractDurationMin(t);
  if (durationMin != null) out.durationMin = durationMin;

  const relative = extractRelative(t);
  if (relative) out.relative = relative;

  // Day resolution order: absolute date → relative day → weekday (incl. possessives/compounds)
  // Skip pinning a weekday dayIso when the ask is a week/weekend overview.
  if (range !== "week" && range !== "weekend" && range !== "next_week") {
    const abs = extractAbsoluteDate(t, now, tz);
    const rel = extractRelativeDay(t, now, tz);
    const wd = extractWeekdayIso(t, now, tz);
    out.dayIso = abs ?? rel ?? wd;
  } else if (range === "next_week") {
    // Anchor next_week to +7 days from today for consumers that need a dayIso.
    out.dayIso = addDaysToIsoDate(localDateInTz(now, tz), 7);
  }

  // tonight without other day → today + evening
  if (/\btonight\b/i.test(t) && !out.dayIso && !out.range) {
    out.dayIso = localDateInTz(now, tz);
    out.daypart = out.daypart ?? "evening";
  }

  // Compound weekday glued without word boundary after stem — retry if dayIso missing
  if (!out.dayIso && !out.range) {
    const glued = t.match(
      /\b(montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)(vormittag|nachmittag|abend)\b/i,
    );
    if (glued) {
      const dow = WEEKDAY_MAP[glued[1]!.toLowerCase()];
      if (dow !== undefined) out.dayIso = nextWeekdayIso(now, dow, tz);
      if (!out.daypart) {
        const part = glued[2]!.toLowerCase();
        out.daypart =
          part === "vormittag" ? "morning" : part === "nachmittag" ? "afternoon" : "evening";
      }
    }
  }

  void DAYPART_RE; // keep pattern available for future consumers
  return out;
}

/** True when any temporal cue was found. */
export function hasTemporalSlots(slots: TemporalSlots): boolean {
  return Boolean(
    slots.dayIso ||
      slots.range ||
      slots.daypart ||
      slots.time ||
      slots.durationMin ||
      slots.relative,
  );
}

/** Map slots to a daily_briefing `date` arg (token or ISO). */
export function briefingDateFromSlots(slots: TemporalSlots): string | undefined {
  if (slots.range === "weekend") return "weekend";
  if (slots.range === "week") return "week";
  if (slots.range === "next_week") return slots.dayIso ?? "next week";
  return slots.dayIso;
}
