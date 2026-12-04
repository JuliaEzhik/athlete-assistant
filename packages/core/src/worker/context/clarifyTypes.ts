/** Shared clarification types (ask_clarification + pending focus). */

import type { ToolName } from "../tools/registry.ts";

export interface ClarifyOption {
  label: string;
  value: string;
}

export interface PendingClarification {
  question: string;
  forTool?: ToolName | string;
  missingSlot?: string;
  options: ClarifyOption[];
  partialArgs?: Record<string, unknown>;
  bestGuess?: string;
  askedAt?: string;
  /** Original user utterance that triggered the clarify. */
  utterance?: string;
}

export type ClarifySlot =
  | "date"
  | "event"
  | "message"
  | "person"
  | "time"
  | "duration"
  | "participants"
  | "what"
  | "when"
  | "new_time"
  | "tone"
  | "intent";
