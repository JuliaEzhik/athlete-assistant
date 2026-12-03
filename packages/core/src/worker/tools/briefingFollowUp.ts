import { DEFAULT_TZ, localPartsInTz, nextWeekdayIso } from "../time.ts";
import { lastAssistantText, type RecentTurn } from "./contextRoute.ts";
import { normalizeIntentText, type RegexRoute, wantsDailyBriefing } from "./regexFallback.ts";

export function lastUserText(recentTurns?: RecentTurn[]): string | undefined {
  if (!recentTurns?.length) return undefined;
  for (let i = recentTurns.length - 1; i >= 0; i--) {
    const t = recentTurns[i];
    if (t?.role === "user" && t.text?.trim()) return t.text;
  }
  return undefined;
}

/** Prior turn was a day briefing (or user asked for one). */
export function wasBriefingContext(recentTurns?: RecentTurn[]): boolean {
  const lastAsst = lastAssistantText(recentTurns);
  if (lastAsst) {
    const first = lastAsst.split("\n")[0]?.trim() ?? "";
    if (/^(Today|Tomorrow)\s·/i.test(first)) return true;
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
  if (/\btomorrow\b|\bmorgen\b/.test(text)) return "tomorrow";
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
  for (const [re, target] of weekdays) {
    if (re.test(text)) return nextWeekdayIso(now, target, DEFAULT_TZ);
  }

  return null;
}

function formatYmd(year: number, month: number, day: number): string {
  const mm = String(month + 1).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${year}-${mm}-${dd}`;
}

function isBriefingExcludedFollowUp(text: string): boolean {
  return /\b(remind|draft|reply|free slot|meeting with|track|move|reschedule|verschieb)\b/.test(
    text,
  );
}

/** Short continuations after a briefing: "and for 5th of december", "what about monday". */
export function isBriefingDayFollowUp(userText: string): boolean {
  const text = normalizeIntentText(userText);
  if (!text || text.length > 100) return false;
  if (isBriefingExcludedFollowUp(text)) return false;

  const dateArg = parseBriefingDateArg(text);
  if (!dateArg) return false;

  // Explicit continuation phrasing only — not every message that contains a date.
  return (
    /^(and|also|what about|how about|same for|same on|und|auch|was ist mit|wie sieht)\b/.test(
      text,
    ) || /^(for|on|am|für)\b/.test(text)
  );
}

/** Continue daily_briefing when the user shifts the day mid-conversation. */
export function resolveBriefingFollowUp(
  userText: string,
  recentTurns: RecentTurn[] | undefined,
  now: Date = new Date(),
): RegexRoute | null {
  if (!wasBriefingContext(recentTurns)) return null;
  if (!isBriefingDayFollowUp(userText)) return null;
  const date = parseBriefingDateArg(userText, now);
  if (!date) return null;
  return { tool: "daily_briefing", args: { date } };
}
