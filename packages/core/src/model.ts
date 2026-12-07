/**
 * Firestore data model — all docs under `users/{uid}/...` (spec §4).
 * Store ids + metadata + summaries; never full email bodies.
 */

import type {
  ActionStatus,
  ActionType,
  AdapterId,
  DraftStatus,
  FollowupStatus,
  MessageBucket,
  ModelUsed,
  SyncState,
} from "./schemas.ts";

export type { AdapterId };

export type AccountStatus = "connected" | "needs_reauth" | "disconnected" | "error";

/** UI-facing permission copy (never store raw OAuth tokens on this doc). */
export const GOOGLE_PERMISSIONS_PLAIN = [
  "Read your Gmail messages",
  "Read and write your Google Calendar",
] as const;

export const MICROSOFT_PERMISSIONS_PLAIN = [
  "Read your Outlook mail",
  "Read and write your Outlook calendar",
] as const;

export interface AccountDoc {
  provider: AdapterId;
  email: string;
  /** OAuth scopes granted (machine ids). */
  scopes: string[];
  /** Plain-language permissions shown on Connected accounts cards. */
  permissionsPlain: string[];
  status: AccountStatus;
  displayName?: string;
  /** User paused sync without disconnecting. */
  paused?: boolean;
  lastError?: string;
  /** ISO — when the account was connected. */
  connectedAt: string;
  /** historyId / syncToken / deltaLink (legacy single cursor) */
  syncCursor?: string;
  /** Per-channel cursors for mail + calendar sync. */
  syncCursors?: { mail?: string; calendar?: string };
  /** Pointer to Secret Manager — never store tokens here */
  secretRef?: string;
  lastSyncAt?: string;
}

export interface MessageDoc {
  source: AdapterId;
  accountId: string;
  sourceMessageId: string;
  threadId: string;
  fromPersonId?: string;
  subject: string;
  receivedAt: string;
  summary?: string;
  bucket?: MessageBucket;
  priorityScore?: number;
  reasons?: string[];
  deadlines?: string[];
  sourceLink?: string;
  originalDeleted: boolean;
  trackReply: boolean;
  /** TTL — default receivedAt + 1 year */
  expiresAt?: string;
}

export interface ThreadDoc {
  participants: string[];
  lastMessageAt: string;
  summary?: string;
  messageIds: string[];
  waiting?: boolean;
}

export interface EventDoc {
  source: AdapterId;
  accountId: string;
  sourceEventId: string;
  iCalUID: string;
  title: string;
  start: string;
  end: string;
  timeZone: string;
  location?: string;
  isOnline: boolean;
  status: "confirmed" | "cancelled";
  attendeePersonIds: string[];
  linkId?: string;
  unifiedColor?: string;
  /** Shown in UI when sync detected a move */
  rescheduleNote?: string;
}

export type EventLinkCreatedBy = "sync" | "manual" | "user";

export interface EventLinkDoc {
  msEventId?: string;
  googleEventId?: string;
  iCalUID: string;
  lastStart: string;
  lastEnd: string;
  lastTitle: string;
  lastSequence: number;
  syncState: SyncState;
  createdBy: EventLinkCreatedBy;
  updatedAt: string;
  /** Hash of last applied state for idempotency */
  appliedHash?: string;
}

export interface PersonFact {
  text: string;
  sourceMessageIds: string[];
  confidence: number;
  createdAt: string;
}

export interface PersonDoc {
  names: string[];
  emails: string[];
  org?: string;
  role?: string;
  /** DE address form; Sie for manager/sponsor/federation, du for physio/coach. */
  formality?: "du" | "sie";
  facts: PersonFact[];
  lastContactAt?: string;
}

export interface MemoryRule {
  id: string;
  text: string;
  exampleMessageIds: string[];
  createdAt: string;
}

export interface MemoryExample {
  messageId: string;
  decision: MessageBucket;
  note?: string;
}

export interface MemoryDecision {
  text: string;
  why?: string;
  sourceMessageIds: string[];
  createdAt: string;
}

export interface MemoryDoc {
  preferences: string[];
  decisions: MemoryDecision[];
  rules: MemoryRule[];
  examples: MemoryExample[];
}

export interface BriefingConflict {
  eventIds: string[];
  note: string;
}

export interface BriefingTopEmail {
  messageId: string;
  summary: string;
}

export interface BriefingDoc {
  date: string;
  scheduleSummary: string;
  conflicts: BriefingConflict[];
  topEmails: BriefingTopEmail[];
  deadlines: string[];
  restGaps: string[];
  sourceMessageIds: string[];
  createdAt: string;
}

export interface MeetingBriefSource {
  label: string;
  messageId?: string;
  url?: string;
}

export interface MeetingBriefDoc {
  eventId: string;
  who: string[];
  pastEmailIds: string[];
  openPoints: string[];
  goal: string;
  sources: MeetingBriefSource[];
  confidence: number;
  createdAt: string;
}

export interface DraftDoc {
  messageId?: string;
  threadId?: string;
  body: string;
  tone: string;
  status: DraftStatus;
  sources: string[];
}

export interface ActionAuditEntry {
  at: string;
  by: "worker" | "user" | "system";
  note: string;
}

export interface ActionDoc {
  type: ActionType;
  payload: Record<string, unknown>;
  status: ActionStatus;
  proposedBy: "worker";
  /** Optional chat message that proposed this action (Assistant chat). */
  chatId?: string;
  chatMessageId?: string;
  approvedAt?: string;
  executedAt?: string;
  /** Provider result after a successful execute. */
  result?: Record<string, unknown>;
  /** Last execute failure message (status === failed). */
  lastError?: string;
  auditLog: ActionAuditEntry[];
}

/** users/{uid}/chats/{chatId} — Assistant conversation thread. */
export interface ChatDoc {
  title?: string;
  /** Optional seed context from the floating Ask button. */
  contextRef?: string;
  createdAt: string;
  updatedAt: string;
  /** Same retention policy as summaries. */
  expiresAt: string;
}

/** users/{uid}/chats/{chatId}/messages/{messageId} */
export interface ChatMessageDoc {
  role: "user" | "assistant" | "system";
  text: string;
  sources?: string[];
  /** Action ids proposed in this turn (cards live in `actions`). */
  actionIds?: string[];
  contextRef?: string;
  createdAt: string;
  /** Same retention policy as summaries. */
  expiresAt: string;
}

export interface FollowupDoc {
  messageId?: string;
  threadId?: string;
  personId?: string;
  subject: string;
  sentAt: string;
  nextCheckAt: string;
  status: FollowupStatus;
  followupsSent: number;
  maxFollowups: number;
  answerSummary?: string;
  draftId?: string;
}

export interface CorrectionFeatures {
  sender?: string;
  keywords?: string[];
  hour?: number;
}

export interface CorrectionDoc {
  messageId: string;
  from: MessageBucket;
  to: MessageBucket;
  reason?: string;
  features?: CorrectionFeatures;
  createdAt: string;
  processedByTeacher: boolean;
}

export type RetentionMonths = 3 | 6 | 12;
export type DeletedAtSourcePolicy = "keep_marked" | "delete_summary" | "ask";

export interface ReminderDefaults {
  masterEnabled: boolean;
  onsiteMeetingMinutesBefore: number;
  onlineMeetingMinutesBefore: number;
  todoTimes: string[];
  doNotDisturbDuringMeetings: boolean;
}

export interface FollowupDefaults {
  daysToWait: number;
  maxFollowups: number;
  reminderTime: string;
}

export type BriefingChannel = "app" | "telegram";

export interface SettingsDoc {
  retentionMonths: RetentionMonths;
  deletedAtSourcePolicy: DeletedAtSourcePolicy;
  rememberDecisions: boolean;
  reminders: ReminderDefaults;
  followups: FollowupDefaults;
  /** Auto-copy Microsoft → Google without asking (demo default true) */
  autoMirrorCalendar: boolean;
  /** Auto-lock after inactivity (minutes). */
  sessionLockMinutes: number;
  briefingChannel: BriefingChannel;
  /** Require TOTP MFA before entering the app (real Auth). */
  mfaRequired: boolean;
  /** Demo/local unlock PIN (never a substitute for real MFA in production). */
  unlockPin?: string;
  /** Onboarding wizard completed. */
  onboardingComplete?: boolean;
  /** Dev: show Iselle routing trace for the last assistant turn. */
  showRoutingTrace?: boolean;
}

export const SECURITY_EVENT_TYPES = [
  "sign_in",
  "new_device",
  "account_connected",
  "account_disconnected",
  "data_deleted",
  "sign_out_all",
  "session_lock",
] as const;
export type SecurityEventType = (typeof SECURITY_EVENT_TYPES)[number];

/** users/{uid}/securityLog/{id} — Activity list in Settings. */
export interface SecurityEventDoc {
  type: SecurityEventType;
  at: string;
  /** Short human-readable summary. */
  summary: string;
  deviceId?: string;
  accountId?: string;
  meta?: Record<string, string>;
}

/**
 * Reserved for a later manager role (athlete invites manager).
 * users/{uid}/delegates/{delegateUid} — no client writes until built.
 */
export type DelegateRole = "read_only" | "approve";
export interface DelegateDoc {
  email: string;
  role: DelegateRole;
  invitedAt: string;
  acceptedAt?: string;
  /** Item scopes later: messageIds / actionIds — keep shape open. */
  scopes?: string[];
}

/** Well-known demo UIDs for offline isolation tests + seed. */
export const DEMO_UIDS = {
  ava: "demo_ava",
  markus: "demo_markus",
} as const;

export interface ReminderDoc {
  kind: "meeting" | "todo";
  fireAt: string;
  target: string;
  status: "scheduled" | "fired" | "done" | "cancelled";
  doneAt?: string;
}

export interface AgentRunDoc {
  agent: "worker" | "teacher";
  inputRefs: string[];
  output: Record<string, unknown>;
  modelUsed: ModelUsed;
  createdAt: string;
}

/** Default settings for a new user (demo-friendly). */
export const DEFAULT_SETTINGS: SettingsDoc = {
  retentionMonths: 12,
  deletedAtSourcePolicy: "keep_marked",
  rememberDecisions: true,
  reminders: {
    masterEnabled: true,
    onsiteMeetingMinutesBefore: 60,
    onlineMeetingMinutesBefore: 6,
    todoTimes: ["10:00", "17:00"],
    doNotDisturbDuringMeetings: true,
  },
  followups: {
    daysToWait: 3,
    maxFollowups: 2,
    reminderTime: "10:00",
  },
  autoMirrorCalendar: true,
  sessionLockMinutes: 15,
  briefingChannel: "app",
  mfaRequired: true,
  unlockPin: "1234",
  onboardingComplete: false,
  showRoutingTrace: false,
};

/** Subcollection names under users/{uid}/ */
export const USER_COLLECTIONS = [
  "accounts",
  "messages",
  "threads",
  "events",
  "eventLinks",
  "people",
  "memory",
  "briefings",
  "meetingBriefs",
  "drafts",
  "actions",
  "followups",
  "corrections",
  "settings",
  "reminders",
  "agentRuns",
  "chats",
  "securityLog",
  "delegates",
  "feedback",
  "agentMemory",
  "agentLogs",
  "lessons",
] as const;

export type UserCollection = (typeof USER_COLLECTIONS)[number];
