import type { DraftDoc } from "../model.ts";
import type { NormalizedMessage } from "../schemas.ts";
import { DEFAULT_ATHLETE_PROFILE, type AthleteProfile } from "./profile.ts";

export interface DraftReplyInput {
  message: NormalizedMessage;
  body?: string;
  profile?: AthleteProfile;
  /** Optional nudge from the user ("accept", "decline", "ask for later"). */
  intent?: string;
}

function firstName(email: string): string {
  const local = email.split("@")[0] ?? "there";
  const part = local.split(/[._]/)[0] ?? local;
  return part.charAt(0).toUpperCase() + part.slice(1);
}

/**
 * Deterministic draft reply (LOCAL). Cloud polish can replace body later.
 * Always proposed — send only via approval gate → actions.execute.
 */
export function draftReply(input: DraftReplyInput): DraftDoc {
  const profile = input.profile ?? DEFAULT_ATHLETE_PROFILE;
  const message = input.message;
  const text = `${message.subject}\n${message.snippet}\n${input.body ?? ""}`;
  const who = firstName(message.from);
  const intent = (input.intent ?? "").toLowerCase();

  let body: string;
  if (/yes\/no|confirm|which works|available|verfügbar|attendance/i.test(text) || intent.includes("accept")) {
    if (intent.includes("declin") || intent.includes("no")) {
      body = `Hi ${who},\n\nThanks for reaching out — I can't take this on right now with training load. Happy to revisit after the next block.\n\nBest,\n${profile.name.split(" ")[0]}`;
    } else {
      body = `Hi ${who},\n\nThanks — that works on my side. Please send the final details and I'll confirm.\n\nBest,\n${profile.name.split(" ")[0]}`;
    }
  } else if (/interview|media|feature/i.test(text)) {
    body = `Hi ${who},\n\nThanks for the request. I'm looping in my manager (${profile.managerName}) to find a slot that doesn't hit training.\n\nBest,\n${profile.name.split(" ")[0]}`;
  } else if (/contract|agreement|clause/i.test(text)) {
    body = `Hi ${who},\n\nReceived — ${profile.managerName} will review and come back with redlines.\n\nBest,\n${profile.name.split(" ")[0]}`;
  } else if (/lunch\?|sunday|family/i.test(text)) {
    body = `Hi — yes, Sunday lunch works. See you then.\n\n${profile.name.split(" ")[0]}`;
  } else {
    body = `Hi ${who},\n\nThanks for the note — I'll come back shortly.\n\nBest,\n${profile.name.split(" ")[0]}`;
  }

  return {
    messageId: message.sourceMessageId,
    threadId: message.threadId,
    body,
    tone: profile.tone,
    status: "proposed",
    sources: [message.sourceMessageId],
  };
}
