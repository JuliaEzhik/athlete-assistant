import {
  ACTION_CARD_STATUSES,
  ACTION_STATUSES,
  ACTION_TYPES,
  ADAPTER_IDS,
  CHAT_ROLES,
  EVENT_STATUSES,
  MESSAGE_BUCKETS,
  type ActionCard,
  type ActionCardStatus,
  type ActionStatus,
  type ActionType,
  type AdapterId,
  type ChatRole,
  type EventStatus,
  type MessageBucket,
  type NormalizedEvent,
  type NormalizedMessage,
  type TriageResult,
} from "./schemas.ts";
import type { ActionDoc, ChatDoc, ChatMessageDoc } from "./model.ts";

export class SchemaError extends Error {
  constructor(
    message: string,
    readonly path?: string,
  ) {
    super(message);
    this.name = "SchemaError";
  }
}

function isString(v: unknown): v is string {
  return typeof v === "string";
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(isString);
}

function isEnum<T extends string>(v: unknown, allowed: readonly T[]): v is T {
  return isString(v) && (allowed as readonly string[]).includes(v);
}

function requireString(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  if (!isString(v) || !v) throw new SchemaError(`Expected non-empty string`, key);
  return v;
}

function requireStringArray(obj: Record<string, unknown>, key: string): string[] {
  const v = obj[key];
  if (!isStringArray(v)) throw new SchemaError(`Expected string[]`, key);
  return v;
}

function requireBoolean(obj: Record<string, unknown>, key: string): boolean {
  const v = obj[key];
  if (typeof v !== "boolean") throw new SchemaError(`Expected boolean`, key);
  return v;
}

function requireNumber(obj: Record<string, unknown>, key: string): number {
  const v = obj[key];
  if (typeof v !== "number" || !Number.isFinite(v)) throw new SchemaError(`Expected number`, key);
  return v;
}

export function isAdapterId(v: unknown): v is AdapterId {
  return isEnum(v, ADAPTER_IDS);
}

export function isMessageBucket(v: unknown): v is MessageBucket {
  return isEnum(v, MESSAGE_BUCKETS);
}

export function isActionStatus(v: unknown): v is ActionStatus {
  return isEnum(v, ACTION_STATUSES);
}

export function isActionType(v: unknown): v is ActionType {
  return isEnum(v, ACTION_TYPES);
}

export function isActionCardStatus(v: unknown): v is ActionCardStatus {
  return isEnum(v, ACTION_CARD_STATUSES);
}

export function isChatRole(v: unknown): v is ChatRole {
  return isEnum(v, CHAT_ROLES);
}

export function isEventStatus(v: unknown): v is EventStatus {
  return isEnum(v, EVENT_STATUSES);
}

/** Validate adapter NormalizedMessage; throws SchemaError. */
export function parseNormalizedMessage(input: unknown): NormalizedMessage {
  if (!input || typeof input !== "object") throw new SchemaError("Expected object");
  const o = input as Record<string, unknown>;
  if (!isAdapterId(o.source)) throw new SchemaError("Invalid source", "source");
  return {
    source: o.source,
    accountId: requireString(o, "accountId"),
    sourceMessageId: requireString(o, "sourceMessageId"),
    threadId: requireString(o, "threadId"),
    from: requireString(o, "from"),
    fromName: isString(o.fromName) ? o.fromName : undefined,
    to: requireStringArray(o, "to"),
    cc: requireStringArray(o, "cc"),
    subject: requireString(o, "subject"),
    receivedAt: requireString(o, "receivedAt"),
    snippet: isString(o.snippet) ? o.snippet : "",
    hasAttachments: requireBoolean(o, "hasAttachments"),
    labels: requireStringArray(o, "labels"),
    isDeletedAtSource: requireBoolean(o, "isDeletedAtSource"),
  };
}

/** Validate adapter NormalizedEvent; throws SchemaError. */
export function parseNormalizedEvent(input: unknown): NormalizedEvent {
  if (!input || typeof input !== "object") throw new SchemaError("Expected object");
  const o = input as Record<string, unknown>;
  if (!isAdapterId(o.source)) throw new SchemaError("Invalid source", "source");
  if (!isEventStatus(o.status)) throw new SchemaError("Invalid status", "status");
  return {
    source: o.source,
    accountId: requireString(o, "accountId"),
    sourceEventId: requireString(o, "sourceEventId"),
    iCalUID: requireString(o, "iCalUID"),
    title: requireString(o, "title"),
    start: requireString(o, "start"),
    end: requireString(o, "end"),
    timeZone: requireString(o, "timeZone"),
    isAllDay: requireBoolean(o, "isAllDay"),
    location: isString(o.location) ? o.location : undefined,
    onlineMeetingUrl: isString(o.onlineMeetingUrl) ? o.onlineMeetingUrl : undefined,
    organizer: isString(o.organizer) ? o.organizer : undefined,
    attendees: requireStringArray(o, "attendees"),
    status: o.status,
    sequence: requireNumber(o, "sequence"),
    lastModified: requireString(o, "lastModified"),
  };
}

/** Validate triage AI output; clamp priority 0–100. */
export function parseTriageResult(input: unknown): TriageResult {
  if (!input || typeof input !== "object") throw new SchemaError("Expected object");
  const o = input as Record<string, unknown>;
  if (!isMessageBucket(o.bucket)) throw new SchemaError("Invalid bucket", "bucket");
  const raw = requireNumber(o, "priorityScore");
  const priorityScore = Math.max(0, Math.min(100, Math.round(raw)));
  return {
    bucket: o.bucket,
    priorityScore,
    summary: requireString(o, "summary"),
    reasons: requireStringArray(o, "reasons"),
    deadlines: requireStringArray(o, "deadlines"),
    sources: requireStringArray(o, "sources"),
  };
}

/**
 * Client may only move actions among proposed / approved / rejected.
 * executed | failed are server-only (mirrors firestore.rules).
 */
export function assertClientActionTransition(from: ActionStatus, to: ActionStatus): void {
  const allowedFrom: ActionStatus[] = ["proposed", "approved", "rejected"];
  const allowedTo: ActionStatus[] = ["proposed", "approved", "rejected"];
  if (!allowedFrom.includes(from) || !allowedTo.includes(to)) {
    throw new SchemaError(`Illegal client action transition ${from} → ${to}`);
  }
  if (to === "executed" || to === "failed") {
    throw new SchemaError("Client cannot set executed/failed");
  }
}

export function assertActionDocShape(doc: Partial<ActionDoc>): asserts doc is ActionDoc {
  if (!doc.type || !isActionType(doc.type)) throw new SchemaError("Invalid action type", "type");
  if (!doc.status || !isActionStatus(doc.status)) throw new SchemaError("Invalid action status", "status");
  if (doc.proposedBy !== "worker") throw new SchemaError("proposedBy must be worker", "proposedBy");
  if (!doc.payload || typeof doc.payload !== "object") throw new SchemaError("payload required", "payload");
  if (!Array.isArray(doc.auditLog)) throw new SchemaError("auditLog required", "auditLog");
}

/** Validate an Assistant chat action card (before / after gate write). */
export function parseActionCard(input: unknown): ActionCard {
  if (!input || typeof input !== "object") throw new SchemaError("Expected object");
  const o = input as Record<string, unknown>;
  if (!isActionType(o.type)) throw new SchemaError("Invalid action type", "type");
  if (!isActionCardStatus(o.status)) throw new SchemaError("Invalid action card status", "status");
  if (!o.payload || typeof o.payload !== "object" || Array.isArray(o.payload)) {
    throw new SchemaError("payload required", "payload");
  }
  const card: ActionCard = {
    type: o.type,
    title: requireString(o, "title"),
    summary: requireString(o, "summary"),
    payload: o.payload as Record<string, unknown>,
    status: o.status,
  };
  if (isString(o.actionId) && o.actionId) card.actionId = o.actionId;
  if (isStringArray(o.sources)) card.sources = o.sources;
  return card;
}

export function assertChatDocShape(doc: Partial<ChatDoc>): asserts doc is ChatDoc {
  if (!isString(doc.createdAt) || !doc.createdAt) throw new SchemaError("createdAt required", "createdAt");
  if (!isString(doc.updatedAt) || !doc.updatedAt) throw new SchemaError("updatedAt required", "updatedAt");
  if (!isString(doc.expiresAt) || !doc.expiresAt) throw new SchemaError("expiresAt required", "expiresAt");
}

export function assertChatMessageDocShape(doc: Partial<ChatMessageDoc>): asserts doc is ChatMessageDoc {
  if (!doc.role || !isChatRole(doc.role)) throw new SchemaError("Invalid chat role", "role");
  if (!isString(doc.text)) throw new SchemaError("text required", "text");
  if (!isString(doc.createdAt) || !doc.createdAt) throw new SchemaError("createdAt required", "createdAt");
  if (!isString(doc.expiresAt) || !doc.expiresAt) throw new SchemaError("expiresAt required", "expiresAt");
  if (doc.sources !== undefined && !isStringArray(doc.sources)) {
    throw new SchemaError("sources must be string[]", "sources");
  }
  if (doc.actionIds !== undefined && !isStringArray(doc.actionIds)) {
    throw new SchemaError("actionIds must be string[]", "actionIds");
  }
}

/** Build an ActionDoc proposal from a chat action card (status always proposed). */
export function actionCardToProposedAction(
  card: ActionCard,
  opts?: { chatId?: string; chatMessageId?: string; at?: string },
): ActionDoc {
  const at = opts?.at ?? new Date().toISOString();
  return {
    type: card.type,
    payload: card.payload,
    status: "proposed",
    proposedBy: "worker",
    chatId: opts?.chatId,
    chatMessageId: opts?.chatMessageId,
    auditLog: [{ at, by: "worker", note: `Proposed from chat: ${card.title}` }],
  };
}

/** expiresAt = receivedAt + retentionMonths (ISO). */
export function computeExpiresAt(receivedAtIso: string, retentionMonths: 3 | 6 | 12): string {
  const d = new Date(receivedAtIso);
  if (Number.isNaN(d.getTime())) throw new SchemaError("Invalid receivedAt", "receivedAt");
  d.setUTCMonth(d.getUTCMonth() + retentionMonths);
  return d.toISOString();
}
