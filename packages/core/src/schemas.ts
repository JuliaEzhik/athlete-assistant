/**
 * Normalized adapter schemas + JSON schemas for AI outputs.
 * Spec §3.4 and §7 — adapters produce Normalized*; agents emit JSON constrained by these schemas.
 */

export const ADAPTER_IDS = ["google", "microsoft", "ics-fallback"] as const;
export type AdapterId = (typeof ADAPTER_IDS)[number];

export const MESSAGE_BUCKETS = ["needs_you", "needs_manager", "quick_reply", "no_action"] as const;
export type MessageBucket = (typeof MESSAGE_BUCKETS)[number];

export const EVENT_STATUSES = ["confirmed", "cancelled"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export const ACTION_TYPES = [
  "send_email",
  "create_event",
  "update_event",
  "accept_invite",
  "create_task",
  "track_reply",
  "create_reminder",
  "cancel_reminder",
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

export const ACTION_STATUSES = ["proposed", "approved", "executed", "rejected", "failed"] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

/** Client-facing action card statuses (approval gate; executed/failed are server-only). */
export const ACTION_CARD_STATUSES = ["proposed", "approved", "rejected"] as const;
export type ActionCardStatus = (typeof ACTION_CARD_STATUSES)[number];

export const CHAT_ROLES = ["user", "assistant", "system"] as const;
export type ChatRole = (typeof CHAT_ROLES)[number];

export const SYNC_STATES = ["linked", "cancelled", "conflict"] as const;
export type SyncState = (typeof SYNC_STATES)[number];

export const DRAFT_STATUSES = ["proposed", "approved", "sent", "rejected"] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

export const FOLLOWUP_STATUSES = ["waiting", "followup_sent", "answered", "closed"] as const;
export type FollowupStatus = (typeof FOLLOWUP_STATUSES)[number];

export const MODEL_USED = ["local", "cloud"] as const;
export type ModelUsed = (typeof MODEL_USED)[number];

/** Adapter output — mail (bodies fetched on demand, not stored here). */
export interface NormalizedMessage {
  source: AdapterId;
  accountId: string;
  sourceMessageId: string;
  threadId: string;
  from: string;
  /** Optional provider-supplied sender display name; keep `from` as the address for replies. */
  fromName?: string;
  to: string[];
  cc: string[];
  subject: string;
  /** ISO-8601 */
  receivedAt: string;
  snippet: string;
  hasAttachments: boolean;
  labels: string[];
  isDeletedAtSource: boolean;
}

/** Adapter output — calendar. */
export interface NormalizedEvent {
  source: AdapterId;
  accountId: string;
  sourceEventId: string;
  iCalUID: string;
  title: string;
  /** ISO-8601 */
  start: string;
  /** ISO-8601 */
  end: string;
  timeZone: string;
  isAllDay: boolean;
  location?: string;
  onlineMeetingUrl?: string;
  /** Calendar description / notes (incl. agenda from meeting flow). */
  description?: string;
  organizer?: string;
  attendees: string[];
  status: EventStatus;
  sequence: number;
  /** ISO-8601 */
  lastModified: string;
}

/** Payload for creating a calendar event (after approval / sync rule). */
export type NewEvent = Omit<NormalizedEvent, "source" | "accountId" | "sourceEventId">;

export interface BusyBlock {
  accountId: string;
  start: string;
  end: string;
}

export interface TimeRange {
  from: string;
  to: string;
}

// —— JSON schemas for Firebase AI Logic (worker agent) ——

const str = { type: "string" } as const;
const num = { type: "number" } as const;
const bool = { type: "boolean" } as const;
const enumOf = (values: readonly string[]) => ({ type: "string", enum: [...values] });

/** Triage: bucket + 1–2 line summary + sources. */
export const TRIAGE_SCHEMA = {
  type: "object",
  properties: {
    bucket: enumOf(MESSAGE_BUCKETS),
    priorityScore: num,
    summary: str,
    reasons: { type: "array", items: str },
    deadlines: { type: "array", items: str },
    sources: { type: "array", items: str },
  },
  required: ["bucket", "priorityScore", "summary", "reasons", "deadlines", "sources"],
} as const;

export interface TriageResult {
  bucket: MessageBucket;
  priorityScore: number;
  summary: string;
  reasons: string[];
  deadlines: string[];
  /** source message ids */
  sources: string[];
}

/** Daily briefing structured output. */
export const BRIEFING_SCHEMA = {
  type: "object",
  properties: {
    scheduleSummary: str,
    conflicts: { type: "array", items: str },
    topEmails: {
      type: "array",
      items: {
        type: "object",
        properties: { messageId: str, summary: str },
        required: ["messageId", "summary"],
      },
    },
    deadlines: { type: "array", items: str },
    restGaps: { type: "array", items: str },
    sourceMessageIds: { type: "array", items: str },
  },
  required: ["scheduleSummary", "conflicts", "topEmails", "deadlines", "restGaps", "sourceMessageIds"],
} as const;

/** Meeting brief structured output. */
export const MEETING_BRIEF_SCHEMA = {
  type: "object",
  properties: {
    who: { type: "array", items: str },
    openPoints: { type: "array", items: str },
    goal: str,
    sources: { type: "array", items: str },
    confidence: num,
  },
  required: ["who", "openPoints", "goal", "sources", "confidence"],
} as const;

/** Draft reply structured output. */
export const DRAFT_REPLY_SCHEMA = {
  type: "object",
  properties: {
    body: str,
    tone: str,
    sources: { type: "array", items: str },
  },
  required: ["body", "tone", "sources"],
} as const;

/** Self-check: every claim must be supported by cited sources. */
export const SELF_CHECK_SCHEMA = {
  type: "object",
  properties: {
    ok: bool,
    unsupportedClaims: { type: "array", items: str },
    cleanedSummary: str,
  },
  required: ["ok", "unsupportedClaims", "cleanedSummary"],
} as const;

/**
 * Action card inside Assistant chat (spec §8.0).
 * Approve / Edit / Cancel → writes/updates `actions` through the approval gate.
 */
export const ACTION_CARD_SCHEMA = {
  type: "object",
  properties: {
    type: enumOf(ACTION_TYPES),
    title: str,
    summary: str,
    payload: { type: "object" },
    status: enumOf(ACTION_CARD_STATUSES),
    sources: { type: "array", items: str },
  },
  required: ["type", "title", "summary", "payload", "status"],
} as const;

export interface ActionCard {
  /** Set once the proposal is persisted under `actions/{id}`. */
  actionId?: string;
  type: ActionType;
  title: string;
  summary: string;
  payload: Record<string, unknown>;
  status: ActionCardStatus;
  sources?: string[];
  /** Multi-agent badge: which specialist produced this card. */
  viaAgent?: "scheduler" | "mail" | "briefing";
}

/** Tappable clarification choice in chat. */
export interface ClarifyOption {
  label: string;
  value: string;
}

/** Assistant chat turn (stored under chats/{id}/messages). */
export interface ChatMessageContent {
  role: ChatRole;
  text: string;
  /** Cited source message/event/follow-up ids. */
  sources?: string[];
  /** Optional proposed actions rendered as cards. */
  actionCards?: ActionCard[];
  /** Optional context the Ask button attached (message/event/follow-up id). */
  contextRef?: string;
  /** ask_clarification options rendered as tappable buttons. */
  clarifyOptions?: ClarifyOption[];
}
