/** Assistant tool registry — one JSON schema + description per action (for Gemini). */

export const TOOL_NAMES = [
  "find_free_slots",
  "create_meeting",
  "move_meeting",
  "edit_event",
  "set_reminder",
  "list_reminders",
  "cancel_reminder",
  "check_attendee_availability",
  "search_email",
  "draft_reply",
  "compose_email",
  "read_email",
  "daily_briefing",
  "recap",
  "prep_next_meeting",
  "list_conflicts",
  "track_reply",
  "find_contact",
  "prioritize_emails",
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
      "Use when: list free times on a day inside the meeting-booking flow (including today). EN: free slot, when am I free; DE: freie Termine. Not for: day agendas (daily_briefing) or email. Pass date as YYYY-MM-DD Europe/Berlin. Default durationMinutes 30.",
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
          description: "Meeting length in minutes (default 30).",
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
      "Use when: schedule/plan/book/set up/add a meeting, Termin anlegen/eintragen/planen/machen, Meeting planen — even if day, time, title or attendees are missing (start the guided Scheduler flow). Never draft email / draft_reply for calendar invites. Calendar invites use attendees on the event. Never daily_briefing. Prefer start as YYYY-MM-DDTHH:MM Europe/Berlin. Default duration 30 min if omitted. Attendees optional.",
    requiresApproval: true,
    requiredSlots: ["title", "start"],
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Meeting title/name." },
        start: {
          type: "string",
          description: "Start as YYYY-MM-DDTHH:MM (Europe/Berlin) when known.",
        },
        durationMinutes: {
          type: "number",
          description: "Length in minutes (optional; default 30).",
        },
        attendees: {
          type: "string",
          description: "Optional comma-separated names or emails.",
        },
        location: { type: "string", description: "Room or address if known." },
        conferenceLink: { type: "string", description: "Video link if known." },
      },
      required: ["title", "start"],
    },
  },
  {
    name: "check_attendee_availability",
    description:
      "Use when: in the meeting flow, check whether a named attendee's email is free on a day/time. Args: email, date (YYYY-MM-DD), optional start HH:MM, durationMinutes. Returns available yes/no/unknown — never invent their calendar. Not for email drafts.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        email: { type: "string", description: "Attendee email to check." },
        date: {
          type: "string",
          description: "Day as YYYY-MM-DD (Europe/Berlin).",
        },
        start: {
          type: "string",
          description: "Optional start HH:MM Europe/Berlin.",
        },
        durationMinutes: {
          type: "number",
          description: "Meeting length in minutes (default 30).",
        },
      },
      required: ["email", "date"],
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
    name: "edit_event",
    description:
      "Use when: after a created-meeting recap, change that event — make the duration 1 hour, extend to 90 min, move to 3pm, add Anna, rename to X (EN+DE: mach die Dauer 1 Stunde, verlängere, verschieb auf 15 Uhr, füg Anna hinzu, nenn es X). Use eventId from ## Last created event. Never daily_briefing / create_meeting / repeat the recap. Always needs Approve for calendar writes.",
    requiresApproval: true,
    parameters: {
      type: "object",
      properties: {
        eventId: {
          type: "string",
          description: "sourceEventId from ## Last created event when known.",
        },
        change: {
          type: "string",
          enum: ["duration", "move", "add_attendee", "rename", "location"],
          description: "Which field to change.",
        },
        durationMinutes: {
          type: "number",
          description: "New length in minutes (for change=duration).",
        },
        newStart: {
          type: "string",
          description: "New start as YYYY-MM-DDTHH:MM Europe/Berlin (for change=move).",
        },
        attendee: {
          type: "string",
          description: "Person to add (for change=add_attendee).",
        },
        newTitle: {
          type: "string",
          description: "New calendar title (for change=rename).",
        },
      },
      required: ["change"],
    },
  },
  {
    name: "set_reminder",
    description:
      "Use when: remind / don't forget / erinnere mich (EN+DE). Not for: listing or cancelling reminders, calendar meetings or email drafts. Always needs Approve. Prefer when as YYYY-MM-DDTHH:MM Europe/Berlin (e.g. 2026-12-03T18:00).",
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
    name: "list_reminders",
    description:
      "Use when: what/which reminders do I have, welche Erinnerungen (EN+DE). Read-only. Not for creating or cancelling.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "cancel_reminder",
    description:
      "Use when: cancel/delete/remove a reminder, lösch/streich Erinnerung (EN+DE). Proposes a cancel card — never creates a new reminder.",
    requiresApproval: true,
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Hint matching the reminder text." },
        reminderId: { type: "string", description: "Id of the reminder to cancel." },
      },
    },
  },
  {
    name: "search_email",
    description:
      "Use when: find / search mail by person, brand, or topic (EN: what's up with the Nike contract; DE: was sagte Nike). Not for: day agendas, or reading one focused email (read_email). Not daily_briefing. Not 'which email is most important' (prioritize_emails).",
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
    name: "prioritize_emails",
    description:
      "Use when: which email is most important / most urgent, welche Mail ist am wichtigsten, what's the priority, 'and the second one?' after a briefing or email list. Rank from ## Last result emails (or inbox). Not for: searching by brand (search_email) or drafting a reply (draft_reply).",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        ordinal: {
          type: "number",
          description: "1-based item from the last list (e.g. 2 for 'the second one'). Omit to rank by importance.",
        },
        focus: {
          type: "string",
          description: 'Optional focus, e.g. "emails".',
        },
      },
    },
  },
  {
    name: "draft_reply",
    description:
      "Use when: she asks to reply to an existing email thread (EN: reply saying yes, draft a reply to this email; DE: Antwort schreiben, antworte auf diese Mail). Also for tone refine on that reply (shorter, softer, kürzer). Not for: composing a brand-new email to someone (compose_email), scheduling, or Termin anlegen. Always needs Approve to send.",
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
    name: "compose_email",
    description:
      "Use when: she wants a *new* outgoing email (not a reply) — EN: write an email, send email to my manager; DE: E-Mail schreiben, schreib eine E-Mail an…. Collect recipient + what to say, then propose a send_email card. Not for: reply to this email / draft_reply, meetings, or track_reply. Always needs Approve to send.",
    requiresApproval: true,
    parameters: {
      type: "object",
      properties: {
        to: {
          type: "string",
          description: "Recipient email or name (e.g. my manager, markus@…).",
        },
        intent: {
          type: "string",
          description: "What the email should say / ask.",
        },
        subject: {
          type: "string",
          description: "Optional subject line.",
        },
        body: {
          type: "string",
          description: "Optional full body if already drafted.",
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
      "Use when: day plan / agenda / overview (EN: what's on tomorrow, walk me through today; DE: was steht morgen an, was hab ich heute). Not for: schedule/plan/book/set up/add a meeting, Termin anlegen/eintragen, Meeting planen (those are create_meeting or find_free_slots — today/heute is then the event date). Not for free-slot search, mail search, or thanks/greetings. Pass date as YYYY-MM-DD Europe/Berlin.",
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
    name: "prep_next_meeting",
    description:
      "Use when: brief me for my next meeting / brief me für mein nächstes Meeting / prep for my next meeting / nächstes Meeting vorbereiten. Also for a named meeting brief when she says prep/brief for X. Next = earliest non-cancelled non-all-day event with end > now (in-progress counts). Never treat 'my next meeting' as a title. Never prioritize_emails. Sets focused event.",
    requiresApproval: false,
    parameters: {
      type: "object",
      properties: {
        titleHint: {
          type: "string",
          description: "Optional event title fragment when she named a meeting; omit for next upcoming.",
        },
        ordinal: {
          type: "number",
          description: "1-based index into ## Last result events (e.g. brief the second one).",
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
      "Use when: watch a thread for a reply (EN: track reply on the sponsor email; DE: Antwort verfolgen). Ask which thread (or confirm one match with Yes/Other), then brief from the stored summary and arm a watch — Approve is not required. Not for drafting a send.",
    requiresApproval: false,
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
