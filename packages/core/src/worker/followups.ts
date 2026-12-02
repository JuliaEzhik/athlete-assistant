import type { FollowupDoc } from "../model.ts";
import type { NormalizedMessage } from "../schemas.ts";
import { draftReply } from "./draftReply.ts";
import { DEFAULT_ATHLETE_PROFILE, type AthleteProfile } from "./profile.ts";

export interface FollowupTrackInput {
  message: NormalizedMessage;
  daysToWait?: number;
  maxFollowups?: number;
  now?: Date;
}

export function startFollowup(input: FollowupTrackInput): FollowupDoc {
  const now = input.now ?? new Date();
  const days = input.daysToWait ?? 3;
  const next = new Date(now);
  next.setUTCDate(next.getUTCDate() + days);
  return {
    messageId: input.message.sourceMessageId,
    threadId: input.message.threadId,
    subject: input.message.subject,
    sentAt: input.message.receivedAt,
    nextCheckAt: next.toISOString(),
    status: "waiting",
    followupsSent: 0,
    maxFollowups: input.maxFollowups ?? 2,
  };
}

/** Mark answered when a later inbound message shares the thread. */
export function applyReplyArrival(
  followup: FollowupDoc,
  inbox: NormalizedMessage[],
  bodies?: Record<string, string>,
): FollowupDoc {
  if (followup.status === "answered" || followup.status === "closed") return followup;
  const reply = inbox
    .filter(
      (m) =>
        m.threadId === followup.threadId &&
        m.sourceMessageId !== followup.messageId &&
        !m.labels.includes("SENT") &&
        new Date(m.receivedAt).getTime() > new Date(followup.sentAt).getTime(),
    )
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))[0];

  if (!reply) return followup;
  const body = bodies?.[reply.sourceMessageId] ?? reply.snippet;
  const answerSummary =
    body
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 20) ?? reply.snippet;

  return {
    ...followup,
    status: "answered",
    answerSummary: answerSummary.length > 140 ? `${answerSummary.slice(0, 137)}…` : answerSummary,
  };
}

export function isFollowupOverdue(followup: FollowupDoc, now: Date = new Date()): boolean {
  return followup.status === "waiting" && new Date(followup.nextCheckAt).getTime() <= now.getTime();
}

/** Overdue nudge draft — still requires approval to send. */
export function overdueFollowupDraft(
  followup: FollowupDoc,
  original: NormalizedMessage,
  opts?: { body?: string; profile?: AthleteProfile },
) {
  return draftReply({
    message: original,
    body: opts?.body,
    profile: opts?.profile ?? DEFAULT_ATHLETE_PROFILE,
    intent: "follow up politely",
  });
}
