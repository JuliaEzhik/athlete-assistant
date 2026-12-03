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
import { runAssistantTurnSync } from "../assistant.ts";
import type { AssistantContext } from "../assistantTypes.ts";
import { clearIntentLog, getIntentLog } from "./intentLog.ts";
import type { ToolName } from "./registry.ts";

const __dir = dirname(fileURLToPath(import.meta.url));

/** Thu 3 Dec 2026 noon Berlin (UTC+1) → tomorrow = Fri 4, Saturday = Sat 5 Dec. */
const NOW = new Date("2026-12-03T11:00:00.000Z");
const TOMORROW_ISO = "2026-12-04";
const SAT_5_ISO = "2026-12-05";
/** Next Friday from Thu 3 Dec = Fri 4 Dec. */
const NEXT_FRIDAY_ISO = "2026-12-04";

type Expectation = {
  tools: ToolName[];
  /** Accept any of these ISO dates / today|tomorrow tokens (Berlin). */
  dates?: string[];
  /** Multi-specialist hop */
  multi?: Array<"scheduler" | "mail" | "briefing">;
  /** Reply must mention this (case-insensitive) */
  replyIncludes?: string[];
  /** Must not be help menu / greeting */
  forbidFallback?: boolean;
  /** Meeting-prep style: reply should name this event */
  eventName?: string;
};

type Case = {
  group: number;
  text: string;
  expect: Expectation;
  recentTurns?: Array<{ role: string; text: string; sources?: string[] }>;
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
  return /\nI can help with\n|^I can help with$/m.test(text) || /Try asking/i.test(text);
}

function isGreeting(text: string): boolean {
  return /chief of staff/i.test(text) && /I(?:'m| am) Iselle/i.test(text);
}

function berlinTomorrowToken(dateArg: unknown): string | null {
  if (typeof dateArg !== "string") return null;
  const t = dateArg.toLowerCase();
  if (t === "tomorrow" || t === "morgen") return TOMORROW_ISO;
  if (t === "today" || t === "heute") return "2026-12-03";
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

const CASES: Case[] = [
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
      tools: ["general_chat"],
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
];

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
  const out = runAssistantTurnSync(c.text, ctx, { recentTurns: c.recentTurns });
  const log = getIntentLog()[0];
  const actualTool = out.toolUsed ?? "none";
  const dateRaw = log?.args?.date ?? log?.args?.when ?? "";
  const actualDate =
    berlinTomorrowToken(dateRaw) ??
    (typeof dateRaw === "string" ? dateRaw : "") ??
    "";

  const helpMenu = isHelpMenu(out.message.text);
  const greeting = isGreeting(out.message.text);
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
  let multiOk = true;
  if (c.expect.multi) {
    const got = new Set(out.specialists ?? []);
    multiOk = c.expect.multi.every((a) => got.has(a));
  }
  let replyOk = true;
  if (c.expect.replyIncludes?.length) {
    const lower = out.message.text.toLowerCase();
    replyOk = c.expect.replyIncludes.every((s) => lower.includes(s.toLowerCase()));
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

  const forbidOk = c.expect.forbidFallback ? !helpMenu && !greeting : true;
  const pass = toolOk && dateOk && multiOk && replyOk && forbidOk;
  const notes: string[] = [];
  if (!toolOk) notes.push(`tool want ${c.expect.tools.join("|")} got ${actualTool}`);
  if (!dateOk) notes.push(`date want ${c.expect.dates?.join("|")} got ${actualDate || dateRaw}`);
  if (!multiOk) notes.push(`multi want ${c.expect.multi?.join("+")} got ${(out.specialists ?? []).join("+")}`);
  if (!replyOk) notes.push("reply missing expected text");
  if (helpMenu) notes.push("help menu");
  if (greeting) notes.push("greeting");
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
    expect(byGroup.size).toBe(16);
    // Baseline must be produced; low pass rate is expected before later phases.
    expect(passed + (total - passed)).toBe(total);
  });
});
