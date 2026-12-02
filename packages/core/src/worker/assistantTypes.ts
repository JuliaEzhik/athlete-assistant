import type { ActionCard, ChatMessageContent, NormalizedEvent, NormalizedMessage } from "../schemas.ts";
import type { CalendarConflict } from "../calendarSync.ts";
import type { BriefingInboxItem } from "./dailyBriefing.ts";
import type { AthleteProfile } from "./profile.ts";
import type { MeetingIntake } from "./scheduleMeeting.ts";
import type { ToolName } from "./tools/registry.ts";

export interface AssistantContext {
  messages: NormalizedMessage[];
  bodies?: Record<string, string>;
  events: NormalizedEvent[];
  conflicts: CalendarConflict[];
  inbox?: BriefingInboxItem[];
  profile?: AthleteProfile;
  now?: Date;
  /** Optional seed from floating Ask button (message/event id). */
  contextRef?: string;
  /** IANA timezone for relative date resolution. */
  timeZone?: string;
}

export interface AssistantTurnResult {
  message: ChatMessageContent;
  /** Proposed cards ready for the approval gate. */
  actionCards: ActionCard[];
  /** When scheduling is incomplete — UI collects details before Propose. */
  meetingIntake?: MeetingIntake;
  /** Which tool produced this turn (for UI / teacher). */
  toolUsed?: ToolName | null;
  /** llm | regex | clarify */
  routeSource?: "llm" | "regex" | "clarify";
}
