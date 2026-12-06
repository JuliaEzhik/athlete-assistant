import type { AssistantContext } from "../../worker/assistantTypes.ts";
import { runToolHandler } from "../../worker/tools/handlers.ts";
import type { ToolName } from "../../worker/tools/registry.ts";
import { assertSpecialistMayCall } from "../allowlists.ts";
import type { SpecialistResult } from "../types.ts";

export const BRIEFING_SYSTEM_PROMPT = [
  "You are Iselle's Briefing specialist.",
  "You may only use: daily_briefing, recap, prep_next_meeting, and meeting prep (general_chat with meeting-brief intent).",
  "Never schedule meetings or send mail.",
].join(" ");

export function runBriefingSpecialist(
  tool: ToolName,
  args: unknown,
  ctx: AssistantContext,
  userText: string,
): SpecialistResult {
  assertSpecialistMayCall("briefing", tool);
  // Meeting prep rides on prep_next_meeting or general_chat with meeting-brief phrasing.
  const effectiveText =
    tool === "general_chat" && !/meeting brief|prep for|who is|nächstes/i.test(userText)
      ? `meeting brief: ${userText}`
      : userText;
  const out = runToolHandler(tool, args, ctx, effectiveText);
  return {
    agent: "briefing",
    tool: out.toolUsed ?? tool,
    text: out.message.text,
    sources: out.message.sources ?? [],
    actionCards: stampCards(out.actionCards, "briefing"),
    meetingIntake: out.meetingIntake,
    briefingDate: out.briefingDate,
    lastResult: out.lastResult,
    pendingClarification: out.pendingClarification,
    clarifyOptions: out.message.clarifyOptions,
    meta: out.focusedEventId ? { focusedEventId: out.focusedEventId } : undefined,
  };
}

function stampCards(
  cards: SpecialistResult["actionCards"],
  agent: "briefing",
): SpecialistResult["actionCards"] {
  return cards.map((c) => ({
    ...c,
    viaAgent: agent,
    payload: { ...c.payload, viaAgent: agent },
  }));
}
