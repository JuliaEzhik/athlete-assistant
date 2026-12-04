/** Assistant tool registry — one JSON schema + description per action (for Gemini). */

export const TOOL_NAMES = [
  "find_free_slots",
  "create_meeting",
  "move_meeting",
  "set_reminder",
  "search_email",
  "draft_reply",
  "read_email",
  "daily_briefing",
  "recap",
  "list_conflicts",
  "track_reply",
  "find_contact",
  "ask_clarification",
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
  /** Written for the model — use-when / not-for in EN + DE. */
  description: string;
  /** JSON Schema for Gemini function parameters. */
  parameters: ToolJsonSchema;
  /** Write actions must go through the approval gate. */
  requiresApproval: boolean;
  /** Semantic slots that must be known before execute (phase clarify). */
  requiredSlots?: string[];
}

export const TOOL_REGISTRY: ToolDefinition[] = [
  {
    name: "find_free_slots",
    description:
      "Use when: find open calendar times / gaps / availability (EN: free slot, when am I free; DE: freie Termine, wann hab ich Zeit). Not for: day agendas (use daily_briefing), creating the event (use create_meeting), or email. Pass date as YYYY-MM-DD in Europe/Berlin when known.",
    requiresApproval: false,
    requiredSlots: ["date"],
    parameters: {
      type: "object",
      properties: {
        date: {
          type: "string",
          description: "Day to search as YYYY-MM-DD (Europe/Berlin). Prefer ISO over relative words.",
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
        attendee: {
          type: "string",
          description: "Person to meet if named (e.g. Anna).",
        },
      },
      required: ["date"],
    },
  },
  {
    name: "create_meeting",
    description:
      "Use when: she wants to book / create a calendar event with a clear title and time (EN: schedule a meeting; DE: Termin anlegen). Not for: only checking availability (find_free_slots) or day plans. Always needs Approve. Prefer start as YYYY-MM-DDTHH:MM Europe/Berlin.",
    requiresApproval: true,
    requiredSlots: ["participants", "date", "duration"],
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Meeting title/name." },
        start: {
          type: "string",
          description: "Start as YYYY-MM-DDTHH:MM (Europe/Berlin) when known.",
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
    name: "move_meeting",
    description:
      "Use when: move / reschedule / verschieben an existing calendar event (EN: move it, reschedule; DE: verschieb das). Not for: creating a new meeting. Always needs Approve. Pass eventId from calendar/focus and newTime as YYYY-MM-DDTHH:MM. If the event is unclear, call ask_clarification for slot=event first.",
    requiresApproval: true,
    requiredSlots: ["event", "new_time"],
    parameters: {
      type: "object",
      properties: {
        eventId: {
          type: "string",
          description: "sourceEventId of the meeting to move.",
        },
        newTime: {
          type: "string",
          description: "New start as YYYY-MM-DDTHH:MM (Europe/Berlin).",
        },
        titleHint: {
          type: "string",
          description: "Optional title fragment if eventId unknown.",
        },
      },
    },
  },
  {
    name: "set_reminder",
    description:
      "Use when: remind / don't forget / erinnere mich (EN+DE). Not for: calendar meetings or email drafts. Always needs Approve. Prefer when as YYYY-MM-DDTHH:MM Europe/Berlin (e.g. 2026-12-03T18:00).",
    requiresApproval: true,
    requiredSlots: ["what", "when"],
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "What to remind about." },
        when: {
          type: "string",
          description: "When as YYYY-MM-DDTHH:MM (Europe/Berlin) when known.",
        },
      },
      required: ["text", "when"],
    },
  },
  {
    name: "search_email",
    description:
      "Use when: find / search mail by person, brand, or topic (EN: what's up with the Nike contract; DE: was sagte Nike). Not for: day agendas, or reading one focused email (read_email). Not daily_briefing.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query (person, brand, topic)." },
      },
      required: ["query"],
    },
  },
  {
    name: "draft_reply",
    description:
      "Use when: write / draft a reply or invite (EN: reply saying yes; DE: Antwort schreiben, sag zu). Also for tone refine (shorter, softer, kürzer). Not for: only reading mail. Always needs Approve to send.",
    requiresApproval: true,
    requiredSlots: ["message"],
    parameters: {
      type: "object",
      properties: {
        messageId: {
          type: "string",
          description: "Exact source message id when known from Focus/Inbox.",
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
          description: "User intent for the draft, e.g. accept, decline, ask for later, make shorter.",
        },
      },
    },
  },
  {
    name: "read_email",
    description:
      "Use when: show / summarise a specific email (EN: what did they want, summarize that email; DE: worum ging's da, was stand in der Mail). Prefer focused messageId from context. Not for: inbox search across many threads (search_email).",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        messageId: {
          type: "string",
          description: "Exact source message id when known from Focus/Inbox.",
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
    description:
      "Use when: day plan / agenda / schedule overview (EN: what's on tomorrow, walk me through today; DE: was steht morgen an, was hab ich heute). Not for: 'what's up with the Nike contract' (search_email), free-slot search, or thanks/greetings. Pass date as YYYY-MM-DD Europe/Berlin.",
    requiresApproval: false,
    requiredSlots: ["date"],
    parameters: {
      type: "object",
      properties: {
        date: {
          type: "string",
          description: "Day as YYYY-MM-DD (Europe/Berlin). Prefer ISO; default today.",
        },
      },
    },
  },
  {
    name: "recap",
    description:
      "Use for: did I miss anything, what happened yesterday, catch me up, recap of last week, was habe ich verpasst, was war gestern los, fass die Woche zusammen. Not for: today's forward-looking agenda (daily_briefing). Pass from/to as YYYY-MM-DD Europe/Berlin; default from = yesterday.",
    requiresApproval: false,
    requiredSlots: ["date"],
    parameters: {
      type: "object",
      properties: {
        from: {
          type: "string",
          description: "Range start YYYY-MM-DD (Europe/Berlin). Default yesterday.",
        },
        to: {
          type: "string",
          description: "Range end YYYY-MM-DD inclusive (Europe/Berlin). Default same as from.",
        },
        focus: {
          type: "string",
          description: 'Optional focus, e.g. "deadlines" to lead with Deadlines.',
        },
      },
    },
  },
  {
    name: "list_conflicts",
    description:
      "Use when: calendar clashes / overlaps / double-booking (EN: any clashes; DE: überschneidet sich was). Not for: free-slot search or day briefing.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        range: {
          type: "string",
          description: "Optional range: today, week, or all. Default all upcoming.",
        },
      },
    },
  },
  {
    name: "track_reply",
    description:
      "Use when: watch a thread for a reply / follow up (EN: track reply; DE: Antwort abwarten). Always needs Approve. Not for: drafting the reply itself.",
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
    name: "find_contact",
    description:
      "Use when: look up a person by name (EN: who is Anna, find contact; DE: wer ist Anna, Kontaktdaten). Returns email, role, org, recent threads. Not for: drafting the email itself (draft_reply) or day plans.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Name, org, or email fragment to look up.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "ask_clarification",
    description:
      "Use when: the request is ambiguous or a required detail is missing (EN: which meeting?, which email?; DE: welchen Termin?, welche Mail?). Ask ONE short question in the user's language. Options (2–3) must come from context (events, emails, contacts, recent days). Put your best guess first. Not for: answering a clear request — call the real tool instead. Never use this to dump a capability list.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        question: {
          type: "string",
          description: "One short clarifying question in the user's language.",
        },
        options: {
          type: "array",
          description: "2–3 options from real context; each has label + value.",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              value: { type: "string" },
            },
            required: ["label", "value"],
          },
        },
        best_guess: {
          type: "string",
          description: "Value of the best-guess option (usually options[0].value).",
        },
        missing_slot: {
          type: "string",
          description: "Which slot is missing: event | message | date | new_time | duration | participants | intent.",
        },
        for_tool: {
          type: "string",
          description: "Tool to run after the user answers (e.g. move_meeting, draft_reply).",
        },
      },
      required: ["question", "options"],
    },
  },
  {
    name: "general_chat",
    description:
      "Use when: greetings, thanks, short social (EN: hi, thanks, cool; DE: hallo, danke), meeting prep by name (prep me for the MjamJam interview), or explicit help (what can you do / was kannst du). Not for: day plans (daily_briefing) or mail search. For thanks use replyHint thanks. Never dump a help menu unless replyHint is help.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        replyHint: {
          type: "string",
          description:
            "Hint: greeting | thanks | help | meeting_prep | or a short topic. Prefer thanks for thanks!/cool/danke.",
        },
        eventName: {
          type: "string",
          description: "Named event for meeting prep if mentioned.",
        },
      },
    },
  },
];

export function toolByName(name: string): ToolDefinition | undefined {
  return TOOL_REGISTRY.find((t) => t.name === name);
}

export function isToolName(name: string): name is ToolName {
  return (TOOL_NAMES as readonly string[]).includes(name);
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
