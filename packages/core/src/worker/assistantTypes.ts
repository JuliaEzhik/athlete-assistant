import type { ActionCard, ChatMessageContent, NormalizedEvent, NormalizedMessage } from "../schemas.ts";
import type { CalendarConflict } from "../calendarSync.ts";
import type { PersonDoc } from "../model.ts";
import type { AgentMemoryMap } from "./agentMemory.ts";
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
  /** Contacts store (users/{uid}/people) for find_contact / context. */
  people?: PersonDoc[];
  now?: Date;
  /** Optional seed from floating Ask button (message/event id). */
  contextRef?: string;
  /**
   * When Ask was opened from an inbox/topic card — mail specialist uses this
   * for who/topic/thread and for iterative draft refinement.
   */
  activeEmail?: {
    messageId: string;
    subject: string;
    from: string;
    to?: string;
    summary?: string;
    bodyPreview?: string;
    /** Last proposed reply body in this chat (for tone rewrites). */
    draftBody?: string;
  };
  /** IANA timezone for relative date resolution. */
  timeZone?: string;
  /** Per-specialist rules from Teacher (users/{uid}/agentMemory). */
  agentMemory?: AgentMemoryMap | null;
  /** Optional conversation focus (clarifyCount, pending, lastDate). */
  focus?: import("./context/buildTurnContext.ts").ConversationFocus;
  /** Optional open tasks for recap Deadlines (users/{uid}/tasks). */
  tasks?: Array<{ id: string; title: string; due?: string; done?: boolean }>;
}

export interface AssistantTurnResult {
  message: ChatMessageContent;
  /** Proposed cards ready for the approval gate. */
  actionCards: ActionCard[];
  /** When scheduling is incomplete — UI collects details before Propose. */
  meetingIntake?: MeetingIntake;
  /** Which tool produced this turn (for UI / teacher). */
  toolUsed?: ToolName | null;
  /** llm | regex | clarify | orchestrator */
  routeSource?: "llm" | "regex" | "clarify" | "orchestrator";
  /** Specialist that handled the domain work (manager is always Iselle). */
  viaAgent?: "scheduler" | "mail" | "briefing" | "iselle";
  /** All specialists touched in this 1-hop turn. */
  specialists?: Array<"scheduler" | "mail" | "briefing">;
  /** Routing / specialist latency trace for the optional Settings panel. */
  routeTrace?: Array<{
    agent: string;
    tool?: string;
    ok: boolean;
    latencyMs: number;
    note?: string;
    error?: string;
  }>;
  /**
   * Structured turn context prompt (date table, profile, calendar, inbox, focus).
   * Built every turn for the route trace / future LLM system prompt — does not change routing yet.
   */
  turnContext?: string;
  /** ISO YYYY-MM-DD covered by a successful daily_briefing (for conversation lastDate). */
  briefingDate?: string;
  /** Structured list from this turn (briefing / search / rank) for follow-ups. */
  lastResult?: import("./context/lastResult.ts").LastResult;
  /** Structured pending clarification to persist in conversation state. */
  pendingClarification?: import("./context/clarifyTypes.ts").PendingClarification;
  /** Lesson to record after a resolved clarification (UI / localStore). */
  lessonToRecord?: {
    utterance: string;
    wrongOrAmbiguous?: string;
    resolvedTool?: string;
    resolvedArgs?: Record<string, unknown>;
    note?: string;
    kind?: "routing" | "clarify" | "reject" | "edit" | "style";
  };
  /** Guided meeting-booking draft to persist on conversation state. */
  meetingDraft?: import("./meetingFlow.ts").MeetingDraft | null;
  /** Parked meeting draft while composing (“Back to the meeting”). */
  parkedMeetingDraft?: import("./meetingFlow.ts").MeetingDraft | null;
  /** Parked compose draft while handling a new_request (“Back to the draft”). */
  parkedComposeDraft?: import("./composeEmail.ts").ComposeDraft | null;
  /** Parked pending clarification while handling a new_request. */
  parkedPending?: import("./context/buildTurnContext.ts").PendingClarification | string | null;
  /** Meeting she just created — follow-ups like “make it 1 hour” refer to this. */
  lastCreatedEvent?: import("./editEvent.ts").LastCreatedEvent | null;
  /** Event she just referred to / briefed — persist via nextConversationState. */
  focusedEventId?: string | null;
  pendingTrackReply?: import("./trackReply.ts").PendingTrackReply | null;
  replyWatches?: import("./trackReply.ts").ReplyWatch[];
  /** Pending new-email compose (not a thread reply). */
  composeDraft?: import("./composeEmail.ts").ComposeDraft | null;
  /** Last approved outgoing compose — only for explicit reuse. */
  lastSentEmail?: import("./composeEmail.ts").LastSentEmail | null;
  /** Reminder list updates from list/cancel/set handlers. */
  reminders?: Array<{ id: string; text: string; when: string }> | null;
  /** Open unsent reply draft for refine (warmer / kürzer / …). */
  openReplyDraft?: { messageId: string; body: string } | null;
}
