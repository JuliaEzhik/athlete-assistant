import type { BriefingConflict, BriefingDoc, BriefingTopEmail } from "../model.ts";
import type { MessageBucket, NormalizedEvent } from "../schemas.ts";
import type { CalendarConflict } from "../calendarSync.ts";
import { DEFAULT_ATHLETE_PROFILE, type AthleteProfile } from "./profile.ts";
import { resolveDeadlineTextToIso } from "./tools/deadlineResolve.ts";
import {
  addDaysToIsoDate,
  dayBoundsInTz,
  DEFAULT_TZ,
  formatTimeInTz,
  localDateInTz,
  localPartsInTz,
  zonedLocalToUtc,
} from "./time.ts";

export type BriefingLang = "en" | "de";

export interface BriefingInboxItem {
  messageId: string;
  bucket: MessageBucket;
  summary: string;
  deadlines: string[];
  subject: string;
  from: string;
  receivedAt: string;
}

export interface DailyBriefingInput {
  /** Day the briefing covers (interpreted in timeZone). */
  date: Date;
  events: NormalizedEvent[];
  conflicts: CalendarConflict[];
  inbox: BriefingInboxItem[];
  profile?: AthleteProfile;
  now?: Date;
  timeZone?: string;
  lang?: BriefingLang;
  /**
   * When false (other-day plan), only include emails/deadlines due on that day.
   * Defaults to true when the briefing day is today.
   */
  includeAllInbox?: boolean;
  /**
   * "left / tonight / noch / heute Abend": only still-ahead items + tomorrow preview.
   * Hides the collapsed Earlier line.
   */
  aheadOnly?: boolean;
}

/** True for leftover / tonight-style day asks (EN + DE). */
export function wantsAheadOnlyBriefing(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t) return false;
  if (/\b(tonight|heute\s+abend)\b/i.test(t)) return true;
  if (/\b(what'?s|whats|anything|what is)\s+left\b/i.test(t)) return true;
  if (/\bleft\s+(today|tonight)\b/i.test(t)) return true;
  if (/\b(was steht|was liegt|was ist)\s+heute\s+noch\b/i.test(t)) return true;
  if (/\bheute\s+noch\b/i.test(t) && /\b(an|übrig|offen|termin)/i.test(t)) return true;
  if (/\bnoch\s+(heute|heute\s+abend)\b/i.test(t)) return true;
  return false;
}

function dayBounds(date: Date, tz: string): { start: Date; end: Date; isoDate: string } {
  return dayBoundsInTz(date, tz);
}

function formatTime(iso: string, tz: string): string {
  return formatTimeInTz(iso, tz);
}

/** Keep deadline “when” chips short enough to read on a phone card. */
export function shortDeadlineWhen(raw: string, max = 28): string {
  let text = raw.replace(/\s+/g, " ").trim();
  text = text.replace(/^(deadline:?\s*)/i, "");
  // Drop trailing filler after a clear time/day cue
  text = text.replace(/\s+or the slot goes to.*$/i, "");
  text = text.replace(/\s+please\b.*$/i, "");
  if (text.length <= max) return text || "Soon";
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > 12 ? cut.slice(0, space) : cut).trim()}…`;
}

export function shortDeadlineTitle(raw: string, max = 72): string {
  let text = raw.replace(/\s+/g, " ").trim();
  text = text.replace(/^re:\s*/i, "");
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > 24 ? cut.slice(0, space) : cut).trim()}…`;
}

/** Prefer the deadline string with the most concrete detail (time > weekday > length). */
export function pickMostSpecificDeadline(candidates: string[]): string | undefined {
  if (!candidates.length) return undefined;
  const score = (raw: string): number => {
    const t = raw.replace(/\s+/g, " ").trim();
    let s = t.length;
    if (/\b\d{1,2}[:.]\d{2}\b/.test(t) || /\b\d{1,2}\s*uhr\b/i.test(t)) s += 40;
    if (/\b\d{1,2}[./]\d{1,2}/.test(t)) s += 20;
    if (
      /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i.test(
        t,
      )
    ) {
      s += 10;
    }
    // Prefer explicit due markers over bare "bis … ausfüllen" filler.
    if (/\babgabe\b|\bdeadline\b|\bfällig\b|\bdue\b|\buntil\b|\bby\b/i.test(t)) s += 25;
    else if (/\bbis\b/i.test(t)) s += 5;
    if (/\b(ausfüllen|please|bitte)\b/i.test(t)) s -= 10;
    return s;
  };
  return [...candidates].sort((a, b) => score(b) - score(a) || b.length - a.length)[0];
}

export function senderDisplayName(from: string): string {
  const local = from.split("@")[0] ?? from;
  const name = local.replace(/[._]+/g, " ").trim() || from;
  return name.replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatEmailBriefLine(item: {
  from: string;
  subject: string;
  summary: string;
}): string {
  const sender = senderDisplayName(item.from);
  const subject = shortDeadlineTitle(item.subject, 64);
  let summary = item.summary.replace(/\s+/g, " ").trim();
  // Prefer a short gist, not a raw body dump of the subject.
  if (/^re:\s*/i.test(summary)) summary = summary.replace(/^re:\s*/i, "");
  if (summary.toLowerCase().startsWith(subject.toLowerCase())) {
    summary = summary.slice(subject.length).replace(/^[\s:—-]+/, "");
  }
  if (summary.length > 90) {
    const cut = summary.slice(0, 89);
    const space = cut.lastIndexOf(" ");
    summary = `${(space > 40 ? cut.slice(0, space) : cut).trim()}…`;
  }
  return summary
    ? `**${sender}** — ${subject}: ${summary}`
    : `**${sender}** — ${subject}`;
}

function formatDurationLabel(mins: number): string {
  if (mins >= 60 && mins % 60 === 0) return `${mins / 60} h`;
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h} h ${m} min`;
  }
  return `${mins} min`;
}

function formatGap(startMs: number, endMs: number, tz: string, lang: BriefingLang): string {
  const s = formatTimeInTz(new Date(startMs), tz);
  const e = formatTimeInTz(new Date(endMs), tz);
  const mins = Math.round((endMs - startMs) / 60_000);
  const prefix = lang === "de" ? "Frei" : "Free";
  return `${prefix} ${s}–${e} (${formatDurationLabel(mins)})`;
}

/** Find protectable free windows ≥ 45 min between 07:00–21:00 local on that day. */
export function findRestGaps(
  events: NormalizedEvent[],
  date: Date,
  tz: string = DEFAULT_TZ,
  lang: BriefingLang = "en",
): string[] {
  const { start, end, isoDate } = dayBounds(date, tz);
  const [y, m, d] = isoDate.split("-").map(Number);
  const windowStart = zonedLocalToUtc(y!, m!, d!, 7, 0, tz).getTime();
  const windowEnd = zonedLocalToUtc(y!, m!, d!, 21, 0, tz).getTime();

  const blocks = events
    .filter((e) => e.status !== "cancelled")
    .map((e) => ({
      start: Math.max(new Date(e.start).getTime(), windowStart),
      end: Math.min(new Date(e.end).getTime(), windowEnd),
    }))
    .filter((b) => b.end > b.start && b.start < end.getTime() && b.end > start.getTime())
    .sort((a, b) => a.start - b.start);

  const gaps: string[] = [];
  let cursor = windowStart;
  for (const b of blocks) {
    if (b.start - cursor >= 45 * 60_000) gaps.push(formatGap(cursor, b.start, tz, lang));
    cursor = Math.max(cursor, b.end);
  }
  if (windowEnd - cursor >= 45 * 60_000) gaps.push(formatGap(cursor, windowEnd, tz, lang));
  return gaps.slice(0, 4);
}

export function inboxNeedYouLine(count: number, lang: BriefingLang): string {
  return lang === "de" ? `Posteingang: ${count} brauchen dich` : `Inbox: ${count} need you`;
}

/** True when any deadline on the item resolves to `dayIso`. */
export function itemDueOnDay(
  item: BriefingInboxItem,
  dayIso: string,
  tz: string = DEFAULT_TZ,
): boolean {
  const anchor = new Date(item.receivedAt);
  for (const d of item.deadlines) {
    const due = resolveDeadlineTextToIso(d, anchor, tz);
    if (due === dayIso) return true;
  }
  if (/deadline|by friday|bis montag|fällig|due /i.test(item.summary)) {
    const whenMatch = item.summary.match(
      /(?:deadline:?\s*)?(by\s+[^.,;]+|bis\s+[^.,;]+|until\s+[^.,;]+|fällig\s+[^.,;]+)/i,
    );
    if (whenMatch?.[1]) {
      const due = resolveDeadlineTextToIso(whenMatch[1], anchor, tz);
      if (due === dayIso) return true;
    }
  }
  return false;
}

function collectDeadlineCandidates(item: BriefingInboxItem): string[] {
  const out = [...item.deadlines];
  if (
    item.deadlines.length === 0 &&
    item.bucket === "needs_you" &&
    /deadline|by friday|bis montag|fällig|due /i.test(item.summary)
  ) {
    const whenMatch = item.summary.match(
      /(?:deadline:?\s*)?(by\s+[^.,;]+|bis\s+[^.,;]+|until\s+[^.,;]+|fällig\s+[^.,;]+)/i,
    );
    if (whenMatch?.[1]) out.push(whenMatch[1]);
  }
  return out;
}

function formatScheduleLine(
  e: NormalizedEvent,
  tz: string,
  lang: BriefingLang,
): string {
  if (e.isAllDay) {
    const label = lang === "de" ? "Ganztägig" : "All day";
    return `${label} · ${e.title}`;
  }
  return `${formatTime(e.start, tz)} ${e.title}`;
}

function eventTitleById(
  events: NormalizedEvent[],
  id: string,
): string | undefined {
  return events.find((e) => e.sourceEventId === id)?.title;
}

function extractDeadlineClock(raw: string): { hour: number; minute: number } | null {
  const colon = raw.match(/\b(\d{1,2})[:.](\d{2})\b/);
  if (colon) {
    const hour = Number(colon[1]);
    const minute = Number(colon[2]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return { hour, minute };
    }
  }
  const uhr = raw.match(/\b(\d{1,2})\s*uhr\b/i);
  if (uhr) {
    const hour = Number(uhr[1]);
    if (hour >= 0 && hour <= 23) return { hour, minute: 0 };
  }
  return null;
}

function formatDeadlineLine(
  when: string,
  subject: string,
  opts: {
    dueIso: string | null;
    receivedAt: string;
    now: Date;
    tz: string;
    lang: BriefingLang;
    briefingDayIso: string;
  },
): string {
  const { dueIso, now, tz, lang, briefingDayIso } = opts;
  const todayIso = localDateInTz(now, tz);
  const clock = extractDeadlineClock(when);
  const base = `${when} · ${subject}`;

  // Only mark overdue relative to "today" briefings / due on the briefing day.
  if (!dueIso) return base;

  if (dueIso < todayIso && briefingDayIso === todayIso) {
    if (clock) {
      const hh = String(clock.hour).padStart(2, "0");
      const mm = String(clock.minute).padStart(2, "0");
      return lang === "de"
        ? `überfällig seit ${hh}:${mm} · ${subject}`
        : `overdue since ${hh}:${mm} · ${subject}`;
    }
    return lang === "de" ? `überfällig · ${subject}` : `overdue · ${subject}`;
  }

  if (dueIso === todayIso && clock && briefingDayIso === todayIso) {
    const [y, m, d] = dueIso.split("-").map(Number);
    const dueMs = zonedLocalToUtc(y!, m!, d!, clock.hour, clock.minute, tz).getTime();
    if (now.getTime() >= dueMs) {
      const hh = String(clock.hour).padStart(2, "0");
      const mm = String(clock.minute).padStart(2, "0");
      return lang === "de"
        ? `überfällig seit ${hh}:${mm} · ${subject}`
        : `overdue since ${hh}:${mm} · ${subject}`;
    }
  }

  return base;
}

function formatTomorrowPreview(
  events: NormalizedEvent[],
  tomorrowIso: string,
  tz: string,
  lang: BriefingLang,
): string {
  const { start, end } = dayBoundsInTz(
    zonedLocalToUtc(
      Number(tomorrowIso.slice(0, 4)),
      Number(tomorrowIso.slice(5, 7)),
      Number(tomorrowIso.slice(8, 10)),
      12,
      0,
      tz,
    ),
    tz,
  );
  const tomorrowEvents = events
    .filter((e) => {
      if (e.status === "cancelled") return false;
      const t = new Date(e.start).getTime();
      return t >= start.getTime() && t < end.getTime();
    })
    .sort((a, b) => a.start.localeCompare(b.start));

  const prefix = lang === "de" ? "Morgen" : "Tomorrow";
  if (tomorrowEvents.length === 0) {
    return lang === "de"
      ? `${prefix}: keine festen Termine`
      : `${prefix}: no fixed appointments`;
  }
  const bits = tomorrowEvents
    .slice(0, 3)
    .map((e) => formatScheduleLine(e, tz, lang));
  return `${prefix}: ${bits.join(" · ")}`;
}

/**
 * Deterministic daily briefing (spec §8.3) — schedule, conflicts, top emails,
 * deadlines, rest gaps. Every email item carries a messageId source.
 */
export function buildDailyBriefing(input: DailyBriefingInput): BriefingDoc {
  const profile = input.profile ?? DEFAULT_ATHLETE_PROFILE;
  const now = input.now ?? input.date;
  const tz = input.timeZone ?? DEFAULT_TZ;
  const lang: BriefingLang = input.lang ?? "en";
  const { start, end, isoDate } = dayBounds(input.date, tz);
  const todayIso = localDateInTz(now, tz);
  const isBriefingToday = isoDate === todayIso;
  const includeAllInbox = input.includeAllInbox ?? isBriefingToday;
  const aheadOnly = Boolean(input.aheadOnly) && isBriefingToday;
  const nowMs = now.getTime();
  const localHour = localPartsInTz(now, tz).hour;

  const dayEvents = input.events
    .filter((e) => {
      const t = new Date(e.start).getTime();
      return t >= start.getTime() && t < end.getTime() + 3 * 86400_000 && e.status !== "cancelled";
    })
    .sort((a, b) => a.start.localeCompare(b.start));

  const todayOnly = dayEvents.filter((e) => {
    const t = new Date(e.start).getTime();
    return t >= start.getTime() && t < end.getTime();
  });

  const dayLabel = start.toLocaleDateString(lang === "de" ? "de-DE" : "en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: tz,
  });
  const firstName = profile.name.split(" ")[0];

  let scheduleBits: string[];
  if (todayOnly.length === 0) {
    scheduleBits = [
      lang === "de"
        ? `Keine festen Termine am ${dayLabel} für ${firstName}.`
        : `No fixed appointments on ${dayLabel} for ${firstName}.`,
    ];
  } else if (isBriefingToday) {
    const done: NormalizedEvent[] = [];
    const ahead: NormalizedEvent[] = [];
    for (const e of todayOnly) {
      if (e.isAllDay) {
        ahead.push(e);
        continue;
      }
      const endMs = new Date(e.end).getTime();
      if (endMs <= nowMs) done.push(e);
      else ahead.push(e);
    }

    scheduleBits = [];
    if (!aheadOnly && done.length > 0) {
      const earlierLabel = lang === "de" ? "Früher" : "Earlier";
      const titles = done.map((e) => e.title).join(", ");
      scheduleBits.push(`${earlierLabel}: ${titles}`);
    }
    scheduleBits.push(...ahead.slice(0, 6).map((e) => formatScheduleLine(e, tz, lang)));

    const wantTomorrowPreview = aheadOnly || localHour >= 18;
    if (wantTomorrowPreview) {
      scheduleBits.push(
        formatTomorrowPreview(input.events, addDaysToIsoDate(isoDate, 1), tz, lang),
      );
    }

    if (scheduleBits.length === 0) {
      scheduleBits = [
        lang === "de"
          ? `Keine weiteren Termine heute für ${firstName}.`
          : `Nothing left today for ${firstName}.`,
      ];
    }
  } else {
    scheduleBits = todayOnly.slice(0, 6).map((e) => formatScheduleLine(e, tz, lang));
  }

  const conflictNotes: BriefingConflict[] = input.conflicts
    .filter((c) => {
      const t = new Date(c.overlapStart).getTime();
      // Daily briefing only surfaces overlaps that start on this day.
      return t >= start.getTime() && t < end.getTime();
    })
    .slice(0, 5)
    .map((c) => {
      const titleA = eventTitleById(input.events, c.eventIdA) ?? c.eventIdA;
      const titleB = eventTitleById(input.events, c.eventIdB) ?? c.eventIdB;
      const when =
        lang === "de"
          ? `Überlappung ${formatTime(c.overlapStart, tz)}–${formatTime(c.overlapEnd, tz)}`
          : `Overlap ${formatTime(c.overlapStart, tz)}–${formatTime(c.overlapEnd, tz)}`;
      return {
        eventIds: [c.eventIdA, c.eventIdB],
        note: `${when} · ${titleA} ↔ ${titleB}`,
      };
    });

  const needYouCount = input.inbox.filter((i) => i.bucket === "needs_you").length;

  const topPool = input.inbox
    .filter((i) => i.bucket === "needs_you" || i.bucket === "needs_manager")
    .filter((i) => includeAllInbox || itemDueOnDay(i, isoDate, tz))
    .sort((a, b) => {
      const rank = (x: BriefingInboxItem) =>
        (x.bucket === "needs_you" ? 2 : 1) + (x.deadlines.length ? 1 : 0);
      return rank(b) - rank(a) || b.receivedAt.localeCompare(a.receivedAt);
    });

  let topEmails: BriefingTopEmail[] = topPool.slice(0, 3).map((i) => ({
    messageId: i.messageId,
    summary: formatEmailBriefLine(i),
  }));

  // Other-day plans: no due emails → one-line inbox count (no raw inbox dump).
  if (!includeAllInbox && topEmails.length === 0) {
    topEmails = [
      {
        messageId: "",
        summary: inboxNeedYouLine(needYouCount, lang),
      },
    ];
  }

  // One deadline line per message (most specific string wins).
  const deadlineByMessage = new Map<
    string,
    { when: string; subject: string; dueIso: string | null; receivedAt: string }
  >();
  for (const i of input.inbox) {
    const candidates = collectDeadlineCandidates(i);
    const best = pickMostSpecificDeadline(candidates);
    if (!best) continue;
    if (!includeAllInbox && !itemDueOnDay(i, isoDate, tz)) continue;
    const dueIso = resolveDeadlineTextToIso(best, new Date(i.receivedAt), tz);
    deadlineByMessage.set(i.messageId, {
      when: shortDeadlineWhen(best),
      subject: shortDeadlineTitle(i.subject),
      dueIso,
      receivedAt: i.receivedAt,
    });
  }
  const deadlines = [...deadlineByMessage.values()]
    .map((d) =>
      formatDeadlineLine(d.when, d.subject, {
        dueIso: d.dueIso,
        receivedAt: d.receivedAt,
        now,
        tz,
        lang,
        briefingDayIso: isoDate,
      }),
    )
    .slice(0, 5);

  // Protect: gaps on this briefing day only — never fall back to "Tomorrow".
  let restGaps = findRestGaps(input.events, input.date, tz, lang);
  if (restGaps.length === 0) {
    restGaps = [
      isBriefingToday
        ? lang === "de"
          ? "Kein freier Block heute"
          : "No free block today"
        : lang === "de"
          ? "Kein freier Block"
          : "No free block",
    ];
  }

  return {
    date: isoDate,
    // Join with " • " so all-day "All day · Title" lines survive the handler split.
    scheduleSummary: scheduleBits.join(" • "),
    conflicts: conflictNotes,
    topEmails,
    deadlines,
    restGaps,
    sourceMessageIds: topEmails.map((t) => t.messageId).filter(Boolean),
    createdAt: now.toISOString(),
  };
}
