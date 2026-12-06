import type { ToolName } from "../worker/tools/registry.ts";
import type { SpecialistId } from "./types.ts";

/** Least privilege — enforced in code, not only in prompts. */
export const SPECIALIST_ALLOWLIST: Record<SpecialistId, readonly ToolName[]> = {
  scheduler: [
    "find_free_slots",
    "create_meeting",
    "move_meeting",
    "edit_event",
    "list_conflicts",
    "set_reminder",
    "list_reminders",
    "cancel_reminder",
    "check_attendee_availability",
  ],
  mail: [
    "search_email",
    "draft_reply",
    "compose_email",
    "read_email",
    "track_reply",
    "find_contact",
    "prioritize_emails",
  ],
  briefing: ["daily_briefing", "recap", "prep_next_meeting", "general_chat"],
} as const;

/**
 * Map a domain tool → specialist. `general_chat` is Iselle's by default;
 * only meeting-prep phrasing belongs to briefing.
 */
export function specialistForTool(tool: ToolName, userText?: string): SpecialistId | null {
  if (tool === "general_chat") {
    if (userText && /meeting brief|prep for|brief me for|who is|nächstes meeting/i.test(userText)) {
      return "briefing";
    }
    return null;
  }
  for (const [agent, tools] of Object.entries(SPECIALIST_ALLOWLIST) as Array<
    [SpecialistId, readonly ToolName[]]
  >) {
    if (tools.includes(tool)) return agent;
  }
  return null;
}

export function assertSpecialistMayCall(agent: SpecialistId, tool: ToolName): void {
  if (!SPECIALIST_ALLOWLIST[agent].includes(tool)) {
    throw new SpecialistPermissionError(agent, tool);
  }
}

export class SpecialistPermissionError extends Error {
  readonly agent: SpecialistId;
  readonly tool: ToolName;
  constructor(agent: SpecialistId, tool: ToolName) {
    super(`Specialist "${agent}" is not allowed to call tool "${tool}"`);
    this.name = "SpecialistPermissionError";
    this.agent = agent;
    this.tool = tool;
  }
}
