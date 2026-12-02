import type { CorrectionDoc, DeletedAtSourcePolicy, MessageDoc, RetentionMonths } from "../model.ts";
import { computeExpiresAt } from "../validate.ts";

export interface CleanupCandidate {
  collection: "messages" | "briefings" | "meetingBriefs" | "chats" | "corrections";
  id: string;
  reason: "expired" | "original_deleted" | "policy";
}

export interface CleanupInput {
  now?: Date;
  retentionMonths: RetentionMonths;
  deletedAtSourcePolicy: DeletedAtSourcePolicy;
  messages: Array<MessageDoc & { id: string }>;
  /** Docs with expiresAt */
  expiring: Array<{ collection: CleanupCandidate["collection"]; id: string; expiresAt?: string }>;
  corrections?: Array<CorrectionDoc & { id: string; createdAt: string }>;
}

export interface CleanupReport {
  ranAt: string;
  deleteIds: CleanupCandidate[];
  markOriginalDeleted: string[];
  kept: number;
}

/**
 * Nightly retention pass (per uid). Pure — Functions apply deletes via Admin SDK.
 */
export function planNightlyCleanup(input: CleanupInput): CleanupReport {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const deleteIds: CleanupCandidate[] = [];
  const markOriginalDeleted: string[] = [];
  let kept = 0;

  for (const m of input.messages) {
    const expiresAt = m.expiresAt ?? computeExpiresAt(m.receivedAt, input.retentionMonths);
    const expired = new Date(expiresAt).getTime() <= nowMs;
    if (expired) {
      deleteIds.push({ collection: "messages", id: m.id, reason: "expired" });
      continue;
    }
    if (m.originalDeleted) {
      if (input.deletedAtSourcePolicy === "delete_summary") {
        deleteIds.push({ collection: "messages", id: m.id, reason: "original_deleted" });
      } else {
        markOriginalDeleted.push(m.id);
        kept += 1;
      }
      continue;
    }
    kept += 1;
  }

  for (const doc of input.expiring) {
    if (!doc.expiresAt) {
      kept += 1;
      continue;
    }
    if (new Date(doc.expiresAt).getTime() <= nowMs) {
      deleteIds.push({ collection: doc.collection, id: doc.id, reason: "expired" });
    } else {
      kept += 1;
    }
  }

  // Corrections older than retention are pruned (teacher already absorbed lessons)
  for (const c of input.corrections ?? []) {
    const expires = computeExpiresAt(c.createdAt, input.retentionMonths);
    if (new Date(expires).getTime() <= nowMs && c.processedByTeacher) {
      deleteIds.push({ collection: "corrections", id: c.id, reason: "expired" });
    }
  }

  return {
    ranAt: now.toISOString(),
    deleteIds,
    markOriginalDeleted,
    kept,
  };
}
