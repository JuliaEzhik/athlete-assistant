/**
 * Adapter interfaces (spec §3). Implementations land in milestones 5–6.
 * Normalized types live in @chief/core so UI/agents don't depend on adapters.
 */

import type {
  AdapterId,
  BusyBlock,
  NewEvent,
  NormalizedEvent,
  NormalizedMessage,
  TimeRange,
} from "@chief/core";

export interface Account {
  id: string;
  provider: AdapterId;
  email: string;
}

export interface MailChangePage {
  messages: NormalizedMessage[];
  deleted: string[];
  nextCursor: string;
}

export interface CalendarChangePage {
  events: NormalizedEvent[];
  deleted: string[];
  nextCursor: string;
}

export interface CreateDraftInput {
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  threadId?: string;
  inReplyTo?: string;
}

export interface CreateDraftResult {
  draftId: string;
}

export interface SendMailInput {
  /** Existing draft id, or full message after approval */
  draftId?: string;
  to?: string[];
  cc?: string[];
  subject?: string;
  body?: string;
  threadId?: string;
  fromName?: string;
}

export interface SendMailResult {
  messageId: string;
  threadId: string;
}

export interface MailAdapter {
  id: AdapterId;
  listChanges(account: Account, cursor?: string): Promise<MailChangePage>;
  /** On demand only — do not store full bodies in Firestore. */
  fetchBody(account: Account, messageId: string): Promise<string>;
  /** Only called after approval gate. */
  createDraft?(account: Account, input: CreateDraftInput): Promise<CreateDraftResult>;
  /** Only called after approval gate. */
  send?(account: Account, input: SendMailInput): Promise<SendMailResult>;
}

export interface CalendarAdapter {
  id: AdapterId;
  listChanges(account: Account, cursor?: string): Promise<CalendarChangePage>;
  /** Only called after approval / sync rule. */
  createEvent(account: Account, e: NewEvent): Promise<{ id: string; iCalUID: string }>;
  updateEvent(account: Account, id: string, patch: Partial<NormalizedEvent>): Promise<void>;
  cancelEvent(account: Account, id: string): Promise<void>;
  freeBusy(accounts: Account[], range: TimeRange): Promise<BusyBlock[]>;
}

/** Placeholder stubs so later milestones can register real adapters. */
export type AdapterRegistry = {
  mail: Partial<Record<AdapterId, MailAdapter>>;
  calendar: Partial<Record<AdapterId, CalendarAdapter>>;
};
