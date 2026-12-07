import type { ActionCard } from "../schemas.ts";
import type { NormalizedEvent } from "../schemas.ts";
import { detectConflicts } from "../calendarSync.ts";
import { DEFAULT_ATHLETE_PROFILE, type AthleteProfile } from "./profile.ts";
import {
  addDaysToIsoDate,
  DEFAULT_TZ,
  formatTimeInTz,
  localDateInTz,
  weekdayInTz,
  zonedLocalToUtc,
} from "./time.ts";
import { parseDurationMinutes } from "./tools/regexFallback.ts";

/** Minutes after now before the first suggested slot may start. */
export const SLOT_BUFFER_MINUTES = 15;

export interface MeetingProposal {
  title: string;
  durationMinutes: number;
  /** Preferred window hints from parse */
  dayHint?: "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday" | "sunday" | "tomorrow";
  partOfDay?: "morning" | "afternoon" | "evening";
  withWhom?: string;
  suggestedSlots: Array<{ start: string; end: string }>;
  conflicts: Array<{ slotStart: string; note: string }>;
  /** What the user actually stated vs defaults we guessed. */
  stated: {
    title: boolean;
    duration: boolean;
    when: boolean;
    withWhom: boolean;
  };
}

/** Fields to collect before proposing create_event (optional ones can Skip). */
export type MeetingIntakeField = "duration" | "slot" | "title" | "attendees" | "location";

export interface MeetingIntake {
  proposal: MeetingProposal;
  /** Pre-filled draft values for the form. */
  draft: {
    title: string;
    durationMinutes: number;
    start?: string;
    end?: string;
    attendees: string;
    location: string;
    conferenceLink: string;
  };
  /** Required before Propose. */
  required: MeetingIntakeField[];
  /** Optional — show Skip. */
  optional: MeetingIntakeField[];
  /** Human questions Iselle should ask. */
  questions: string[];
}

export interface ParseMeetingInput {
  text: string;
  events: NormalizedEvent[];
  profile?: AthleteProfile;
  now?: Date;
  /** How many free slots to propose */
  slotCount?: number;
  /** Prefer this YYYY-MM-DD (Europe/Berlin) over NL day hints when set. */
  targetDateIso?: string;
}

const DAY_MAP: Record<string, MeetingProposal["dayHint"]> = {
  monday: "monday",
  tuesday: "tuesday",
  wednesday: "wednesday",
  thursday: "thursday",
  friday: "friday",
  saturday: "saturday",
  sunday: "sunday",
  mon: "monday",
  tue: "tuesday",
  wed: "wednesday",
  thu: "thursday",
  fri: "friday",
};

/**
 * Parse NL like "Coffee with my manager next Tuesday afternoon, 45 min"
 * and suggest free slots that don't overlap either calendar.
 */
export function parseMeetingRequest(input: ParseMeetingInput): MeetingProposal {
  const profile = input.profile ?? DEFAULT_ATHLETE_PROFILE;
  const now = input.now ?? new Date();
  const text = input.text.trim();
  const lower = text.toLowerCase();

  const parsedDur = parseDurationMinutes(lower);
  let durationMinutes = parsedDur ?? 30;
  const durationStated = parsedDur != null;

  let targetDateIso =
    input.targetDateIso && /^\d{4}-\d{2}-\d{2}/.test(input.targetDateIso)
      ? input.targetDateIso.slice(0, 10)
      : (() => {
          const m = lower.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
          return m?.[1];
        })();
  if (!targetDateIso && /\btoday\b|\bheute\b/.test(lower)) {
    targetDateIso = localDateInTz(now);
  }

  let dayHint: MeetingProposal["dayHint"];
  if (!targetDateIso) {
    if (/\btomorrow\b|\bmorgen\b/.test(lower)) dayHint = "tomorrow";
    else {
      for (const [k, v] of Object.entries(DAY_MAP)) {
        if (new RegExp(`\\b${k}\\b`).test(lower)) {
          dayHint = v;
          break;
        }
      }
    }
  }

  let partOfDay: MeetingProposal["partOfDay"] | undefined;
  if (/\bmorning\b/.test(lower)) partOfDay = "morning";
  else if (/\bevening\b/.test(lower)) partOfDay = "evening";
  else if (/\bafternoon\b/.test(lower)) partOfDay = "afternoon";
  else partOfDay = "afternoon"; // default search window

  const partStated = /\b(morning|afternoon|evening)\b/.test(lower);
  const whenStated = Boolean(targetDateIso) || Boolean(dayHint) || partStated;

  let withWhom: string | undefined;
  const withMatch = lower.match(/\bwith\s+(?:my\s+)?([a-z][a-z\s.]{1,40}?)(?:,|\s+\d|\s+next|\s+on|\s+tuesday|\s+monday|\s+tomorrow|$)/i);
  if (/manager/.test(lower)) withWhom = profile.managerName;
  else if (withMatch) withWhom = withMatch[1]!.trim().replace(/\s+/g, " ");

  const title = buildTitle(lower, withWhom, profile);
  const titleStated = title !== "Meeting" || Boolean(withWhom) || /coffee|sync|call/.test(lower);

  const suggestedSlots = findFreeSlots({
    events: input.events,
    now,
    durationMinutes,
    dayHint,
    partOfDay,
    targetDateIso,
    count: input.slotCount ?? 3,
  });

  const conflicts: MeetingProposal["conflicts"] = [];
  for (const slot of suggestedSlots) {
    const fake: NormalizedEvent = {
      source: "google",
      accountId: "probe",
      sourceEventId: `probe_${slot.start}`,
      iCalUID: `probe_${slot.start}@chief`,
      title,
      start: slot.start,
      end: slot.end,
      timeZone: "Europe/Berlin",
      isAllDay: false,
      attendees: [],
      status: "confirmed",
      sequence: 0,
      lastModified: now.toISOString(),
    };
    const hits = detectConflicts([
      ...input.events.filter((e) => e.status !== "cancelled"),
      fake,
    ]).filter(
      (h) => h.eventIdA === fake.sourceEventId || h.eventIdB === fake.sourceEventId,
    );
    if (hits.length) {
      const other =
        hits[0]!.eventIdA === fake.sourceEventId ? hits[0]!.eventIdB : hits[0]!.eventIdA;
      conflicts.push({
        slotStart: slot.start,
        note: `Overlaps ${other}`,
      });
    }
  }

  return {
    title,
    durationMinutes,
    dayHint,
    partOfDay,
    withWhom,
    suggestedSlots: suggestedSlots.filter((s) => !conflicts.some((c) => c.slotStart === s.start)),
    conflicts,
    stated: {
      title: titleStated,
      duration: durationStated,
      when: whenStated,
      withWhom: Boolean(withWhom),
    },
  };
}

function buildTitle(lower: string, withWhom: string | undefined, profile: AthleteProfile): string {
  if (/coffee/.test(lower)) return withWhom ? `Coffee with ${withWhom}` : "Coffee";
  if (/sync|meeting|call/.test(lower) && withWhom) return `Sync with ${withWhom}`;
  if (withWhom) return `Meeting with ${withWhom}`;
  if (/manager/.test(lower)) return `Sync with ${profile.managerName}`;
  return "Meeting";
}

/** Build intake form model — ask for missing details before approval-gated create. */
export function buildMeetingIntake(proposal: MeetingProposal): MeetingIntake {
  const questions: string[] = [];
  if (!proposal.stated.duration) questions.push("How long should the meeting be?");
  questions.push(
    proposal.suggestedSlots.length
      ? "Which free slot should it start?"
      : "I couldn’t find a free slot in that window — pick another day or duration.",
  );
  if (!proposal.stated.title) questions.push("What should we call this meeting?");
  questions.push("Any attendees to invite? (optional)");
  questions.push("Location or video link? (optional)");

  return {
    proposal,
    draft: {
      title: proposal.stated.title ? proposal.title : "",
      durationMinutes: proposal.durationMinutes,
      start: undefined,
      end: undefined,
      attendees: proposal.withWhom ?? "",
      location: "",
      conferenceLink: "",
    },
    required: ["duration", "slot", "title"],
    optional: ["attendees", "location"],
    questions,
  };
}

export interface MeetingIntakeAnswer {
  title: string;
  durationMinutes: number;
  start: string;
  end: string;
  attendees?: string;
  location?: string;
  conferenceLink?: string;
}

/** Google Calendar rejects non-email attendees — keep names out of the API payload. */
export function googleCalendarAttendees(raw: string[] | string | undefined): string[] {
  const list = Array.isArray(raw)
    ? raw
    : String(raw ?? "")
        .split(/[,;]/)
        .map((s) => s.trim())
        .filter(Boolean);
  return [
    ...new Set(
      list
        .map((s) => s.trim())
        .filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(s)),
    ),
  ];
}

/** Turn filled intake answers into an approval-gated create_event card. */
export function meetingIntakeToActionCard(answer: MeetingIntakeAnswer): ActionCard {
  const attendeeList = googleCalendarAttendees(answer.attendees);
  const when =
    answer.start && !Number.isNaN(new Date(answer.start).getTime())
      ? `${formatTimeInTz(answer.start)}–${formatTimeInTz(answer.end)} Europe/Berlin`
      : "";
  const location = answer.location?.trim();
  const conferenceLink = answer.conferenceLink?.trim();
  return {
    type: "create_event",
    title: answer.title.trim() || "Meeting",
    summary: `${answer.durationMinutes} min${when ? ` · ${when}` : ""} · Google Calendar`,
    payload: {
      title: answer.title.trim() || "Meeting",
      durationMinutes: answer.durationMinutes,
      start: answer.start,
      end: answer.end,
      timeZone: "Europe/Berlin",
      /** Iselle always books on the connected Gmail calendar — never Outlook. */
      provider: "google",
      calendar: "google",
      attendees: attendeeList,
      ...(location ? { location } : {}),
      ...(conferenceLink ? { conferenceLink } : {}),
    },
    status: "proposed",
    sources: [],
  };
}

/** Snap an instant up to the next 15-minute mark (Europe/Berlin wall clock). */
export function snapUpToQuarterHour(ms: number, tz = DEFAULT_TZ): number {
  const d = new Date(ms);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const bag: Record<string, string> = {};
  for (const p of parts) if (p.type !== "literal") bag[p.type] = p.value;
  let y = Number(bag.year);
  let m = Number(bag.month);
  let day = Number(bag.day);
  let h = Number(bag.hour);
  let min = Number(bag.minute);
  const onMark = zonedLocalToUtc(y, m, day, h, min, tz).getTime();
  const rem = min % 15;
  // Already exactly on :00/:15/:30/:45 (or only seconds past) → that minute
  if (rem === 0 && ms <= onMark + 999) return onMark;
  if (rem === 0) {
    min += 15;
  } else {
    min += 15 - rem;
  }
  if (min >= 60) {
    min -= 60;
    h += 1;
  }
  if (h >= 24) {
    h -= 24;
    const next = addDaysToIsoDate(
      `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
      1,
    );
    const [ny, nm, nd] = next.split("-").map(Number);
    y = ny!;
    m = nm!;
    day = nd!;
  }
  return zonedLocalToUtc(y, m, day, h, min, tz).getTime();
}

/** True when YYYY-MM-DD is strictly before today in tz. */
export function isPastCalendarDay(dateIso: string, now: Date, tz = DEFAULT_TZ): boolean {
  return dateIso.slice(0, 10) < localDateInTz(now, tz);
}

/** First non-cancelled event overlapping [start, end). */
export function findOverlappingEvent(
  events: NormalizedEvent[],
  startIso: string,
  endIso: string,
): NormalizedEvent | undefined {
  const s = new Date(startIso).getTime();
  const e = new Date(endIso).getTime();
  if (Number.isNaN(s) || Number.isNaN(e)) return undefined;
  return events.find((ev) => {
    if (ev.status === "cancelled" || ev.isAllDay) return false;
    const es = new Date(ev.start).getTime();
    const ee = new Date(ev.end).getTime();
    return s < ee && e > es;
  });
}

function parseHHMM(token: string | undefined): { h: number; m: number } | null {
  if (!token) return null;
  const m = token.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!m) return null;
  return { h: Number(m[1]), m: Number(m[2]) };
}

/**
 * Free slots after now (+ buffer), snapped up, Berlin windows.
 * Skips past calendar days. Never returns a start <= now.
 * Optional earliest/latest (HH:MM Berlin) clamp the search window;
 * exclude skips already-offered starts (HH:MM).
 */
export function findFreeSlots(opts: {
  events: NormalizedEvent[];
  now: Date;
  durationMinutes: number;
  dayHint?: MeetingProposal["dayHint"];
  partOfDay?: MeetingProposal["partOfDay"];
  targetDateIso?: string;
  count: number;
  /** Floor buffer after now (default SLOT_BUFFER_MINUTES). */
  bufferMinutes?: number;
  /** Earliest start HH:MM Europe/Berlin (inclusive). */
  earliest?: string;
  /** Latest start+duration must be ≤ this HH:MM Europe/Berlin. */
  latest?: string;
  /** Skip these HH:MM starts (already offered). */
  exclude?: string[];
}): Array<{ start: string; end: string }> {
  const tz = DEFAULT_TZ;
  const todayIso = localDateInTz(opts.now, tz);
  if (opts.targetDateIso && isPastCalendarDay(opts.targetDateIso, opts.now, tz)) {
    return [];
  }
  let days = candidateDays(opts.now, opts.dayHint, opts.targetDateIso);
  // Drop past days from unhinted scans
  days = days.filter((d) => localDateInTz(d, tz) >= todayIso);

  const windows = partWindows(opts.partOfDay);
  const busy = opts.events
    .filter((e) => e.status !== "cancelled" && !e.isAllDay)
    .map((e) => ({ start: new Date(e.start).getTime(), end: new Date(e.end).getTime() }))
    .sort((a, b) => a.start - b.start);

  const slots: Array<{ start: string; end: string }> = [];
  const durMs = opts.durationMinutes * 60_000;
  const bufferMs = (opts.bufferMinutes ?? SLOT_BUFFER_MINUTES) * 60_000;
  const floor = opts.now.getTime() + bufferMs;
  const exclude = new Set((opts.exclude ?? []).map((s) => s.trim()));
  const earliest = parseHHMM(opts.earliest);
  const latest = parseHHMM(opts.latest);

  for (const day of days) {
    const iso = localDateInTz(day, tz);
    if (iso < todayIso) continue;
    const [y, m, d] = iso.split("-").map(Number);

    const dayWindows =
      earliest || latest
        ? [
            {
              startH: earliest?.h ?? 8,
              startM: earliest?.m ?? 0,
              endH: latest?.h ?? 21,
              endM: latest?.m ?? 0,
            },
          ]
        : windows;

    for (const win of dayWindows) {
      const windowStart = zonedLocalToUtc(y!, m!, d!, win.startH, win.startM, tz);
      const windowEnd = zonedLocalToUtc(y!, m!, d!, win.endH, win.endM, tz);

      let cursor = Math.max(windowStart.getTime(), floor);
      cursor = snapUpToQuarterHour(cursor, tz);
      const endBound = windowEnd.getTime();
      while (cursor + durMs <= endBound && slots.length < opts.count) {
        if (cursor < floor) {
          cursor = snapUpToQuarterHour(floor, tz);
          continue;
        }
        const slotEnd = cursor + durMs;
        const label = formatTimeInTz(new Date(cursor).toISOString(), tz);
        if (exclude.has(label)) {
          cursor = snapUpToQuarterHour(cursor + 15 * 60_000, tz);
          continue;
        }
        const overlaps = busy.some((b) => cursor < b.end && slotEnd > b.start);
        if (!overlaps) {
          slots.push({ start: new Date(cursor).toISOString(), end: new Date(slotEnd).toISOString() });
          cursor = snapUpToQuarterHour(slotEnd + 15 * 60_000, tz);
        } else {
          const blocker = busy.find((b) => cursor < b.end && slotEnd > b.start);
          cursor = snapUpToQuarterHour(
            (blocker ? blocker.end : cursor) + 5 * 60_000,
            tz,
          );
        }
      }
      if (slots.length >= opts.count) return slots;
    }
  }
  return slots;
}

function candidateDays(
  now: Date,
  hint?: MeetingProposal["dayHint"],
  targetDateIso?: string,
): Date[] {
  const tz = DEFAULT_TZ;
  const out: Date[] = [];
  const todayIso = localDateInTz(now, tz);
  if (targetDateIso && /^\d{4}-\d{2}-\d{2}/.test(targetDateIso)) {
    const iso = targetDateIso.slice(0, 10);
    const [y, m, d] = iso.split("-").map(Number);
    return [zonedLocalToUtc(y!, m!, d!, 12, 0, tz)];
  }
  if (hint === "tomorrow") {
    const next = addDaysToIsoDate(todayIso, 1);
    const [y, m, d] = next.split("-").map(Number);
    return [zonedLocalToUtc(y!, m!, d!, 12, 0, tz)];
  }
  if (hint) {
    const want = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].indexOf(hint);
    for (let i = 1; i <= 14; i++) {
      const iso = addDaysToIsoDate(todayIso, i);
      const [y, m, d] = iso.split("-").map(Number);
      const noon = zonedLocalToUtc(y!, m!, d!, 12, 0, tz);
      if (weekdayInTz(noon, tz) === want) {
        out.push(noon);
        if (out.length >= 2) break;
      }
    }
    return out;
  }
  // Include today (i = 0) so "schedule for today" / unhinted searches can use today.
  for (let i = 0; i <= 7; i++) {
    const iso = addDaysToIsoDate(todayIso, i);
    const [y, m, d] = iso.split("-").map(Number);
    const noon = zonedLocalToUtc(y!, m!, d!, 12, 0, tz);
    const dow = weekdayInTz(noon, tz);
    if (dow === 0 || dow === 6) continue;
    out.push(noon);
    if (out.length >= 5) break;
  }
  return out;
}

/** Continuous Berlin dayparts (end is exclusive bound for start+duration). */
function partWindows(
  part?: MeetingProposal["partOfDay"],
): Array<{ startH: number; startM: number; endH: number; endM: number }> {
  if (part === "morning") return [{ startH: 8, startM: 0, endH: 12, endM: 0 }];
  if (part === "afternoon") return [{ startH: 12, startM: 0, endH: 18, endM: 0 }];
  if (part === "evening") return [{ startH: 18, startM: 0, endH: 21, endM: 0 }];
  // Full remaining day when no part specified
  return [
    { startH: 8, startM: 0, endH: 12, endM: 0 },
    { startH: 12, startM: 0, endH: 18, endM: 0 },
    { startH: 18, startM: 0, endH: 21, endM: 0 },
  ];
}

/** Turn a proposal into an approval-gated action card (first free slot). Prefer intake UI for vague asks. */
export function meetingProposalToActionCard(proposal: MeetingProposal): ActionCard {
  const slot = proposal.suggestedSlots[0];
  return meetingIntakeToActionCard({
    title: proposal.title,
    durationMinutes: proposal.durationMinutes,
    start: slot?.start ?? "",
    end: slot?.end ?? "",
    attendees: proposal.withWhom,
  });
}
