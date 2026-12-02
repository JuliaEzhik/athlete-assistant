import type { BriefingConflict, BriefingDoc, BriefingTopEmail } from "../model.ts";
import type { MessageBucket, NormalizedEvent } from "../schemas.ts";
import type { CalendarConflict } from "../calendarSync.ts";
import { DEFAULT_ATHLETE_PROFILE, type AthleteProfile } from "./profile.ts";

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
  /** Day the briefing covers (local/UTC anchor). */
  date: Date;
  events: NormalizedEvent[];
  conflicts: CalendarConflict[];
  inbox: BriefingInboxItem[];
  profile?: AthleteProfile;
  now?: Date;
}

function dayBounds(date: Date): { start: Date; end: Date } {
  const start = new Date(date);
  start.setUTCHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 1);
  return { start, end };
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
}

function formatGap(startMs: number, endMs: number): string {
  const s = new Date(startMs).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
  const e = new Date(endMs).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
  const mins = Math.round((endMs - startMs) / 60_000);
  return `${s}–${e} (${mins} min free)`;
}

/** Find protectable free windows ≥ 45 min between 07:00–21:00 UTC on that day. */
export function findRestGaps(events: NormalizedEvent[], date: Date): string[] {
  const { start, end } = dayBounds(date);
  const windowStart = start.getTime() + 7 * 3600_000;
  const windowEnd = start.getTime() + 21 * 3600_000;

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
    if (b.start - cursor >= 45 * 60_000) gaps.push(formatGap(cursor, b.start));
    cursor = Math.max(cursor, b.end);
  }
  if (windowEnd - cursor >= 45 * 60_000) gaps.push(formatGap(cursor, windowEnd));
  return gaps.slice(0, 4);
}

/**
 * Deterministic daily briefing (spec §8.3) — schedule, conflicts, top emails,
 * deadlines, rest gaps. Every email item carries a messageId source.
 */
export function buildDailyBriefing(input: DailyBriefingInput): BriefingDoc {
  const profile = input.profile ?? DEFAULT_ATHLETE_PROFILE;
  const now = input.now ?? input.date;
  const { start, end } = dayBounds(input.date);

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

  const scheduleBits =
    todayOnly.length === 0
      ? [`No fixed appointments today for ${profile.name.split(" ")[0]}.`]
      : todayOnly.slice(0, 6).map((e) => `${formatTime(e.start)} ${e.title}`);

  const conflictNotes: BriefingConflict[] = input.conflicts
    .filter((c) => {
      const t = new Date(c.overlapStart).getTime();
      return t >= start.getTime() && t < end.getTime() + 3 * 86400_000;
    })
    .slice(0, 5)
    .map((c) => ({
      eventIds: [c.eventIdA, c.eventIdB],
      note: `Overlap ${formatTime(c.overlapStart)}–${formatTime(c.overlapEnd)}`,
    }));

  const topPool = input.inbox
    .filter((i) => i.bucket === "needs_you" || i.bucket === "needs_manager")
    .sort((a, b) => {
      const rank = (x: BriefingInboxItem) =>
        (x.bucket === "needs_you" ? 2 : 1) + (x.deadlines.length ? 1 : 0);
      return rank(b) - rank(a) || b.receivedAt.localeCompare(a.receivedAt);
    });

  const topEmails: BriefingTopEmail[] = topPool.slice(0, 3).map((i) => ({
    messageId: i.messageId,
    summary: i.summary.length > 120 ? `${i.summary.slice(0, 117)}…` : i.summary,
  }));

  const deadlines = [
    ...new Set(
      input.inbox
        .flatMap((i) => i.deadlines.map((d) => `${d} · ${i.subject}`))
        .concat(
          input.inbox
            .filter((i) => i.bucket === "needs_you" && /deadline|by friday|bis montag/i.test(i.summary))
            .map((i) => i.summary),
        ),
    ),
  ].slice(0, 5);

  let restGaps = findRestGaps(input.events, input.date);
  if (restGaps.length === 0) {
    const tomorrow = new Date(input.date);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    restGaps = findRestGaps(input.events, tomorrow).map((g) => `Tomorrow ${g}`);
  }
  if (restGaps.length === 0) {
    restGaps = ["Day looks packed — protect any cancel as rest"];
  }

  return {
    date: start.toISOString().slice(0, 10),
    scheduleSummary: scheduleBits.join(" · "),
    conflicts: conflictNotes,
    topEmails,
    deadlines,
    restGaps,
    sourceMessageIds: topEmails.map((t) => t.messageId),
    createdAt: now.toISOString(),
  };
}
