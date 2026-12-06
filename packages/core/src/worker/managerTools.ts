/** Iselle (manager) tools — the only ones exposed to Gemini function calling. */

export const MANAGER_TOOL_NAMES = [
  "delegate_scheduler",
  "delegate_mail",
  "delegate_briefing",
  "answer_directly",
] as const;

export type ManagerToolName = (typeof MANAGER_TOOL_NAMES)[number];

export interface ManagerToolDefinition {
  name: ManagerToolName;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const MANAGER_TOOL_REGISTRY: ManagerToolDefinition[] = [
  {
    name: "delegate_scheduler",
    description:
      "Hand calendar work to the Scheduler specialist: free slots, meetings, conflicts, reminders.",
    parameters: {
      type: "object",
      properties: {
        goal: { type: "string", description: "What the scheduler should do." },
        toolHint: {
          type: "string",
          enum: [
            "find_free_slots",
            "create_meeting",
            "list_conflicts",
            "set_reminder",
            "list_reminders",
            "cancel_reminder",
          ],
          description: "Preferred scheduler tool if clear.",
        },
      },
      required: ["goal"],
    },
  },
  {
    name: "delegate_mail",
    description: "Hand inbox work to the Mail specialist: search, draft reply, track reply.",
    parameters: {
      type: "object",
      properties: {
        goal: { type: "string", description: "What mail should do." },
        toolHint: {
          type: "string",
          enum: ["search_email", "draft_reply", "compose_email", "read_email", "track_reply"],
          description: "Preferred mail tool if clear.",
        },
      },
      required: ["goal"],
    },
  },
  {
    name: "delegate_briefing",
    description: "Hand briefing work to the Briefing specialist: daily briefing or meeting prep.",
    parameters: {
      type: "object",
      properties: {
        goal: { type: "string", description: "What briefing should produce." },
        toolHint: {
          type: "string",
          enum: ["daily_briefing", "meeting_prep"],
          description: "Preferred briefing tool if clear.",
        },
      },
      required: ["goal"],
    },
  },
  {
    name: "answer_directly",
    description: "Answer greetings or vague help without a specialist.",
    parameters: {
      type: "object",
      properties: {
        replyHint: { type: "string", description: "Tone or topic hint." },
      },
    },
  },
];

export function toManagerGeminiDeclarations(): Array<{
  name: string;
  description: string;
  parameters: ManagerToolDefinition["parameters"];
}> {
  return MANAGER_TOOL_REGISTRY.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
}

export function isManagerToolName(name: string): name is ManagerToolName {
  return (MANAGER_TOOL_NAMES as readonly string[]).includes(name);
}
