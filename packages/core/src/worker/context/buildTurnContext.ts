/**
 * Per-turn context block for the Iselle system prompt (phase c).
 * Builds structured text; routing behaviour unchanged until phase d/e.
 */

import type { CalendarConflict } from "../../calendarSync.ts";
import type { PersonDoc } from "../../model.ts";
import type { NormalizedEvent, NormalizedMessage } from "../../schemas.ts";
import { flattenLearnedRules, type AgentMemoryMap } from "../agentMemory.ts";
import type { AssistantContext } from "../assistantTypes.ts";
import type { BriefingInboxItem } from "../dailyBriefing.ts";
import {
  lessonToPromptLine,
  retrieveLessons,
  type LessonDoc,
} from "../lessons.ts";
import {
  DEFAULT_ATHLETE_PROFILE,
  type AthleteProfile,
} from "../profile.ts";
import { getStyleProfile, styleProfileToPromptLines } from "../styleProfile.ts";
import {
  DEFAULT_TZ,
  addDaysToIsoDate,
  dayBoundsInTz,
  formatTimeInTz,
  localDateInTz,
  localPartsInTz,
} from "../time.ts";

import type { PendingClarification } from "./clarifyTypes.ts";
import {
  buildLastResultPromptLines,
  type LastResult,
} from "./lastResult.ts";
import { formatLastCreatedEventPromptLine } from "../editEvent.ts";

export type { PendingClarification, ClarifyOption } from "./clarifyTypes.ts";
export type { LastResult, LastResultEmail, LastResultEvent } from "./lastResult.ts";

export interface ConversationFocus {
  focusedMessageId?: string;
  focusedEventId?: string;
  lastTool?: string;
  /** Structured pending ask_clarification (or legacy string). */
  pendingClarification?: PendingClarification | string;
  /** ISO YYYY-MM-DD (Europe/Berlin) of the day the last briefing/slot answer covered. */
  lastDate?: string;
  /** How many clarify questions asked for the current request (avoid loops). */
  clarifyCount?: number;
  /** Last clarify question text (for loop detection). */
  lastClarifyQuestion?: string;
  /** Structured emails/events from the last read-only list (briefing/recap/search). */
  lastResult?: LastResult;
  /** Guided Scheduler meeting-booking draft (one question per turn). */
  meetingDraft?: import("../meetingFlow.ts").MeetingDraft | null;
  /** Meeting draft parked while composing mail (“Back to the meeting”). */
  parkedMeetingDraft?: import("../meetingFlow.ts").MeetingDraft | null;
  /** Compose draft parked while handling a new_request (“Back to the draft”). */
  parkedComposeDraft?: import("../composeEmail.ts").ComposeDraft | null;
  /** Pending clarification parked while handling a new_request. */
  parkedPending?: PendingClarification | string | null;
  /** Meeting she just created — follow-ups like “make it 1 hour” refer to this. */
  lastCreatedEvent?: import("../editEvent.ts").LastCreatedEvent | null;
  /** Track-reply choose/confirm step (which email to watch). */
  pendingTrackReply?: import("../trackReply.ts").PendingTrackReply | null;
  /** Armed reply watches (no Approve card). */
  replyWatches?: import("../trackReply.ts").ReplyWatch[];
  /** Pending new-email compose draft. */
  composeDraft?: import("../composeEmail.ts").ComposeDraft | null;
  /** Last approved outgoing compose — only for explicit reuse. */
  lastSentEmail?: import("../composeEmail.ts").LastSentEmail | null;
  /** Approved (or test-seeded) reminders for list/cancel. */
  reminders?: Array<{ id: string; text: string; when: string }>;
  /** Open unsent reply draft for tone refine. */
  openReplyDraft?: { messageId: string; body: string } | null;
}

export interface TurnContextContact {
  name: string;
  email?: string;
  role?: string;
  org?: string;
}

export interface TurnContextLesson {
  text: string;
}

export interface BuildTurnContextInput {
  now?: Date;
  timeZone?: string;
  profile?: AthleteProfile;
  events: NormalizedEvent[];
  conflicts: CalendarConflict[];
  inbox?: BriefingInboxItem[];
  messages?: NormalizedMessage[];
  activeEmail?: AssistantContext["activeEmail"];
  contextRef?: string;
  focus?: ConversationFocus;
  contacts?: TurnContextContact[];
  /** Optional people store — cheap name match against userText (full find_contact is phase h). */
  people?: PersonDoc[];
  /** Explicit prompt lines (already retrieved). */
  lessons?: TurnContextLesson[];
  /** Full lesson store — retrieved by utterance when `lessons` not set. */
  lessonStore?: LessonDoc[];
  agentMemory?: AgentMemoryMap | null;
  userText?: string;
}

export interface TurnContext {
  nowLocal: string;
  weekday: string;
  timeZone: string;
  dateTableLines: string[];
  profileLines: string[];
  calendarLines: string[];
  inboxLines: string[];
  lastResultLines: string[];
  focusLines: string[];
  contactLines: string[];
  lessonLines: string[];
  styleLines: string[];
  toPrompt(): string;
}

const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function formatDayLabel(isoDate: string, weekdayShort: string): string {
  const [, m, d] = isoDate.split("-").map(Number);
  return `${weekdayShort} ${d} ${MONTH_SHORT[(m ?? 1) - 1]}`;
}

function weekdayShortForIso(isoDate: string, tz: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  // Noon UTC avoids DST edge when reading weekday label for a calendar date.
  return localPartsInTz(new Date(Date.UTC(y!, m! - 1, d!, 12, 0, 0)), tz).weekday;
}

/** Date table today−2 … +7 so the model never computes dates itself. */
export function buildDateTable(now: Date, tz: string = DEFAULT_TZ): string[] {
  const todayIso = localDateInTz(now, tz);
  const lines: string[] = [];
  for (let i = -2; i <= 7; i++) {
    const iso = addDaysToIsoDate(todayIso, i);
    const wd = weekdayShortForIso(iso, tz);
    const label = formatDayLabel(iso, wd);
    let tag = "";
    if (i === -2) tag = " = vorgestern / day before yesterday";
    else if (i === -1) tag = " = gestern / yesterday";
    else if (i === 0) tag = " = today / heute";
    else if (i === 1) tag = " = tomorrow / morgen";
    else if (i === 2) tag = " = day after tomorrow / übermorgen";
    else tag = ` = ${wd}`;
    lines.push(`${label} (${iso})${tag}`);
  }
  return lines;
}

function buildProfileLines(profile: AthleteProfile): string[] {
  const langs = (profile.languages ?? [])
    .map((l) => l.toLowerCase())
    .filter((l) => l === "en" || l === "de" || l.startsWith("en") || l.startsWith("de"));
  const langLabel = langs.length ? langs.join(", ") : "en, de";
  return [
    `Name: ${profile.name}`,
    `Role / sport: ${profile.sport}`,
    `Languages: ${langLabel}`,
    `Tone: ${profile.tone}`,
    `Manager: ${profile.managerName} <${profile.managerEmail}>`,
  ];
}

function eventInWindow(ev: NormalizedEvent, startMs: number, endMs: number): boolean {
  if (ev.status === "cancelled") return false;
  const s = new Date(ev.start).getTime();
  const e = new Date(ev.end).getTime();
  return s < endMs && e > startMs;
}

function buildCalendarLines(
  events: NormalizedEvent[],
  conflicts: CalendarConflict[],
  now: Date,
  tz: string,
): string[] {
  const todayIso = localDateInTz(now, tz);
  const windowStart = dayBoundsInTz(todayIso, tz).start.getTime();
  const windowEnd = dayBoundsInTz(addDaysToIsoDate(todayIso, 8), tz).start.getTime();
  const inRange = events
    .filter((e) => eventInWindow(e, windowStart, windowEnd))
    .sort((a, b) => a.start.localeCompare(b.start));

  const lines: string[] = [];
  if (inRange.length === 0) {
    lines.push("(no events today → +7 days)");
  } else {
    for (const ev of inRange.slice(0, 40)) {
      const dayIso = localDateInTz(new Date(ev.start), tz);
      const wd = weekdayShortForIso(dayIso, tz);
      const dayLabel = formatDayLabel(dayIso, wd);
      const time = ev.isAllDay
        ? "all-day"
        : `${formatTimeInTz(ev.start, tz)}–${formatTimeInTz(ev.end, tz)}`;
      lines.push(
        `- ${dayLabel} ${time} · ${ev.title} [${ev.sourceEventId}]${ev.location ? ` @ ${ev.location}` : ""}`,
      );
    }
  }

  const conflictLines = conflicts
    .filter((c) => {
      const s = new Date(c.overlapStart).getTime();
      return s >= windowStart && s < windowEnd;
    })
    .slice(0, 10)
    .map((c) => {
      const when = `${formatTimeInTz(c.overlapStart, tz)}–${formatTimeInTz(c.overlapEnd, tz)}`;
      return `- conflict ${when}: ${c.eventIdA} ↔ ${c.eventIdB}`;
    });
  if (conflictLines.length) {
    lines.push("Conflicts:");
    lines.push(...conflictLines);
  } else {
    lines.push("Conflicts: none in window");
  }
  return lines;
}

function resolveInbox(
  inbox: BriefingInboxItem[] | undefined,
  messages: NormalizedMessage[] | undefined,
): Array<{
  id: string;
  from: string;
  subject: string;
  bucket: string;
  summary: string;
  deadline: string;
}> {
  if (inbox && inbox.length > 0) {
    return inbox.slice(0, 15).map((i) => ({
      id: i.messageId,
      from: i.from,
      subject: i.subject,
      bucket: i.bucket,
      summary: i.summary || i.subject,
      deadline: i.deadlines[0] ?? "—",
    }));
  }
  return (messages ?? []).slice(0, 15).map((m) => ({
    id: m.sourceMessageId,
    from: m.from,
    subject: m.subject,
    bucket: "—",
    summary: m.snippet?.slice(0, 120) || m.subject,
    deadline: "—",
  }));
}

function buildInboxLines(
  inbox: BriefingInboxItem[] | undefined,
  messages: NormalizedMessage[] | undefined,
): string[] {
  const items = resolveInbox(inbox, messages);
  if (items.length === 0) return ["(inbox empty)"];
  return items.map(
    (i) =>
      `- ${i.id} | ${i.from} | ${i.subject} | ${i.bucket} | ${i.summary} | deadline: ${i.deadline}`,
  );
}

function buildFocusLines(
  input: BuildTurnContextInput,
  messages: NormalizedMessage[] | undefined,
): string[] {
  const lines: string[] = [];
  const focus = input.focus ?? {};
  const active = input.activeEmail;
  const focusedId =
    focus.focusedMessageId || active?.messageId || input.contextRef || undefined;

  if (active) {
    lines.push(
      `Focused email: ${active.messageId} · from ${active.from} · “${active.subject}”${
        active.summary ? ` — ${active.summary}` : ""
      }`,
    );
  } else if (focusedId) {
    const msg = messages?.find((m) => m.sourceMessageId === focusedId);
    if (msg) {
      lines.push(`Focused email: ${msg.sourceMessageId} · from ${msg.from} · “${msg.subject}”`);
    } else {
      lines.push(`Focused ref: ${focusedId}`);
    }
  } else {
    lines.push("Focused email: none");
  }

  if (focus.focusedEventId) {
    const ev = input.events.find((e) => e.sourceEventId === focus.focusedEventId);
    lines.push(
      ev
        ? `Focused event: ${ev.sourceEventId} · ${ev.title}`
        : `Focused event: ${focus.focusedEventId}`,
    );
  } else {
    lines.push("Focused event: none");
  }

  if (focus.pendingClarification) {
    if (typeof focus.pendingClarification === "string") {
      lines.push(`Pending question: ${focus.pendingClarification}`);
    } else {
      const p = focus.pendingClarification;
      const optLine = p.options.map((o) => `${o.label} [${o.value}]`).join("; ");
      lines.push(
        `Pending question: ${p.question}${p.missingSlot ? ` (slot=${p.missingSlot})` : ""}${p.forTool ? ` → ${p.forTool}` : ""}`,
      );
      if (optLine) lines.push(`Pending options: ${optLine}`);
    }
  } else {
    lines.push("Pending question: none");
  }
  lines.push(focus.lastTool ? `Last action: ${focus.lastTool}` : "Last action: none");
  if (focus.lastDate && /^\d{4}-\d{2}-\d{2}$/.test(focus.lastDate)) {
    const wd = weekdayShortForIso(focus.lastDate, input.timeZone ?? DEFAULT_TZ);
    lines.push(
      `Last day discussed: ${formatDayLabel(focus.lastDate, wd)} (${focus.lastDate})`,
    );
  } else {
    lines.push("Last day discussed: none");
  }
  return lines;
}

function buildLastResultLines(focus: ConversationFocus | undefined): string[] {
  return buildLastResultPromptLines(focus?.lastResult);
}

function matchContacts(
  people: PersonDoc[] | undefined,
  userText: string | undefined,
  explicit: TurnContextContact[] | undefined,
): TurnContextContact[] {
  if (explicit && explicit.length > 0) return explicit.slice(0, 8);
  if (!people?.length || !userText?.trim()) return [];
  const lower = userText.toLowerCase();
  const hits: TurnContextContact[] = [];
  for (const p of people) {
    const nameHit = p.names.some((n) => n.length >= 2 && lower.includes(n.toLowerCase()));
    if (!nameHit) continue;
    hits.push({
      name: p.names[0] ?? p.emails[0] ?? "?",
      email: p.emails[0],
      role: p.role,
      org: p.org,
    });
    if (hits.length >= 5) break;
  }
  return hits;
}

function buildContactLines(contacts: TurnContextContact[]): string[] {
  if (contacts.length === 0) return ["(none matched)"];
  return contacts.map((c) => {
    const bits = [c.name, c.email, c.role, c.org].filter(Boolean);
    return `- ${bits.join(" | ")}`;
  });
}

function buildLessonLines(
  lessons: TurnContextLesson[] | undefined,
  lessonStore: LessonDoc[] | undefined,
  userText: string | undefined,
  agentMemory: AgentMemoryMap | null | undefined,
): string[] {
  if (lessons && lessons.length > 0) {
    return lessons.slice(0, 5).map((l) => `- ${l.text}`);
  }
  if (lessonStore?.length && userText?.trim()) {
    const hit = retrieveLessons(lessonStore, userText, { limit: 5 });
    if (hit.length) return hit.map((l) => `- ${lessonToPromptLine(l)}`);
  }
  if (!agentMemory) return ["(none yet)"];
  const rules = flattenLearnedRules(agentMemory).slice(0, 5);
  if (rules.length === 0) return ["(none yet)"];
  return rules.map((r) => `- [${r.agent}] ${r.rule.text}`);
}

export function buildTurnContext(input: BuildTurnContextInput): TurnContext {
  const now = input.now ?? new Date();
  const tz = input.timeZone ?? DEFAULT_TZ;
  const profile = input.profile ?? DEFAULT_ATHLETE_PROFILE;
  const parts = localPartsInTz(now, tz);
  const nowLocal = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")} ${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
  const contacts = matchContacts(input.people, input.userText, input.contacts);

  const ctx: TurnContext = {
    nowLocal,
    weekday: parts.weekday,
    timeZone: tz,
    dateTableLines: buildDateTable(now, tz),
    profileLines: buildProfileLines(profile),
    calendarLines: buildCalendarLines(input.events, input.conflicts, now, tz),
    inboxLines: buildInboxLines(input.inbox, input.messages),
    lastResultLines: buildLastResultLines(input.focus),
    focusLines: buildFocusLines(input, input.messages),
    contactLines: buildContactLines(contacts),
    lessonLines: buildLessonLines(
      input.lessons,
      input.lessonStore,
      input.userText,
      input.agentMemory,
    ),
    styleLines: styleProfileToPromptLines(getStyleProfile(input.agentMemory)),
    toPrompt() {
      const created = input.focus?.lastCreatedEvent;
      const createdLines = created
        ? [
            formatLastCreatedEventPromptLine(created, input.timeZone ?? DEFAULT_TZ),
          ]
        : ["(none — no meeting just created this chat)"];
      return [
        `## Now`,
        `Current time: ${this.nowLocal} (${this.weekday}), time zone ${this.timeZone}.`,
        `Date table (use these exact dates; never compute dates yourself):`,
        ...this.dateTableLines.map((l) => `- ${l}`),
        ``,
        `## About the user`,
        ...this.profileLines,
        ``,
        `## Calendar (today → +7 days, local time)`,
        ...this.calendarLines,
        ``,
        `## Inbox (most relevant, top 15)`,
        ...this.inboxLines,
        ``,
        `## Last result (from the previous assistant turn — use this for follow-ups)`,
        ...this.lastResultLines,
        ``,
        `## Last created event (the meeting we just set up — follow-ups like "make it 1 hour", "move to 3pm", "add Anna", "rename to X" refer to this)`,
        ...createdLines,
        ``,
        `## Focus in this conversation`,
        ...this.focusLines,
        ``,
        `## Contacts`,
        ...this.contactLines,
        ``,
        `## What you learned from her corrections`,
        ...this.lessonLines,
        ``,
        `## Her writing style (for drafts)`,
        ...this.styleLines,
      ].join("\n");
    },
  };
  return ctx;
}

/** Convenience: build from AssistantContext (+ optional focus / people). */
export function buildTurnContextFromAssistant(
  ctx: AssistantContext,
  opts?: {
    userText?: string;
    focus?: ConversationFocus;
    people?: PersonDoc[];
    contacts?: TurnContextContact[];
    lessons?: TurnContextLesson[];
    lessonStore?: LessonDoc[];
  },
): TurnContext {
  return buildTurnContext({
    now: ctx.now,
    timeZone: ctx.timeZone ?? DEFAULT_TZ,
    profile: ctx.profile,
    events: ctx.events,
    conflicts: ctx.conflicts,
    inbox: ctx.inbox,
    messages: ctx.messages,
    activeEmail: ctx.activeEmail,
    contextRef: ctx.contextRef,
    agentMemory: ctx.agentMemory,
    userText: opts?.userText,
    focus: opts?.focus,
    people: opts?.people ?? ctx.people,
    contacts: opts?.contacts,
    lessons: opts?.lessons,
    lessonStore: opts?.lessonStore,
  });
}
