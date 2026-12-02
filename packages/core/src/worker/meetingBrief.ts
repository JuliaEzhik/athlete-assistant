import type { MeetingBriefDoc, MeetingBriefSource } from "../model.ts";
import type { NormalizedEvent, NormalizedMessage } from "../schemas.ts";
import { DEFAULT_ATHLETE_PROFILE, type AthleteProfile } from "./profile.ts";

export interface MeetingBriefMessage {
  message: NormalizedMessage;
  summary?: string;
  body?: string;
}

export interface MeetingBriefInput {
  event: Pick<
    NormalizedEvent,
    "sourceEventId" | "title" | "start" | "end" | "organizer" | "attendees" | "location"
  >;
  /** Inbox + sent messages for matching past threads. */
  messages: MeetingBriefMessage[];
  profile?: AthleteProfile;
  /** Editable goal; defaults from event type heuristics. */
  goal?: string;
  now?: Date;
}

function emailsOnEvent(event: MeetingBriefInput["event"]): string[] {
  const set = new Set<string>();
  if (event.organizer) set.add(event.organizer.toLowerCase());
  for (const a of event.attendees) set.add(a.toLowerCase());
  return [...set];
}

function messageTouches(message: NormalizedMessage, emails: string[]): boolean {
  const hay = [message.from, ...message.to, ...message.cc].map((e) => e.toLowerCase());
  return emails.some((e) => hay.some((h) => h === e || h.includes(e.split("@")[0]!) || e.includes(h.split("@")[0]!)));
}

function defaultGoal(event: MeetingBriefInput["event"], profile: AthleteProfile): string {
  const t = event.title.toLowerCase();
  if (/interview|media|studio/.test(t)) return "Stay on message; protect training load; confirm logistics only.";
  if (/camp|federation|squad|nominier/.test(t)) return "Confirm attendance/logistics; flag anything that hits rest blocks.";
  if (/sponsor|shoot|campaign|apex|hydro/.test(t)) return "Decide only what only she can decide; push contracts to manager.";
  if (/physio|medical/.test(t)) return "Be honest about load; book next slot if needed.";
  return `Walk out with a clear next step that protects ${profile.sport} prep.`;
}

function openPointsFrom(text: string): string[] {
  const points: string[] = [];
  if (/yes\/no|confirm|which works|available|verfügbar|attendance|fragebogen/i.test(text)) {
    points.push("Decision or confirmation still open");
  }
  if (/clause|contract|agreement|redline/i.test(text)) {
    points.push("Legal/contract item — manager should own");
  }
  if (/deadline|by friday|bis montag|abgabe/i.test(text)) {
    points.push("Time-bound ask in the thread");
  }
  if (/reschedule|moved|updated invite/i.test(text)) {
    points.push("Schedule change — confirm calendar is correct");
  }
  return points;
}

/**
 * Meeting prep brief (spec §8.4): who, past emails, open points, goal, sources.
 * Deterministic / local — cloud polish can wrap later.
 */
export function buildMeetingBrief(input: MeetingBriefInput): MeetingBriefDoc {
  const profile = input.profile ?? DEFAULT_ATHLETE_PROFILE;
  const now = input.now ?? new Date();
  const emails = emailsOnEvent(input.event).filter(
    (e) => !e.includes("lindgren") && e !== profile.managerEmail.toLowerCase(),
  );

  const related = input.messages
    .filter((m) => messageTouches(m.message, emails.length ? emails : [input.event.organizer ?? ""]))
    .sort((a, b) => b.message.receivedAt.localeCompare(a.message.receivedAt));

  const who = [
    ...new Set(
      [
        input.event.organizer,
        ...input.event.attendees,
        ...related.slice(0, 5).map((r) => r.message.from),
      ]
        .filter(Boolean)
        .map((e) => e!.toLowerCase())
        .filter((e) => !e.includes("lindgren")),
    ),
  ].slice(0, 6);

  const pastEmailIds = related.slice(0, 5).map((r) => r.message.sourceMessageId);

  const corpus = related
    .slice(0, 5)
    .map((r) => `${r.message.subject}\n${r.summary ?? ""}\n${r.body ?? r.message.snippet}`)
    .join("\n");

  let openPoints = openPointsFrom(`${input.event.title}\n${corpus}`);
  if (openPoints.length === 0) {
    openPoints = related.length
      ? ["Review latest thread before walking in"]
      : ["No prior emails found — ask who owns follow-ups"];
  }

  const sources: MeetingBriefSource[] = [
    { label: input.event.title, url: `#evt-${input.event.sourceEventId}` },
    ...related.slice(0, 4).map((r) => ({
      label: r.message.subject,
      messageId: r.message.sourceMessageId,
    })),
  ];

  return {
    eventId: input.event.sourceEventId,
    who,
    pastEmailIds,
    openPoints: openPoints.slice(0, 4),
    goal: input.goal ?? defaultGoal(input.event, profile),
    sources,
    confidence: related.length > 0 ? 0.78 : 0.55,
    createdAt: now.toISOString(),
  };
}
