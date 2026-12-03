import type { ActionCard } from "../schemas.ts";
import type { NormalizedEvent } from "../schemas.ts";
import { detectConflicts } from "../calendarSync.ts";
import { DEFAULT_ATHLETE_PROFILE, type AthleteProfile } from "./profile.ts";
import {
  addDaysToIsoDate,
  DEFAULT_TZ,
  localDateInTz,
  weekdayInTz,
  zonedLocalToUtc,
} from "./time.ts";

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

  const durationMatch = lower.match(/(\d{1,3})\s*(min|minutes|mins|h|hr|hours)\b/);
  let durationMinutes = 45;
  const durationStated = Boolean(durationMatch);
  if (durationMatch) {
    const n = Number(durationMatch[1]);
    durationMinutes = /h/.test(durationMatch[2]!) ? n * 60 : n;
  }

  const targetDateIso =
    input.targetDateIso && /^\d{4}-\d{2}-\d{2}/.test(input.targetDateIso)
      ? input.targetDateIso.slice(0, 10)
      : (() => {
          const m = lower.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
          return m?.[1];
        })();

  let dayHint: MeetingProposal["dayHint"];
  if (!targetDateIso) {
    if (/\btomorrow\b/.test(lower)) dayHint = "tomorrow";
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

/** Turn filled intake answers into an approval-gated create_event card. */
export function meetingIntakeToActionCard(answer: MeetingIntakeAnswer): ActionCard {
  const attendeeList = (answer.attendees ?? "")
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    type: "create_event",
    title: answer.title.trim() || "Meeting",
    summary: `${answer.durationMinutes} min · ${answer.start.slice(0, 16).replace("T", " ")} UTC`,
    payload: {
      title: answer.title.trim() || "Meeting",
      durationMinutes: answer.durationMinutes,
      start: answer.start,
      end: answer.end,
      calendar: "google",
      attendees: attendeeList,
      location: answer.location?.trim() || undefined,
      conferenceLink: answer.conferenceLink?.trim() || undefined,
    },
    status: "proposed",
    sources: [],
  };
}

function findFreeSlots(opts: {
  events: NormalizedEvent[];
  now: Date;
  durationMinutes: number;
  dayHint?: MeetingProposal["dayHint"];
  partOfDay?: MeetingProposal["partOfDay"];
  targetDateIso?: string;
  count: number;
}): Array<{ start: string; end: string }> {
  const days = candidateDays(opts.now, opts.dayHint, opts.targetDateIso);
  const windows = partWindows(opts.partOfDay);
  const busy = opts.events
    .filter((e) => e.status !== "cancelled")
    .map((e) => ({ start: new Date(e.start).getTime(), end: new Date(e.end).getTime() }))
    .sort((a, b) => a.start - b.start);

  const slots: Array<{ start: string; end: string }> = [];
  const durMs = opts.durationMinutes * 60_000;

  const tz = DEFAULT_TZ;
  for (const day of days) {
    const iso = localDateInTz(day, tz);
    const [y, m, d] = iso.split("-").map(Number);
    for (const [wh, wm] of windows) {
      const windowStart = zonedLocalToUtc(y!, m!, d!, wh, wm, tz);
      const windowEnd = zonedLocalToUtc(y!, m!, d!, wh + 3, wm, tz);

      let cursor = Math.max(windowStart.getTime(), opts.now.getTime() + 30 * 60_000);
      const endBound = windowEnd.getTime();
      while (cursor + durMs <= endBound && slots.length < opts.count) {
        const slotEnd = cursor + durMs;
        const overlaps = busy.some((b) => cursor < b.end && slotEnd > b.start);
        if (!overlaps) {
          slots.push({ start: new Date(cursor).toISOString(), end: new Date(slotEnd).toISOString() });
          cursor = slotEnd + 15 * 60_000;
        } else {
          const blocker = busy.find((b) => cursor < b.end && slotEnd > b.start);
          cursor = blocker ? blocker.end + 5 * 60_000 : cursor + 15 * 60_000;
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
  for (let i = 1; i <= 7; i++) {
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

function partWindows(part?: MeetingProposal["partOfDay"]): Array<[number, number]> {
  if (part === "morning") return [[8, 0], [9, 30]];
  if (part === "evening") return [[17, 0], [18, 0]];
  return [[13, 0], [14, 30], [15, 30]];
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
