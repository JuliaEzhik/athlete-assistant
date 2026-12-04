import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { runAssistantTurn, runAssistantTurnSync } from "./assistant.ts";
import type { IntentLlm } from "./tools/intentRouter.ts";

const ANCHOR = new Date("2026-12-02T12:00:00.000Z");

describe("assistant turn (LLM router + regex fallback)", () => {
  it("answers urgent/today with briefing sources", async () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const out = await runAssistantTurn("What's urgent today?", {
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      events,
      conflicts: detectConflicts(events),
      now: ANCHOR,
    });
    expect(out.message.role).toBe("assistant");
    expect(out.message.text.toLowerCase()).toMatch(/schedule|top emails|protect/);
    expect(out.message.sources?.length).toBeGreaterThan(0);
    expect(out.toolUsed).toBe("daily_briefing");
  });

  it("proposes send_email action card for context reply", async () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const out = await runAssistantTurn(
      "draft a reply",
      {
        messages: [...seed.googleMessages, ...seed.microsoftMessages],
        bodies: seed.bodies,
        events,
        conflicts: detectConflicts(events),
        contextRef: "g_msg_deadline_hidden",
        now: ANCHOR,
      },
      {
        intentLlm: {
          async route() {
            return {
              kind: "tool_call",
              name: "search_email",
              args: { query: "g_msg_deadline_hidden" },
            };
          },
        },
      },
    );
    expect(out.actionCards[0]?.type).toBe("send_email");
    expect(out.actionCards[0]?.status).toBe("proposed");
    expect(out.message.sources).toContain("g_msg_deadline_hidden");
  });

  it("starts guided meeting flow for schedule requests", async () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const out = await runAssistantTurn("Set a meeting with my manager Tuesday afternoon, 45 min", {
      messages: seed.googleMessages,
      events,
      conflicts: [],
      now: ANCHOR,
    });
    expect(out.actionCards.every((c) => c.type !== "send_email")).toBe(true);
    expect(out.viaAgent).toBe("scheduler");
    expect(out.meetingDraft?.date).toBeTruthy();
    expect(out.message.text).not.toMatch(/Draft ready/i);
    expect(["find_free_slots", "ask_clarification", "create_meeting"]).toContain(out.toolUsed);
  });

  it("proposes create_task is not a core tool — sync greeting still works", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const out = runAssistantTurnSync("hi", {
      messages: seed.googleMessages,
      events: seed.googleEvents,
      conflicts: [],
      now: ANCHOR,
    });
    expect(out.toolUsed).toBe("general_chat");
    expect(out.message.text.toLowerCase()).toMatch(/iselle|chief of staff/);
  });

  it("lists calendar conflicts when asked", async () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const conflicts = detectConflicts(events);
    expect(conflicts.length).toBeGreaterThan(0);
    const out = await runAssistantTurn("What calendar conflicts do I have?", {
      messages: seed.googleMessages,
      events,
      conflicts,
      now: ANCHOR,
    });
    expect(out.toolUsed).toBe("list_conflicts");
    expect(out.message.text.toLowerCase()).toMatch(/conflict/);
    expect(out.message.text.toLowerCase()).not.toMatch(/needing you/);
  });

  it("recognizes short 'free spot tomorrow?' as find_free_slots", async () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const out = await runAssistantTurn("free spot tomorrow?", {
      messages: seed.googleMessages,
      events,
      conflicts: detectConflicts(events),
      now: ANCHOR,
    });
    expect(out.meetingIntake).toBeTruthy();
    expect(out.toolUsed).toBe("find_free_slots");
  });

  it("still proposes reminder when user says remind me tomorrow", async () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const out = await runAssistantTurn("Remind me to send the photos tomorrow", {
      messages: seed.googleMessages,
      events: seed.googleEvents,
      conflicts: [],
      now: ANCHOR,
    });
    expect(out.actionCards[0]?.type).toBe("create_reminder");
    expect(out.toolUsed).toBe("set_reminder");
  });

  it("uses LLM domain-tool decision when provided", async () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const llm: IntentLlm = {
      async route() {
        return {
          kind: "tool_calls",
          calls: [{ name: "daily_briefing", args: { date: "2026-12-02" } }],
        };
      },
    };
    const out = await runAssistantTurn(
      "gib mir den stand",
      {
        messages: seed.googleMessages,
        events: seed.googleEvents,
        conflicts: [],
        now: ANCHOR,
      },
      { intentLlm: llm },
    );
    expect(out.routeSource).toBe("llm");
    expect(out.toolUsed).toBe("daily_briefing");
  });
});
