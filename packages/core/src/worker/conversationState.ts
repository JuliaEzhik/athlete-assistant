/**
 * Per-chat conversation state (phase f) — focused email/event, last tool, pending clarify.
 */

import type { AssistantTurnResult } from "./assistantTypes.ts";
import type { ConversationFocus, PendingClarification } from "./context/buildTurnContext.ts";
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
  result: Pick<
    AssistantTurnResult,
    | "toolUsed"
    | "routeSource"
    | "message"
    | "briefingDate"
    | "pendingClarification"
    | "lastResult"
    | "meetingDraft"
  >,
  opts?: {
    pinnedMessageId?: string;
    activeEmailId?: string;
    focusedEventId?: string;
    lastDate?: string;
  },
): ConversationState {
  const sources = result.message.sources ?? [];
  const mailFocusTools: ToolName[] = [
    "read_email",
    "draft_reply",
    "search_email",
    "track_reply",
    "prioritize_emails",
  ];
  const listTools: ToolName[] = [
    "daily_briefing",
    "recap",
    "search_email",
    "prioritize_emails",
  ];
  const tool = result.toolUsed ?? undefined;
  const fromMailTool =
    tool && mailFocusTools.includes(tool) && sources[0] ? sources[0] : undefined;
  const fromLastResult =
    result.lastResult?.emails[0]?.id ??
    (tool && listTools.includes(tool) ? sources[0] : undefined);

  const focusedMessageId =
    opts?.activeEmailId ||
    opts?.pinnedMessageId ||
    fromMailTool ||
    fromLastResult ||
    prev?.focusedMessageId;

  const fromEventSource = sources.find((s) => /(?:^|_)evt|_event/i.test(s));
  const focusedEventId = opts?.focusedEventId || fromEventSource || prev?.focusedEventId;

  let pendingClarification: PendingClarification | string | undefined;
  let clarifyCount = prev?.clarifyCount ?? 0;
  let lastClarifyQuestion = prev?.lastClarifyQuestion;

  if (result.pendingClarification || tool === "ask_clarification") {
    pendingClarification =
      result.pendingClarification ??
      ({
        question: result.message.text.slice(0, 280),
        options: result.message.clarifyOptions ?? [],
      } satisfies PendingClarification);
    const q =
      typeof pendingClarification === "string"
        ? pendingClarification
        : pendingClarification.question;
    if (q && q !== lastClarifyQuestion) {
      clarifyCount = (prev?.clarifyCount ?? 0) + 1;
      lastClarifyQuestion = q;
    } else {
      clarifyCount = (prev?.clarifyCount ?? 0) + 1;
    }
  } else {
    // Cleared after any non-clarify turn (including resolved follow-up).
    pendingClarification = undefined;
    clarifyCount = 0;
    lastClarifyQuestion = undefined;
  }

  const lastDate = opts?.lastDate ?? result.briefingDate ?? prev?.lastDate;

  const meetingDraft =
    result.meetingDraft === null
      ? undefined
      : result.meetingDraft !== undefined
        ? result.meetingDraft
        : prev?.meetingDraft;

  return {
    focusedMessageId,
    focusedEventId,
    lastTool: tool ?? prev?.lastTool,
    pendingClarification,
    lastDate,
    clarifyCount,
    lastClarifyQuestion,
    lastResult: result.lastResult ?? prev?.lastResult,
    ...(meetingDraft !== undefined ? { meetingDraft } : { meetingDraft: undefined }),
  };
}
