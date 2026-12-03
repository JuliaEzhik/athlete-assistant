/** Assistant tool registry — one JSON schema + one-line description per action (for Gemini). */

export const TOOL_NAMES = [
  "find_free_slots",
  "create_meeting",
  "set_reminder",
  "search_email",
  "draft_reply",
  "read_email",
  "daily_briefing",
  "list_conflicts",
  "track_reply",
  "general_chat",
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export interface ToolJsonSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
}

export interface ToolDefinition {
  name: ToolName;
  /** One line written for the model. */
  description: string;
  /** JSON Schema for Gemini function parameters. */
  parameters: ToolJsonSchema;
  /** Write actions must go through the approval gate. */
  requiresApproval: boolean;
}

export const TOOL_REGISTRY: ToolDefinition[] = [
  {
    name: "find_free_slots",
    description: "Find open calendar times on a date or range (duration optional).",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        date: {
          type: "string",
          description: "Day to search as YYYY-MM-DD, or relative like tomorrow.",
        },
        range: {
          type: "string",
          description: "Optional range hint, e.g. next week or Tue–Thu.",
        },
        durationMinutes: {
          type: "number",
          description: "Meeting length in minutes if known.",
        },
        partOfDay: {
          type: "string",
          enum: ["morning", "afternoon", "evening"],
          description: "Preferred part of day if mentioned (arvo = afternoon).",
        },
      },
      required: ["date"],
    },
  },
  {
    name: "create_meeting",
    description: "Propose a Google Calendar meeting (always needs user Approve).",
    requiresApproval: true,
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Meeting title/name." },
        start: {
          type: "string",
          description: "Start datetime ISO or relative (tomorrow 15:00).",
        },
        durationMinutes: { type: "number", description: "Length in minutes." },
        attendees: {
          type: "string",
          description: "Comma-separated names or emails if known.",
        },
        location: { type: "string", description: "Room or address if known." },
        conferenceLink: { type: "string", description: "Video link if known." },
      },
      required: ["title", "start", "durationMinutes"],
    },
  },
  {
    name: "set_reminder",
    description: "Propose a reminder (Approve before it is saved).",
    requiresApproval: true,
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "What to remind about." },
        when: {
          type: "string",
          description: "When, e.g. tomorrow, 2026-12-03T10:00, soon.",
        },
      },
      required: ["text", "when"],
    },
  },
  {
    name: "search_email",
    description: "Search both inboxes by person, topic, or keyword.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query." },
      },
      required: ["query"],
    },
  },
  {
    name: "draft_reply",
    description:
      "Draft an email reply. Needs who (sender) and/or topic; if several mails match, ask which one. Always needs Approve to send.",
    requiresApproval: true,
    parameters: {
      type: "object",
      properties: {
        messageId: {
          type: "string",
          description: "Exact source message id when known.",
        },
        query: {
          type: "string",
          description: "Search for the thread: person, brand, or subject keywords.",
        },
        fromHint: {
          type: "string",
          description: "Who the email is from (name, brand, or address).",
        },
        topic: {
          type: "string",
          description: "What the email is about.",
        },
        intent: {
          type: "string",
          description: "User intent for the draft, e.g. accept, decline, ask for later.",
        },
      },
    },
  },
  {
    name: "read_email",
    description:
      "Show the original email text (subject, from, body). Use when she asks what an email was about or to read/show the original.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        messageId: {
          type: "string",
          description: "Exact source message id when known from context.",
        },
        query: {
          type: "string",
          description: "Subject or sender to find if messageId is unknown.",
        },
      },
    },
  },
  {
    name: "daily_briefing",
    description: "Summarise schedule, top emails, deadlines and rest gaps for a day.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        date: {
          type: "string",
          description: "Day as YYYY-MM-DD or today/tomorrow; default today.",
        },
      },
    },
  },
  {
    name: "list_conflicts",
    description:
      "List calendar conflicts / overlapping appointments across Google and Microsoft calendars.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        range: {
          type: "string",
          description: "Optional range hint: today, week, or all. Default all upcoming.",
        },
      },
    },
  },
  {
    name: "track_reply",
    description: "Watch a thread for a reply (Approve to start tracking).",
    requiresApproval: true,
    parameters: {
      type: "object",
      properties: {
        threadId: { type: "string", description: "Thread id if known." },
        messageId: { type: "string", description: "Source message id if known." },
        query: {
          type: "string",
          description: "How to find the thread, e.g. sponsor or ApexWear.",
        },
      },
    },
  },
  {
    name: "general_chat",
    description: "Greetings, help, or anything that is not a calendar/mail tool.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        replyHint: {
          type: "string",
          description: "Short hint for the reply tone or topic.",
        },
      },
    },
  },
];

export function toolByName(name: string): ToolDefinition | undefined {
  return TOOL_REGISTRY.find((t) => t.name === name);
}

/** Gemini-ready functionDeclarations payload. */
export function toGeminiFunctionDeclarations(): Array<{
  name: string;
  description: string;
  parameters: ToolJsonSchema;
}> {
  return TOOL_REGISTRY.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
}
