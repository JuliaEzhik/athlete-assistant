import type { AssistantContext } from "../../worker/assistantTypes.ts";
import { runToolHandler } from "../../worker/tools/handlers.ts";
import type { ToolName } from "../../worker/tools/registry.ts";
import { assertSpecialistMayCall } from "../allowlists.ts";
import type { SpecialistResult } from "../types.ts";

export const SCHEDULER_SYSTEM_PROMPT = [
  "You are Iselle's Scheduler specialist.",
  "You may only use: find_free_slots, create_meeting, move_meeting, edit_event, list_conflicts, set_reminder.",
  "Never send mail or triage inbox. Never write calendars without an approval card.",
  "Prefer proposing free slots before locking a meeting time.",
].join(" ");

export function runSchedulerSpecialist(
  tool: ToolName,
  args: unknown,
  ctx: AssistantContext,
  userText: string,
): SpecialistResult {
  assertSpecialistMayCall("scheduler", tool);
  const out = runToolHandler(tool, args, ctx, userText);
  return {
    agent: "scheduler",
    tool: out.toolUsed ?? tool,
    text: out.message.text,
    sources: out.message.sources ?? [],
    actionCards: stampCards(out.actionCards, "scheduler"),
    meetingIntake: out.meetingIntake,
    pendingClarification: out.pendingClarification,
    clarifyOptions: out.message.clarifyOptions,
    lastResult: out.lastResult,
    briefingDate: out.briefingDate,
    meta: out.focusedEventId ? { focusedEventId: out.focusedEventId } : undefined,
  };
}

function stampCards(
  cards: SpecialistResult["actionCards"],
  agent: "scheduler",
): SpecialistResult["actionCards"] {
  return cards.map((c) => ({
    ...c,
    viaAgent: agent,
    payload: { ...c.payload, viaAgent: agent },
  }));
}
