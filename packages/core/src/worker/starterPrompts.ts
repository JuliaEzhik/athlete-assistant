/**
 * Suggestion chips shown in the Iselle chat. Shared by the UI and the
 * orchestrator so chip prompts always route deterministically.
 */
import type { ConversationFocus } from "./context/buildTurnContext.ts";

export type StarterPrompt = { label: string; hint: string; prompt: string };

export const STARTER_PROMPTS: StarterPrompt[] = [
  {
    label: "What’s urgent today?",
    hint: "Briefing from calendar + inbox",
    prompt: "What's urgent today?",
  },
  {
    label: "Any conflicts?",
    hint: "Overlaps across Google + Microsoft",
    prompt: "What calendar conflicts do I have?",
  },
  {
    label: "Write an email",
    hint: "Compose a new email",
    prompt: "Write an email",
  },
  {
    label: "Set a meeting",
    hint: "Pick who and when",
    prompt: "Set a meeting",
  },
  {
    label: "Track a reply",
    hint: "Watch a sponsor thread",
    prompt: "Track reply on the sponsor email",
  },
  {
    label: "Next meeting brief",
    hint: "Who, open points, goal",
    prompt: "Brief me for my next meeting",
  },
];

/** Only shown when Iselle was opened from an email topic (new chat). */
export const EMAIL_STARTER_PROMPTS: StarterPrompt[] = [
  {
    label: "Write a draft reply",
    hint: "Mail agent · Approve before send",
    prompt: "Write a draft reply to this email",
  },
  {
    label: "Remind me later",
    hint: "Answer tomorrow afternoon",
    prompt: "Set a reminder to answer this email tomorrow afternoon",
  },
  {
    label: "Custom reminder",
    hint: "You pick the time",
    prompt: "Set a custom reminder for this email — ask me when",
  },
  {
    label: "What’s this about?",
    hint: "Read the original thread",
    prompt: "What was the original email about?",
  },
  {
    label: "Brief my manager",
    hint: "Short handoff summary",
    prompt: "Summarize this email for my manager in a few bullets",
  },
  {
    label: "Track their reply",
    hint: "Watch the thread",
    prompt: "Track reply on this email thread",
  },
];

function normalizeChip(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[.!?\s]+$/g, "")
    .replace(/\s+/g, " ");
}

const MAIN_KEYS = new Set(STARTER_PROMPTS.map((s) => normalizeChip(s.prompt)));
const EMAIL_KEYS = new Set(EMAIL_STARTER_PROMPTS.map((s) => normalizeChip(s.prompt)));

/** Which chip set the text came from, or null when it is free text. */
export function matchStarterPrompt(text: string): "main" | "email" | null {
  const key = normalizeChip(text);
  if (MAIN_KEYS.has(key)) return "main";
  if (EMAIL_KEYS.has(key)) return "email";
  return null;
}

/**
 * A chip always starts a new request: drop open drafts, pending questions and
 * list follow-ups. Email chips keep the pinned email they were opened from.
 */
export function freshFocusForStarter(
  focus: ConversationFocus | undefined,
  kind: "main" | "email",
): ConversationFocus {
  return {
    ...(kind === "email" && focus?.focusedMessageId
      ? { focusedMessageId: focus.focusedMessageId }
      : {}),
    ...(focus?.lastCreatedEvent ? { lastCreatedEvent: focus.lastCreatedEvent } : {}),
    ...(focus?.lastSentEmail ? { lastSentEmail: focus.lastSentEmail } : {}),
    ...(focus?.reminders ? { reminders: focus.reminders } : {}),
    ...(focus?.replyWatches ? { replyWatches: focus.replyWatches } : {}),
  };
}
