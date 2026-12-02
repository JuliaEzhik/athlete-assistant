import type { MessageBucket, NormalizedEvent, NormalizedMessage } from "../schemas.ts";

/** Template before dates are anchored to "today". */
export interface RelativeMessage extends Omit<NormalizedMessage, "receivedAt"> {
  /** Days relative to anchor (negative = past). Fractional hours via receivedHour. */
  dayOffset: number;
  receivedHour?: number;
  /** Full body for on-demand fetch demos (not stored in Firestore later). */
  body: string;
  /** Expected triage label for accuracy measurement. */
  expectedBucket: MessageBucket;
  tags: string[];
}

export interface RelativeEvent extends Omit<NormalizedEvent, "start" | "end" | "lastModified"> {
  dayOffset: number;
  startHour: number;
  durationHours: number;
  lastModifiedDayOffset?: number;
  tags: string[];
  /** Optional .ics METHOD for MS invites */
  icsMethod?: "REQUEST" | "CANCEL";
}

export interface SeedMeta {
  athleteId: string;
  /** Firebase / demo uid this fixture belongs to (multi-tenant). */
  uid: string;
  generatedAt: string;
  anchorDate: string;
  fresh: boolean;
  counts: {
    googleMessages: number;
    microsoftMessages: number;
    googleEvents: number;
    microsoftEvents: number;
  };
  edgeCases: string[];
}

export interface SeedBundle {
  meta: SeedMeta;
  googleMessages: NormalizedMessage[];
  microsoftMessages: NormalizedMessage[];
  googleEvents: NormalizedEvent[];
  microsoftEvents: NormalizedEvent[];
  bodies: Record<string, string>;
  /** Expected triage labels keyed by sourceMessageId */
  expectedBuckets: Record<string, MessageBucket>;
  tagsByMessageId: Record<string, string[]>;
  tagsByEventId: Record<string, string[]>;
  icsByEventId: Record<string, string>;
}
