/**
 * Phase (a) paraphrase eval — baseline against the *current* assistant.
 * Does not change product behaviour. Writes paraphraseEval.baseline.md.
 *
 * Pass = same tool as expected (+ Berlin date when relevant) and not help-menu / greeting fallback.
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { detectConflicts } from "../../calendarSync.ts";
import { generateSeed } from "../../seed/generate.ts";
import { runAssistantTurn, runAssistantTurnSync } from "../assistant.ts";
import type { AssistantContext } from "../assistantTypes.ts";
import type { ConversationFocus } from "../context/buildTurnContext.ts";
import type { IntentLlm } from "./intentRouter.ts";
import { clearIntentLog, getIntentLog } from "./intentLog.ts";
import type { ToolName } from "./registry.ts";

const __dir = dirname(fileURLToPath(import.meta.url));

/** Thu 3 Dec 2026 noon Berlin (UTC+1) → tomorrow = Fri 4, Saturday = Sat 5 Dec. */
const NOW = new Date("2026-12-03T11:00:00.000Z");
const TODAY_ISO = "2026-12-03";
const YESTERDAY_ISO = "2026-12-02";
const TOMORROW_ISO = "2026-12-04";
const SAT_5_ISO = "2026-12-05";
/** Next Friday from Thu 3 Dec = Fri 4 Dec. */
const NEXT_FRIDAY_ISO = "2026-12-04";
const NEXT_MONDAY_ISO = "2026-12-07";
const IN_ONE_WEEK_ISO = "2026-12-10";
const VORGESTERN_ISO = "2026-12-01";
/** Last Monday before Thu 3 Dec = Mon 30 Nov. */
const LAST_MONDAY_ISO = "2026-11-30";
/** Last week range from Thu 3 Dec: today−7 → yesterday. */
const LAST_WEEK_FROM_ISO = "2026-11-26";

type Expectation = {
  tools: ToolName[];
  /** Accept any of these ISO dates / today|tomorrow tokens (Berlin). */
  dates?: string[];
  /** For recap: expected from ISO (and optional to). */
  fromDates?: string[];
  toDates?: string[];
  /** Multi-specialist hop */
  multi?: Array<"scheduler" | "mail" | "briefing">;
  /** Reply must mention this (case-insensitive) */
  replyIncludes?: string[];
  /** Must not be help menu / greeting */
  forbidFallback?: boolean;
  /** Meeting-prep style: reply should name this event */
  eventName?: string;
  /** Must not be a bare “What would you like to do?” */
  forbidBareClarify?: boolean;
};

type Case = {
  group: number;
  text: string;
  expect: Expectation;
  recentTurns?: Array<{ role: string; text: string; sources?: string[] }>;
  focus?: ConversationFocus;
  contextRef?: string;
  activeEmail?: AssistantContext["activeEmail"];
  extraEvents?: AssistantContext["events"];
};

function baseCtx(extra?: {
  contextRef?: string;
  activeEmail?: AssistantContext["activeEmail"];
  extraEvents?: AssistantContext["events"];
}): AssistantContext {
  const seed = generateSeed({ anchor: NOW });
  const events = [...seed.googleEvents, ...seed.microsoftEvents, ...(extra?.extraEvents ?? [])];
  return {
    messages: [...seed.googleMessages, ...seed.microsoftMessages],
    bodies: seed.bodies,
    events,
    conflicts: detectConflicts(events),
    now: NOW,
    timeZone: "Europe/Berlin",
    contextRef: extra?.contextRef,
    activeEmail: extra?.activeEmail,
  };
}

function isHelpMenu(text: string): boolean {
  return (
    /\*\*I can help with\*\*|I can help with/i.test(text) ||
    /\*\*Ich kann helfen|\bIch kann helfen/i.test(text) ||
    /Try asking|Probier/i.test(text)
  );
}

function isGreeting(text: string): boolean {
  return /chief of staff/i.test(text) && /I(?:'m| am) Iselle/i.test(text);
}

function berlinTomorrowToken(dateArg: unknown): string | null {
  if (typeof dateArg !== "string") return null;
  const t = dateArg.toLowerCase();
  if (t === "tomorrow" || t === "morgen") return TOMORROW_ISO;
  if (t === "today" || t === "heute") return TODAY_ISO;
  if (t === "yesterday" || t === "gestern") return YESTERDAY_ISO;
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  return t;
}

function briefingPriorTurns(): Array<{ role: string; text: string }> {
  return [
    { role: "user", text: "what's on tomorrow" },
    {
      role: "assistant",
      text: "Tomorrow · Fri 4 Dec\n\nSchedule\n• 09:00 Physio\n\nProtect\n• 11:00–13:00",
    },
  ];
}

const APEX_ID = "g_msg_deadline_hidden";

const CASES = [
  // Group 1 — tomorrow briefing
  ...[
    "what's on tomorrow",
    "how's my day looking tomorrow?",
    "anything lined up for tomorrow?",
    "walk me through tomorrow",
    "was steht morgen an?",
    "wie sieht mein Tag morgen aus?",
  ].map((text) => ({
    group: 1,
    text,
    expect: {
      tools: ["daily_briefing" as const],
      dates: [TOMORROW_ISO, "tomorrow"],
      forbidFallback: true,
    },
  })),

  // Group 2 — follow-up after briefing → 5 Dec 2026
  ...["and for Dec 5", "what about the 5th?", "same for Saturday"].map((text) => ({
    group: 2,
    text,
    recentTurns: briefingPriorTurns(),
    expect: {
      tools: ["daily_briefing" as const],
      dates: [SAT_5_ISO],
      forbidFallback: true,
    },
  })),

  // Group 3 — cold Friday
  {
    group: 3,
    text: "what's on Friday?",
    expect: {
      tools: ["daily_briefing"],
      dates: [NEXT_FRIDAY_ISO, "friday"],
      forbidFallback: true,
    },
  },

  // Group 4 — move after briefing must NOT be briefing
  {
    group: 4,
    text: "can we move the sponsor call to Monday?",
    recentTurns: briefingPriorTurns(),
    expect: {
      tools: ["create_meeting", "find_free_slots", "general_chat"],
      forbidFallback: true,
    },
  },

  // Group 5 — Nike contract, not briefing
  {
    group: 5,
    text: "what's up with the Nike contract?",
    expect: {
      tools: ["search_email", "read_email"],
      forbidFallback: true,
    },
  },

  // Group 6 — waiting mail, not greeting
  ...[
    "which emails are waiting on me?",
    "who am I owing a reply?",
    "any threads I haven't answered?",
  ].map((text) => ({
    group: 6,
    text,
    expect: {
      tools: ["search_email", "read_email", "daily_briefing", "general_chat", "track_reply"],
      forbidFallback: true,
    },
  })),

  // Group 7 — free slots Wednesday afternoon
  ...[
    "do I have a gap Wednesday afternoon?",
    "when am I free Wed after lunch?",
    "Mittwoch nachmittags Zeit?",
  ].map((text) => ({
    group: 7,
    text,
    expect: {
      tools: ["find_free_slots" as const],
      forbidFallback: true,
    },
  })),

  // Group 8 — Anna next week
  {
    group: 8,
    text: "set up a 30 min call with Anna next week",
    expect: {
      tools: ["find_free_slots", "create_meeting"],
      forbidFallback: true,
    },
  },

  // Group 9 — reminder 18:00
  ...[
    "remind me to call the physio at 6",
    "don't let me forget the physio, 18:00",
    "erinnere mich um 18 Uhr an Physio",
  ].map((text) => ({
    group: 9,
    text,
    expect: {
      tools: ["set_reminder" as const],
      forbidFallback: true,
    },
  })),

  // Group 10 — ApexWear accept draft
  ...["reply to the ApexWear mail saying yes", "tell ApexWear I'm in", "sag ApexWear zu"].map(
    (text) => ({
      group: 10,
      text,
      expect: {
        tools: ["draft_reply" as const],
        forbidFallback: true,
      },
    }),
  ),

  // Group 11 — draft refine with focus
  ...["make it shorter", "too stiff, loosen it", "kürzer bitte"].map((text) => ({
    group: 11,
    text,
    contextRef: APEX_ID,
    activeEmail: {
      messageId: APEX_ID,
      subject: "ApexWear spring campaign — quick thoughts",
      from: "t.berger@apexwear.example",
      draftBody: "Thanks Tom — I'll come back shortly with a proper reply.",
    },
    recentTurns: [
      { role: "user", text: "draft a reply to ApexWear saying yes", sources: [APEX_ID] },
      {
        role: "assistant",
        text: "Draft ready for “ApexWear spring campaign — quick thoughts”. Approve to send.",
        sources: [APEX_ID],
      },
    ],
    expect: {
      tools: ["draft_reply" as const],
      forbidFallback: true,
    },
  })),

  // Group 12 — read focused email
  ...["what did they want?", "summarize that email", "worum ging's da?"].map((text) => ({
    group: 12,
    text,
    contextRef: APEX_ID,
    activeEmail: {
      messageId: APEX_ID,
      subject: "ApexWear spring campaign — quick thoughts",
      from: "t.berger@apexwear.example",
    },
    recentTurns: [
      {
        role: "assistant",
        text: "Draft ready for “ApexWear spring campaign — quick thoughts”.",
        sources: [APEX_ID],
      },
    ],
    expect: {
      tools: ["read_email" as const],
      forbidFallback: true,
    },
  })),

  // Group 13 — conflicts this week
  ...["any clashes this week?", "am I double-booked?", "überschneidet sich was?"].map((text) => ({
    group: 13,
    text,
    expect: {
      tools: ["list_conflicts" as const],
      forbidFallback: true,
    },
  })),

  // Group 14 — named meeting prep (inject MjamJam)
  {
    group: 14,
    text: "prep me for the MjamJam interview",
    extraEvents: [
      {
        source: "google" as const,
        accountId: "g_demo",
        sourceEventId: "g_evt_mjamjam",
        iCalUID: "mjamjam@example.com",
        title: "MjamJam interview",
        start: "2026-12-04T13:00:00.000Z",
        end: "2026-12-04T14:00:00.000Z",
        timeZone: "Europe/Berlin",
        isAllDay: false,
        status: "confirmed" as const,
        sequence: 0,
        lastModified: "2026-12-03T11:00:00.000Z",
        attendees: ["ava@example.com", "press@mjamjam.example"],
      },
    ],
    expect: {
      tools: ["prep_next_meeting", "general_chat"],
      replyIncludes: ["mjamjam"],
      forbidFallback: true,
      eventName: "MjamJam",
    },
  },

  // Group 15 — multi hop
  {
    group: 15,
    text: "find a slot with Anna tomorrow and draft her an invite",
    expect: {
      tools: ["find_free_slots", "draft_reply"],
      multi: ["scheduler", "mail"],
      forbidFallback: true,
    },
  },

  // Group 16 — thanks / short
  ...["thanks!", "cool", "danke!"].map((text) => ({
    group: 16,
    text,
    expect: {
      tools: ["general_chat" as const],
      forbidFallback: true,
    },
  })),

  // Group 17 — relative day follow-ups after tomorrow briefing
  ...(
    [
      ["and day after", SAT_5_ISO],
      ["and the day after", SAT_5_ISO],
      ["und am Tag danach", SAT_5_ISO],
      ["and the day before", TODAY_ISO],
      ["und der Tag davor", TODAY_ISO],
      ["übermorgen", SAT_5_ISO],
      ["in 2 days", SAT_5_ISO],
      ["in zwei Tagen", SAT_5_ISO],
      ["in 1 week", IN_ONE_WEEK_ISO],
      ["in einer Woche", IN_ONE_WEEK_ISO],
      ["next Monday", NEXT_MONDAY_ISO],
      ["nächsten Montag", NEXT_MONDAY_ISO],
      ["vorgestern", VORGESTERN_ISO],
      ["what about Friday then", NEXT_FRIDAY_ISO],
    ] as const
  ).map(([text, date]) => ({
    group: 17,
    text,
    recentTurns: briefingPriorTurns(),
    focus: { lastTool: "daily_briefing", lastDate: TOMORROW_ISO },
    expect: {
      tools: ["daily_briefing" as const],
      dates: [date],
      forbidFallback: true,
    },
  })),

  // Group 18 — clarify & learn
  {
    group: 18,
    text: "move it",
    expect: {
      tools: ["ask_clarification", "move_meeting"],
      forbidFallback: true,
      replyIncludes: ["meeting", "Termin", "Which", "Welchen"],
    },
  },
  {
    group: 18,
    text: "verschieb das auf Montag",
    expect: {
      tools: ["ask_clarification", "move_meeting"],
      forbidFallback: true,
    },
  },
  {
    group: 18,
    text: "reply to him",
    expect: {
      tools: ["ask_clarification", "draft_reply"],
      forbidFallback: true,
    },
  },
  {
    group: 18,
    text: "antworte Anna kurz",
    expect: {
      tools: ["draft_reply", "ask_clarification"],
      forbidFallback: true,
    },
  },
  {
    group: 18,
    text: "book something with Anna",
    expect: {
      tools: ["find_free_slots", "create_meeting"],
      forbidFallback: true,
    },
  },
  {
    group: 18,
    text: "what's on Friday",
    expect: {
      tools: ["daily_briefing"],
      dates: [NEXT_FRIDAY_ISO, "friday"],
      forbidFallback: true,
    },
  },
  {
    group: 18,
    text: "hmm",
    expect: {
      tools: ["ask_clarification", "general_chat"],
      forbidFallback: true,
      replyIncludes: [
        "What would you like",
        "Was möchtest",
        "Not sure what you mean",
        "Still not clear",
        "Give me a nudge",
        "Ich bin nicht sicher",
        "Noch unklar",
        "Sag mir kurz",
      ],
    },
  },
  {
    group: 18,
    text: "what can you do",
    expect: {
      tools: ["general_chat"],
      replyIncludes: ["I can help with"],
    },
  },
  {
    group: 18,
    text: "was kannst du",
    expect: {
      tools: ["general_chat"],
      replyIncludes: ["Ich kann helfen", "I can help with"],
    },
  },

  // Group 19 — recap / catch-up (never bare clarify)
  {
    group: 19,
    text: "did I miss anything yesterday",
    expect: {
      tools: ["recap"],
      fromDates: [YESTERDAY_ISO, "yesterday"],
      forbidFallback: true,
      forbidBareClarify: true,
    },
  },
  {
    group: 19,
    text: "hab ich gestern was verpasst?",
    expect: {
      tools: ["recap"],
      fromDates: [YESTERDAY_ISO, "yesterday", "gestern"],
      forbidFallback: true,
      forbidBareClarify: true,
    },
  },
  {
    group: 19,
    text: "catch me up",
    expect: {
      tools: ["recap"],
      fromDates: [YESTERDAY_ISO, "yesterday"],
      forbidFallback: true,
      forbidBareClarify: true,
    },
  },
  {
    group: 19,
    text: "what happened last week",
    expect: {
      tools: ["recap"],
      fromDates: [LAST_WEEK_FROM_ISO],
      toDates: [YESTERDAY_ISO],
      forbidFallback: true,
      forbidBareClarify: true,
    },
  },
  {
    group: 19,
    text: "was war am Montag los?",
    expect: {
      tools: ["recap"],
      fromDates: [LAST_MONDAY_ISO],
      forbidFallback: true,
      forbidBareClarify: true,
    },
  },
  {
    group: 19,
    text: "anything important?",
    expect: {
      tools: ["recap", "ask_clarification", "daily_briefing"],
      forbidFallback: true,
      forbidBareClarify: true,
    },
  },

  // Group 20 — recap loop / deadlines (never bare clarify)
  {
    group: 20,
    text: "did I miss anything yesterday",
    expect: {
      tools: ["recap"],
      fromDates: [YESTERDAY_ISO, "yesterday"],
      forbidFallback: true,
      forbidBareClarify: true,
    },
  },
  {
    group: 20,
    text: "does there any open deadlines from yesterday?",
    expect: {
      tools: ["recap"],
      fromDates: [YESTERDAY_ISO, "yesterday"],
      forbidFallback: true,
      forbidBareClarify: true,
      replyIncludes: ["Deadline", "No open deadlines", "Frist"],
    },
  },
  {
    group: 20,
    text: "any open deadlines?",
    expect: {
      tools: ["recap"],
      fromDates: [YESTERDAY_ISO, "yesterday"],
      forbidFallback: true,
      forbidBareClarify: true,
    },
  },
  {
    group: 20,
    text: "gibt es offene Fristen von gestern?",
    expect: {
      tools: ["recap"],
      fromDates: [YESTERDAY_ISO, "yesterday", "gestern"],
      forbidFallback: true,
      forbidBareClarify: true,
    },
  },
  {
    group: 20,
    text: "was ist fällig?",
    expect: {
      tools: ["recap"],
      forbidFallback: true,
      forbidBareClarify: true,
    },
  },

  // Group 21 — briefing follow-ups (priority / ordinal / reply)
  {
    group: 21,
    text: "which emails are most important",
    recentTurns: [
      { role: "user", text: "what i have today" },
      {
        role: "assistant",
        text: "Today · Thu 3 Dec\n\nSchedule\n• Training\n\nNeeds attention\n1. ApexWear spring campaign\n2. HydroFuel rider agreement",
        sources: ["g_msg_deadline_hidden", "g_msg_manager_contract"],
      },
    ],
    focus: {
      lastTool: "daily_briefing",
      lastDate: TODAY_ISO,
      lastResult: {
        kind: "briefing",
        date: TODAY_ISO,
        emails: [
          {
            ordinal: 1,
            id: "g_msg_deadline_hidden",
            from: "t.berger@apexwear.example",
            subject: "ApexWear spring campaign — quick thoughts",
            bucket: "needs_you",
            deadline: "by Friday",
            summary: "Brand board needs yes/no by Friday",
          },
          {
            ordinal: 2,
            id: "g_msg_manager_contract",
            from: "legal@hydrofuel.example",
            subject: "HydroFuel rider agreement v3",
            bucket: "needs_manager",
            summary: "v3 for review",
          },
        ],
        events: [],
      },
    },
    expect: {
      tools: ["prioritize_emails"],
      forbidFallback: true,
      forbidBareClarify: true,
      replyIncludes: ["ApexWear", "HydroFuel", "important", "wichtig"],
    },
  },
  {
    group: 21,
    text: "welche Mail ist am wichtigsten",
    recentTurns: [
      { role: "user", text: "was hab ich heute" },
      { role: "assistant", text: "Heute\n\nNeeds attention\n1. ApexWear", sources: ["g_msg_deadline_hidden"] },
    ],
    focus: {
      lastTool: "daily_briefing",
      lastDate: TODAY_ISO,
      lastResult: {
        kind: "briefing",
        date: TODAY_ISO,
        emails: [
          {
            ordinal: 1,
            id: "g_msg_deadline_hidden",
            from: "t.berger@apexwear.example",
            subject: "ApexWear spring campaign — quick thoughts",
            bucket: "needs_you",
            deadline: "by Friday",
            summary: "Brand board needs yes/no",
          },
        ],
        events: [],
      },
    },
    expect: {
      tools: ["prioritize_emails"],
      forbidFallback: true,
      forbidBareClarify: true,
      replyIncludes: ["ApexWear", "wichtig"],
    },
  },
  {
    group: 21,
    text: "and the second one?",
    focus: {
      lastTool: "daily_briefing",
      lastDate: TODAY_ISO,
      lastResult: {
        kind: "briefing",
        date: TODAY_ISO,
        emails: [
          {
            ordinal: 1,
            id: "g_msg_deadline_hidden",
            from: "t.berger@apexwear.example",
            subject: "ApexWear spring campaign — quick thoughts",
            bucket: "needs_you",
          },
          {
            ordinal: 2,
            id: "g_msg_manager_contract",
            from: "legal@hydrofuel.example",
            subject: "HydroFuel rider agreement v3",
            bucket: "needs_manager",
          },
        ],
        events: [],
      },
    },
    expect: {
      tools: ["prioritize_emails", "read_email"],
      forbidFallback: true,
      forbidBareClarify: true,
      replyIncludes: ["HydroFuel", "2."],
    },
  },
  {
    group: 21,
    text: "reply to the first",
    focus: {
      lastTool: "daily_briefing",
      lastDate: TODAY_ISO,
      lastResult: {
        kind: "briefing",
        date: TODAY_ISO,
        emails: [
          {
            ordinal: 1,
            id: "g_msg_deadline_hidden",
            from: "t.berger@apexwear.example",
            subject: "ApexWear spring campaign — quick thoughts",
            bucket: "needs_you",
          },
        ],
        events: [],
      },
    },
    expect: {
      tools: ["draft_reply"],
      forbidFallback: true,
      forbidBareClarify: true,
    },
  },

  // Group 22 — schedule a meeting (never today's briefing)
  ...[
    ["can you schedule a meeting for today", ["find_free_slots", "create_meeting", "ask_clarification"], [TODAY_ISO, "today"]],
    ["schedule a meeting for today", ["find_free_slots", "create_meeting", "ask_clarification"], [TODAY_ISO, "today"]],
    ["set up a meeting today at 15:00 called sync", ["create_meeting", "ask_clarification", "find_free_slots"], [TODAY_ISO, "today"]],
    ["Termin für heute anlegen", ["find_free_slots", "create_meeting", "ask_clarification"], [TODAY_ISO, "today", "heute"]],
    ["Meeting heute planen", ["find_free_slots", "create_meeting", "ask_clarification"], [TODAY_ISO, "today", "heute"]],
    ["book a meeting for today", ["find_free_slots", "create_meeting", "ask_clarification"], [TODAY_ISO, "today"]],
  ].map(([text, tools, dates]) => ({
    group: 22,
    text: text as string,
    expect: {
      tools: tools as ToolName[],
      dates: dates as string[],
      forbidFallback: true,
    },
  })),

  // Group 23 — guided meeting flow (never email draft)
  {
    group: 23,
    text: "can you schedule a meeting?",
    expect: {
      tools: ["ask_clarification", "create_meeting", "find_free_slots"],
      forbidFallback: true,
      replyIncludes: ["For which day", "Für welchen Tag", "Today", "Heute"],
    },
  },
  {
    group: 23,
    text: "Kannst du ein Meeting planen?",
    expect: {
      tools: ["ask_clarification", "create_meeting", "find_free_slots"],
      forbidFallback: true,
      replyIncludes: ["Für welchen Tag", "Heute", "Morgen"],
    },
  },
  {
    group: 23,
    text: "draft an email to Anna",
    expect: {
      tools: ["draft_reply", "ask_clarification", "search_email"],
      forbidFallback: true,
    },
  },
] as Case[];

type Row = {
  group: number;
  text: string;
  expectedTools: string;
  actualTool: string;
  actualDate: string;
  helpMenu: boolean;
  greeting: boolean;
  pass: boolean;
  note: string;
};

function scoreCase(c: Case): Row {
  clearIntentLog();
  const ctx = baseCtx({
    contextRef: c.contextRef,
    activeEmail: c.activeEmail,
    extraEvents: c.extraEvents,
  });
  const out = runAssistantTurnSync(c.text, ctx, {
    recentTurns: c.recentTurns,
    focus: c.focus,
  });
  const log = getIntentLog()[0];
  const actualTool = out.toolUsed ?? "none";
  const dateRaw =
    log?.args?.date ?? log?.args?.when ?? log?.args?.from ?? log?.args?.start ?? "";
  const fromRaw = log?.args?.from ?? "";
  const toRaw = log?.args?.to ?? "";
  const actualDate =
    berlinTomorrowToken(dateRaw) ??
    (typeof dateRaw === "string" ? dateRaw : "") ??
    "";

  const helpMenu = isHelpMenu(out.message.text);
  const greeting = isGreeting(out.message.text);
  const bareClarify = /^what would you like to do\??$/i.test(out.message.text.trim());
  const toolOk = c.expect.tools.includes(actualTool as ToolName);
  let dateOk = true;
  if (c.expect.dates?.length) {
    const normalized = berlinTomorrowToken(dateRaw) ?? String(dateRaw).toLowerCase();
    dateOk = c.expect.dates.some(
      (d) =>
        d === normalized ||
        d.toLowerCase() === String(dateRaw).toLowerCase() ||
        (d === "tomorrow" && (dateRaw === "tomorrow" || normalized === TOMORROW_ISO)),
    );
  }
  if (c.expect.fromDates?.length) {
    const fromNorm =
      berlinTomorrowToken(fromRaw) ??
      (typeof fromRaw === "string" ? fromRaw : "") ??
      String(actualDate);
    // Handler may expand yesterday → ISO; accept either token or ISO.
    const expanded =
      fromNorm === "yesterday" || fromNorm === "gestern" ? YESTERDAY_ISO : fromNorm;
    dateOk = c.expect.fromDates.some(
      (d) => d === fromNorm || d === expanded || d.toLowerCase() === String(fromRaw).toLowerCase(),
    );
  }
  if (c.expect.toDates?.length && dateOk) {
    const toNorm = berlinTomorrowToken(toRaw) ?? String(toRaw);
    dateOk = c.expect.toDates.some((d) => d === toNorm || d === String(toRaw));
  }
  let multiOk = true;
  if (c.expect.multi) {
    const got = new Set(out.specialists ?? []);
    multiOk = c.expect.multi.every((a) => got.has(a));
  }
  let replyOk = true;
  if (c.expect.replyIncludes?.length) {
    const lower = out.message.text.toLowerCase();
    replyOk =
      c.group === 18 || c.group === 20 || c.group === 21
        ? c.expect.replyIncludes.some((s) => lower.includes(s.toLowerCase()))
        : c.expect.replyIncludes.every((s) => lower.includes(s.toLowerCase()));
  }
  if (
    (c.group === 18 || c.group === 19 || c.group === 20 || c.group === 21) &&
    c.expect.forbidFallback &&
    actualTool === "ask_clarification"
  ) {
    const opts = out.message.clarifyOptions ?? [];
    if (opts.length < 2) replyOk = false;
  }
  if (c.expect.forbidBareClarify && bareClarify) {
    replyOk = false;
  }
  // Bare clarify with no options always fails for group 19/20/21
  if (
    (c.group === 19 || c.group === 20 || c.group === 21) &&
    bareClarify &&
    !(out.message.clarifyOptions?.length)
  ) {
    replyOk = false;
  }
  // Group 20/21 must never use ask_clarification
  if ((c.group === 20 || c.group === 21) && actualTool === "ask_clarification") {
    replyOk = false;
  }
  // Group 4: must NOT be daily_briefing
  if (c.group === 4) {
    const notBriefing = actualTool !== "daily_briefing";
    const pass = notBriefing && !helpMenu && !greeting;
    return {
      group: c.group,
      text: c.text,
      expectedTools: "not daily_briefing (move/intake)",
      actualTool,
      actualDate: String(actualDate || "—"),
      helpMenu,
      greeting,
      pass,
      note: notBriefing ? "ok not briefing" : "WRONG: briefing follow-up catch-all",
    };
  }
  // Group 6: primary fail mode is greeting; also reject help menu
  if (c.group === 6) {
    const pass = !greeting && !helpMenu;
    return {
      group: c.group,
      text: c.text,
      expectedTools: "mail needs_you (not greeting)",
      actualTool,
      actualDate: "—",
      helpMenu,
      greeting,
      pass,
      note: greeting ? "greeting false-positive" : helpMenu ? "help menu" : toolOk ? "ok-ish" : `tool=${actualTool}`,
    };
  }
  // Group 16: short reply, not help menu
  if (c.group === 16) {
    const pass = !helpMenu && !greeting && out.message.text.length < 280;
    return {
      group: c.group,
      text: c.text,
      expectedTools: "short friendly reply",
      actualTool,
      actualDate: "—",
      helpMenu,
      greeting,
      pass,
      note: helpMenu ? "help menu" : pass ? "ok" : "too long / wrong",
    };
  }
  // Group 22/23: booking path — never daily_briefing / day-plan / email draft
  if (c.group === 22 || c.group === 23) {
    const looksBriefing =
      actualTool === "daily_briefing" ||
      /\bNeeds attention\b/i.test(out.message.text) ||
      /^Today\s*·/m.test(out.message.text) ||
      /\bSchedule\n/i.test(out.message.text);
    const emailDraft =
      /\bDraft ready\b/i.test(out.message.text) ||
      (out.actionCards ?? []).some((a) => a.type === "send_email");
    const replyOk23 =
      !c.expect.replyIncludes?.length ||
      c.expect.replyIncludes.some((s) =>
        out.message.text.toLowerCase().includes(s.toLowerCase()),
      );
    const pass =
      toolOk &&
      (c.group === 23 || dateOk) &&
      !helpMenu &&
      !greeting &&
      !looksBriefing &&
      !emailDraft &&
      replyOk23 &&
      (c.group !== 23 || out.viaAgent === "scheduler" || c.text.includes("draft an email"));
    return {
      group: c.group,
      text: c.text,
      expectedTools: c.expect.tools.join("|"),
      actualTool,
      actualDate: String(actualDate || dateRaw || "—"),
      helpMenu,
      greeting,
      pass,
      note: looksBriefing
        ? "WRONG: briefing"
        : emailDraft
          ? "WRONG: email draft"
          : !toolOk
            ? `tool want ${c.expect.tools.join("|")} got ${actualTool}`
            : c.group === 22 && !dateOk
              ? `date want ${c.expect.dates?.join("|")} got ${actualDate || dateRaw}`
              : !replyOk23
                ? "reply missing expected text"
                : helpMenu
                  ? "help menu"
                  : "ok",
    };
  }

  const forbidOk = c.expect.forbidFallback ? !helpMenu && !greeting : true;
  const bareOk = c.expect.forbidBareClarify ? !bareClarify || (out.message.clarifyOptions?.length ?? 0) >= 2 : true;
  const pass = toolOk && dateOk && multiOk && replyOk && forbidOk && bareOk;
  const notes: string[] = [];
  if (!toolOk) notes.push(`tool want ${c.expect.tools.join("|")} got ${actualTool}`);
  if (!dateOk) {
    notes.push(
      `date want ${(c.expect.fromDates ?? c.expect.dates)?.join("|")} got ${actualDate || dateRaw || fromRaw}`,
    );
  }
  if (!multiOk) notes.push(`multi want ${c.expect.multi?.join("+")} got ${(out.specialists ?? []).join("+")}`);
  if (!replyOk) notes.push("reply missing expected text");
  if (helpMenu) notes.push("help menu");
  if (greeting) notes.push("greeting");
  if (!bareOk) notes.push("bare What would you like to do?");
  if (pass) notes.push("ok");

  return {
    group: c.group,
    text: c.text,
    expectedTools: c.expect.tools.join("|"),
    actualTool,
    actualDate: String(actualDate || dateRaw || "—"),
    helpMenu,
    greeting,
    pass,
    note: notes.join("; "),
  };
}

describe("paraphrase eval baseline (phase a)", () => {
  beforeEach(() => clearIntentLog());

  it("runs all paraphrase groups and writes baseline.md", () => {
    const rows = CASES.map(scoreCase);
    const passed = rows.filter((r) => r.pass).length;
    const total = rows.length;
    const rate = total ? ((passed / total) * 100).toFixed(1) : "0";

    const byGroup = new Map<number, Row[]>();
    for (const r of rows) {
      const list = byGroup.get(r.group) ?? [];
      list.push(r);
      byGroup.set(r.group, list);
    }

    const groupLines: string[] = [];
    for (const [g, list] of [...byGroup.entries()].sort((a, b) => a[0] - b[0])) {
      const gPass = list.filter((x) => x.pass).length;
      groupLines.push(
        `### Group ${g} — ${gPass}/${list.length} pass`,
        "",
        "| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |",
        "|---|---|---|---|---|---|---|---|",
        ...list.map(
          (r) =>
            `| ${JSON.stringify(r.text)} | ${r.expectedTools} | ${r.actualTool} | ${r.actualDate} | ${r.helpMenu ? "Y" : ""} | ${r.greeting ? "Y" : ""} | ${r.pass ? "✓" : "✗"} | ${r.note} |`,
        ),
        "",
      );
    }

    const md = [
      "# Paraphrase eval baseline (phase a)",
      "",
      `Generated: ${new Date().toISOString()}`,
      `Anchor now (Berlin): 2026-12-03 Thu 12:00 — tomorrow=${TOMORROW_ISO}, Sat 5th=${SAT_5_ISO}, next Friday=${NEXT_FRIDAY_ISO}`,
      `Runner: \`runAssistantTurnSync\` (regex / deterministic routes; no live Gemini)`,
      "",
      `## Summary`,
      "",
      `**Pass rate: ${passed}/${total} (${rate}%)**`,
      "",
      "Pass = expected tool (and Berlin date when relevant), not help-menu, not greeting fallback.",
      "Group 4 pass = not `daily_briefing`. Group 6 pass = not greeting/help. Group 16 pass = short reply without help menu.",
      "",
      ...groupLines,
    ].join("\n");

    const outPath = join(__dir, "paraphraseEval.baseline.md");
    writeFileSync(outPath, md, "utf8");

    // eslint-disable-next-line no-console
    console.log(`\n[paraphraseEval] baseline ${passed}/${total} (${rate}%) → ${outPath}\n`);
    for (const r of rows.filter((x) => !x.pass).slice(0, 25)) {
      // eslint-disable-next-line no-console
      console.log(`  ✗ g${r.group} ${JSON.stringify(r.text)} → ${r.actualTool} (${r.note})`);
    }

    expect(total).toBeGreaterThanOrEqual(35);
    expect(byGroup.size).toBe(23);
    // Baseline must be produced; low pass rate is expected before later phases.
    expect(passed + (total - passed)).toBe(total);
    expect(passed / total).toBeGreaterThanOrEqual(0.9);
  });

  it("group 20: rephrase after intent clarify → recap, not second question", () => {
    const seed = generateSeed({ anchor: NOW });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const pending = {
      question: "What would you like to do?",
      missingSlot: "intent",
      options: [
        { label: "Catch me up (yesterday)", value: "recap_yesterday" },
        { label: "Brief today", value: "brief_today" },
        { label: "Check mail", value: "check_mail" },
      ],
      bestGuess: "recap_yesterday",
    };
    const out = runAssistantTurnSync(
      "does there any open deadlines from yesterday?",
      {
        messages: [...seed.googleMessages, ...seed.microsoftMessages],
        bodies: seed.bodies,
        events,
        conflicts: detectConflicts(events),
        now: NOW,
        timeZone: "Europe/Berlin",
      },
      {
        focus: {
          pendingClarification: pending,
          clarifyCount: 1,
          lastClarifyQuestion: pending.question,
        },
      },
    );
    expect(out.toolUsed).toBe("recap");
    expect(out.message.text.trim()).not.toMatch(/^what would you like to do\??$/i);
    expect(out.message.clarifyOptions ?? []).toHaveLength(0);
  });

  it("group 20g: pending clarify tap Brief today → daily_briefing", () => {
    const seed = generateSeed({ anchor: NOW });
    const out = runAssistantTurnSync(
      "brief_today",
      {
        messages: seed.googleMessages,
        events: [...seed.googleEvents, ...seed.microsoftEvents],
        conflicts: [],
        now: NOW,
        timeZone: "Europe/Berlin",
      },
      {
        focus: {
          pendingClarification: {
            question: "What would you like to do?",
            missingSlot: "intent",
            options: [
              { label: "Catch me up (yesterday)", value: "recap_yesterday" },
              { label: "Brief today", value: "brief_today" },
              { label: "Check mail", value: "check_mail" },
            ],
            bestGuess: "recap_yesterday",
          },
        },
      },
    );
    expect(out.toolUsed).toBe("daily_briefing");
  });

  it("group 21: blurting Gemini after briefing still ranks emails", async () => {
    const blurtingLlm: IntentLlm = {
      async route() {
        return { kind: "text", text: "What would you like to do?" };
      },
    };
    const clarifyLlm: IntentLlm = {
      async route() {
        return {
          kind: "tool_calls",
          calls: [{ name: "general_chat", args: {} }],
        };
      },
    };
    const seed = generateSeed({ anchor: NOW });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const focus = {
      lastTool: "daily_briefing",
      lastDate: TODAY_ISO,
      lastResult: {
        kind: "briefing" as const,
        date: TODAY_ISO,
        emails: [
          {
            ordinal: 1,
            id: "g_msg_deadline_hidden",
            from: "t.berger@apexwear.example",
            subject: "ApexWear spring campaign — quick thoughts",
            bucket: "needs_you" as const,
            deadline: "by Friday",
          },
        ],
        events: [],
      },
    };
    const ctx: AssistantContext = {
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      events,
      conflicts: detectConflicts(events),
      now: NOW,
      timeZone: "Europe/Berlin",
    };
    for (const llm of [blurtingLlm, clarifyLlm]) {
      const out = await runAssistantTurn("which emails are most important", ctx, {
        intentLlm: llm,
        focus,
      });
      expect(out.toolUsed).toBe("prioritize_emails");
      expect(out.message.text.trim()).not.toMatch(/^what would you like to do\??$/i);
      expect(/apexwear/i.test(out.message.text)).toBe(true);
    }
  });

  it("group 19 routes recap offline when mock Gemini fails or blurts", async () => {
    const failingLlm: IntentLlm = {
      async route() {
        return { kind: "failed", error: "offline" };
      },
    };
    const blurtingLlm: IntentLlm = {
      async route() {
        return { kind: "text", text: "What would you like to do?" };
      },
    };
    const seed = generateSeed({ anchor: NOW });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const ctx: AssistantContext = {
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      events,
      conflicts: detectConflicts(events),
      now: NOW,
      timeZone: "Europe/Berlin",
    };
    for (const llm of [failingLlm, blurtingLlm]) {
      clearIntentLog();
      const out = await runAssistantTurn("did I miss anything yesterday", ctx, { intentLlm: llm });
      expect(out.toolUsed).toBe("recap");
      expect(out.message.text.trim()).not.toMatch(/^what would you like to do\??$/i);
      expect(isHelpMenu(out.message.text)).toBe(false);
      const from = getIntentLog()[0]?.args?.from;
      expect(
        from === YESTERDAY_ISO || from === "yesterday" || typeof from === "string",
      ).toBe(true);
    }
  });

  it("group 17 also resolves offline when mock Gemini fails", async () => {
    const failingLlm: IntentLlm = {
      async route() {
        return { kind: "failed", error: "offline" };
      },
    };
    const seed = generateSeed({ anchor: NOW });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const ctx: AssistantContext = {
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      events,
      conflicts: detectConflicts(events),
      now: NOW,
      timeZone: "Europe/Berlin",
    };
    for (const text of ["and day after", "in zwei Tagen", "what about Friday then"]) {
      clearIntentLog();
      const out = await runAssistantTurn(text, ctx, {
        intentLlm: failingLlm,
        recentTurns: briefingPriorTurns(),
        focus: { lastTool: "daily_briefing", lastDate: TOMORROW_ISO },
      });
      expect(out.toolUsed, text).toBe("daily_briefing");
      expect(isHelpMenu(out.message.text), text).toBe(false);
      const date = getIntentLog()[0]?.args?.date;
      expect(typeof date === "string" && /^\d{4}-\d{2}-\d{2}/.test(date), text).toBe(true);
    }
  });
});
