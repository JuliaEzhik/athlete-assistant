import { beforeEach, describe, expect, it } from "vitest";
import { detectConflicts } from "../../calendarSync.ts";
import { generateSeed } from "../../seed/generate.ts";
import { runAssistantTurn } from "../assistant.ts";
import { clearIntentLog, getIntentLog, markIntentCorrected } from "./intentLog.ts";
import { regexRouteIntent } from "./regexFallback.ts";
import type { IntentLlm } from "./intentRouter.ts";
import type { ToolName } from "./registry.ts";
import { TOOL_REGISTRY, validateToolArgs } from "./index.ts";
import { specialistForTool } from "../../agents/allowlists.ts";
import { isMeetingBookingIntent } from "../meetingFlow.ts";
import { matchStarterPrompt } from "../starterPrompts.ts";

const ANCHOR = new Date("2026-12-02T12:00:00.000Z");

/** Varied phrasings → expected tool (CI maps via regex + mock LLM). */
export const INTENT_CORPUS: Array<{ text: string; tool: ToolName }> = [
  { text: "free spot tomorrow?", tool: "find_free_slots" },
  { text: "frei termini morgen?", tool: "find_free_slots" },
  { text: "any open slot tmorrow afternoon", tool: "find_free_slots" },
  { text: "find me a free spot for tomorrow", tool: "find_free_slots" },
  { text: "availability next week arvo", tool: "find_free_slots" },
  { text: "wann hab ich zeit morgen", tool: "find_free_slots" },
  { text: "open spots tue?", tool: "find_free_slots" },
  { text: "slot?", tool: "general_chat" },
  { text: "schedule coffee with manager tuesday 45 min", tool: "find_free_slots" },
  { text: "set a meeting with markus tomorrow afternoon", tool: "find_free_slots" },
  { text: "wanna schedule a meeting", tool: "find_free_slots" },
  { text: "Termin mit Manager machen", tool: "find_free_slots" },
  { text: "Remind me to send the photos tomorrow", tool: "set_reminder" },
  { text: "erinner mich morgen an die fotos", tool: "set_reminder" },
  { text: "set a reminder: physio invoice", tool: "set_reminder" },
  { text: "reminder send photos", tool: "set_reminder" },
  { text: "What's urgent today?", tool: "daily_briefing" },
  { text: "briefing", tool: "daily_briefing" },
  { text: "was ist heute wichtig", tool: "daily_briefing" },
  { text: "priorities today", tool: "daily_briefing" },
  { text: "whats up", tool: "general_chat" },
  { text: "what's up with the Nike contract?", tool: "search_email" },
  { text: "can you tell me what is my plan for tomorrow", tool: "daily_briefing" },
  { text: "what's my plan for tomorrow", tool: "daily_briefing" },
  { text: "what's on tomorrow", tool: "daily_briefing" },
  { text: "was hab ich morgen", tool: "daily_briefing" },
  { text: "what am I doing tomorrow?", tool: "daily_briefing" },
  { text: "tell me about tomorrow", tool: "daily_briefing" },
  { text: "do I have anything tomorrow", tool: "daily_briefing" },
  { text: "what's happening tomorrow", tool: "daily_briefing" },
  { text: "any meetings tomorrow?", tool: "daily_briefing" },
  { text: "what i have tomorrow", tool: "daily_briefing" },
  { text: "what do I have tomorrow", tool: "daily_briefing" },
  { text: "what have I tomorrow", tool: "daily_briefing" },
  { text: "What calendar conflicts do I have?", tool: "list_conflicts" },
  { text: "any overlaps this week?", tool: "list_conflicts" },
  { text: "double booking?", tool: "list_conflicts" },
  { text: "search apexwear", tool: "search_email" },
  { text: "federation camp emails", tool: "search_email" },
  { text: "was sagte nike?", tool: "search_email" },
  { text: "Track reply on the sponsor email", tool: "track_reply" },
  { text: "watch this thread", tool: "track_reply" },
  { text: "follow up on apex", tool: "track_reply" },
  { text: "can you write draft of email", tool: "draft_reply" },
  { text: "draft a reply to nike about camp", tool: "draft_reply" },
  { text: "write an email reply", tool: "draft_reply" },
  { text: "Antwort schreiben an Apex", tool: "draft_reply" },
  { text: "what was the original email about", tool: "read_email" },
  { text: "show me the original email", tool: "read_email" },
  { text: "what's that email about", tool: "read_email" },
  { text: "what does the message say", tool: "read_email" },
  { text: "remind me what they wrote", tool: "read_email" },
  { text: "open the original message", tool: "read_email" },
  { text: "can you pull up that email", tool: "read_email" },
  { text: "was stand in der Mail", tool: "read_email" },
  { text: "hi", tool: "general_chat" },
  { text: "who are you", tool: "general_chat" },
  { text: "hallo iselle", tool: "general_chat" },
];

describe("tool registry", () => {
  it("exposes one schema per required action", () => {
    const names = TOOL_REGISTRY.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        "ask_clarification",
        "cancel_reminder",
        "check_attendee_availability",
        "create_meeting",
        "compose_email",
        "daily_briefing",
        "draft_reply",
        "edit_event",
        "find_contact",
        "find_free_slots",
        "general_chat",
        "list_conflicts",
        "list_reminders",
        "move_meeting",
        "prep_next_meeting",
        "prioritize_emails",
        "read_email",
        "recap",
        "search_email",
        "set_reminder",
        "track_reply",
      ].sort(),
    );
    for (const t of TOOL_REGISTRY) {
      expect(t.description.length).toBeGreaterThan(10);
      expect(t.parameters.type).toBe("object");
    }
  });
});

describe("intent corpus (phrasings)", () => {
  beforeEach(() => clearIntentLog());

  it("regex fallback maps each phrasing to the expected tool", () => {
    expect(INTENT_CORPUS.length).toBeGreaterThanOrEqual(30);
    for (const row of INTENT_CORPUS) {
      const route = regexRouteIntent(row.text);
      expect(route.tool, row.text).toBe(row.tool);
      const v = validateToolArgs(route.tool, route.args);
      // Incomplete create_meeting should not appear; others validate or clarify
      if (!v.ok && row.tool !== "create_meeting") {
        // track_reply / general_chat should validate
        expect(v.ok, `${row.text} → ${row.tool}: ${v.error}`).toBe(true);
      }
    }
  });

  it("mock LLM path dispatches the expected tool for each phrasing", async () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const ctx = {
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      events,
      conflicts: detectConflicts(events),
      now: ANCHOR,
      timeZone: "Europe/Berlin",
    };

    for (const row of INTENT_CORPUS) {
      const expected = regexRouteIntent(row.text);
      const llm: IntentLlm = {
        async route() {
          return { kind: "tool_calls", calls: [{ name: expected.tool, args: expected.args }] };
        },
      };
      const out = await runAssistantTurn(row.text, ctx, { intentLlm: llm });
      const bareBooking =
        isMeetingBookingIntent(row.text) &&
        !/\b(today|tomorrow|heute|morgen|monday|tuesday|wednesday|thursday|friday|\d{1,2}[:.]\d{2})\b/i.test(
          row.text,
        );
      if (bareBooking) {
        // Guided Scheduler flow (day question) — never mail
        expect(["ask_clarification", "find_free_slots", "create_meeting"], row.text).toContain(
          out.toolUsed,
        );
        expect(out.viaAgent, row.text).toBe("scheduler");
        expect(out.message.text).not.toMatch(/Draft ready/i);
        continue;
      }
      expect(out.toolUsed, row.text).toBe(row.tool);
      // Conflicts (and track_reply) may pre-route before Gemini by design.
      // Suggestion-chip prompts route deterministically, before Gemini.
      if (
        row.tool === "list_conflicts" ||
        row.tool === "track_reply" ||
        row.tool === "compose_email" ||
        matchStarterPrompt(row.text)
      ) {
        expect(["llm", "orchestrator", "regex", "clarify"], row.text).toContain(out.routeSource);
      } else {
        expect(out.routeSource, row.text).toBe("llm");
      }
      const agent = specialistForTool(row.tool, row.text);
      if (agent) expect(out.viaAgent, row.text).toBe(agent);
      else expect(out.viaAgent, row.text).toBe("iselle");
    }
  });

  it("falls back to regex when LLM fails", async () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const llm: IntentLlm = {
      async route() {
        return { kind: "failed", error: "network" };
      },
    };
    const out = await runAssistantTurn("free spot tomorrow?", {
      messages: seed.googleMessages,
      events: seed.googleEvents,
      conflicts: [],
      now: ANCHOR,
    }, { intentLlm: llm });
    expect(out.toolUsed).toBe("find_free_slots");
    expect(out.routeSource).toBe("regex");
    expect(out.meetingIntake).toBeTruthy();
  });

  it("asks one clarifying question when required args missing", async () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const llm: IntentLlm = {
      async route() {
        return {
          kind: "tool_calls",
          calls: [{ name: "create_meeting", args: { title: "Sync" } }],
        };
      },
    };
    const out = await runAssistantTurn("meeting", {
      messages: seed.googleMessages,
      events: seed.googleEvents,
      conflicts: [],
      now: ANCHOR,
    }, { intentLlm: llm });
    expect(out.routeSource).toBe("clarify");
    expect(out.actionCards).toHaveLength(0);
    expect(out.message.text.toLowerCase()).toMatch(/start|duration|call|long|when/);
  });

  it("logs intent and supports teacher correction few-shots", async () => {
    const seed = generateSeed({ anchor: ANCHOR });
    await runAssistantTurn(
      "free spot tomorrow?",
      { messages: seed.googleMessages, events: seed.googleEvents, conflicts: [], now: ANCHOR },
      { intentLlm: null },
    );
    const entry = getIntentLog()[0];
    expect(entry?.tool).toBe("find_free_slots");
    markIntentCorrected("free spot tomorrow?", "find_free_slots");
    expect(getIntentLog()[0]?.corrected).toBe(true);
  });

  it("write tools only propose approval cards", async () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const llm: IntentLlm = {
      async route() {
        return {
          kind: "tool_call",
          name: "set_reminder",
          args: { text: "Send photos", when: "tomorrow" },
        };
      },
    };
    const out = await runAssistantTurn("remind me", {
      messages: seed.googleMessages,
      events: seed.googleEvents,
      conflicts: [],
      now: ANCHOR,
    }, { intentLlm: llm });
    expect(out.actionCards[0]?.type).toBe("create_reminder");
    expect(out.actionCards[0]?.status).toBe("proposed");
  });
});
