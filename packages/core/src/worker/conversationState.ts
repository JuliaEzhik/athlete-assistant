/**
 * Per-chat conversation state (phase f) — focused email/event, last tool, pending clarify.
 */

import type { AssistantTurnResult } from "./assistantTypes.ts";
import type { ConversationFocus } from "./context/buildTurnContext.ts";
import type { ToolName } from "./tools/registry.ts";

export type ConversationState = ConversationFocus;

export type ChatHistoryTurn = {
  role: "user" | "assistant" | "model";
  text: string;
  sources?: string[];
};

/** Map UI / orchestrator recent turns into Gemini chat history roles. */
export function toModelHistory(
  turns: Array<{ role: string; text: string; sources?: string[] }> | undefined,
  limit = 16,
): Array<{ role: "user" | "model"; text: string }> {
  if (!turns?.length) return [];
  return turns.slice(-limit).map((t) => ({
    role: t.role === "user" ? ("user" as const) : ("model" as const),
    text: t.text.slice(0, 2000),
  }));
}

/**
 * Update conversation state after a completed assistant turn.
 * Prefers active/pinned email, then mail-tool sources, then previous focus.
 */
export function nextConversationState(
  prev: ConversationState | undefined,
  result: Pick<AssistantTurnResult, "toolUsed" | "routeSource" | "message">,
  opts?: {
    pinnedMessageId?: string;
    activeEmailId?: string;
    focusedEventId?: string;
  },
): ConversationState {
  const sources = result.message.sources ?? [];
  const mailFocusTools: ToolName[] = ["read_email", "draft_reply", "search_email", "track_reply"];
  const tool = result.toolUsed ?? undefined;
  const fromMailTool =
    tool && mailFocusTools.includes(tool) && sources[0] ? sources[0] : undefined;

  const focusedMessageId =
    opts?.activeEmailId ||
    opts?.pinnedMessageId ||
    fromMailTool ||
    prev?.focusedMessageId;

  const pendingClarification =
    result.routeSource === "clarify" ? result.message.text.slice(0, 280) : undefined;

  return {
    focusedMessageId,
    focusedEventId: opts?.focusedEventId ?? prev?.focusedEventId,
    lastTool: tool ?? prev?.lastTool,
    pendingClarification,
  };
}
