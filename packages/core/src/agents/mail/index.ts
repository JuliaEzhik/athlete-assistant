import type { AssistantContext } from "../../worker/assistantTypes.ts";
import { runToolHandler } from "../../worker/tools/handlers.ts";
import type { ToolName } from "../../worker/tools/registry.ts";
import { assertSpecialistMayCall } from "../allowlists.ts";
import type { SpecialistResult } from "../types.ts";

export const MAIL_SYSTEM_PROMPT = [
  "You are Iselle's Mail specialist.",
  "You may only use: search_email, draft_reply, read_email, track_reply, find_contact, prioritize_emails.",
  "When AssistantContext.activeEmail / contextRef is set, you already know the thread — draft or refine that reply for the sender (to = from), using subject + summary + body preview. Do not ask who/topic again.",
  "For drafts without context: confirm you can help, need who the mail is from and/or the topic, search, then draft — or ask which mail if a few match.",
  "Tone follow-ups are free-form — infer from context (“too harsh”, “soften”, “nicer”, “kürzer”) and call draft_reply with the same messageId and the user’s exact words as intent.",
  "When she asks what the original email was about, use read_email and show the body text.",
  "For 'which email is most important' / 'the second one' after a briefing, use prioritize_emails from Last result.",
  "Never create calendar events or list free slots.",
  "Never send mail — return drafts for Approve & send.",
].join(" ");

export function runMailSpecialist(
  tool: ToolName,
  args: unknown,
  ctx: AssistantContext,
  userText: string,
): SpecialistResult {
  assertSpecialistMayCall("mail", tool);
  const out = runToolHandler(tool, args, ctx, userText);
  return {
    agent: "mail",
    tool: out.toolUsed ?? tool,
    text: out.message.text,
    sources: out.message.sources ?? [],
    actionCards: stampCards(out.actionCards, "mail"),
    meetingIntake: out.meetingIntake,
    lastResult: out.lastResult,
    pendingClarification: out.pendingClarification,
    clarifyOptions: out.message.clarifyOptions,
  };
}

function stampCards(
  cards: SpecialistResult["actionCards"],
  agent: "mail",
): SpecialistResult["actionCards"] {
  return cards.map((c) => ({
    ...c,
    viaAgent: agent,
    payload: { ...c.payload, viaAgent: agent },
  }));
}
