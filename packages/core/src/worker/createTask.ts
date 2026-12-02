import type { ActionCard, NormalizedMessage } from "../schemas.ts";

/** Build a create_task action card from an inbox message (Google Tasks stretch). */
export function taskCardFromMessage(
  message: NormalizedMessage,
  opts?: { due?: string; notes?: string },
): ActionCard {
  const title = message.subject.replace(/^(re|fw|fwd):\s*/i, "").trim() || "Follow up";
  return {
    type: "create_task",
    title: "Create Google Task",
    summary: title.slice(0, 120),
    payload: {
      title,
      notes: opts?.notes ?? `From ${message.from}`,
      due: opts?.due,
      messageId: message.sourceMessageId,
      list: "default",
    },
    status: "proposed",
    sources: [message.sourceMessageId],
  };
}
