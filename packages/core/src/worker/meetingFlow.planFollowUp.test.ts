import { describe, expect, it } from "vitest";
import { runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState } from "./conversationState.ts";
import { zonedLocalToUtc } from "./time.ts";
import type { NormalizedEvent } from "../schemas.ts";

const NOW = new Date("2026-12-04T12:50:00.000Z"); // 13:50 Berlin

function evt(
  id: string,
  title: string,
  startH: number,
  startM: number,
  endH: number,
  endM: number,
): NormalizedEvent {
  return {
    source: "google",
    accountId: "g",
    sourceEventId: id,
    iCalUID: `${id}@chief`,
    title,
    start: zonedLocalToUtc(2026, 12, 4, startH, startM).toISOString(),
    end: zonedLocalToUtc(2026, 12, 4, endH, endM).toISOString(),
    timeZone: "Europe/Berlin",
    isAllDay: false,
    attendees: [],
    status: "confirmed",
  };
}

function ctx() {
  return {
    messages: [] as never[],
    events: [evt("busy", "Busy", 12, 0, 12, 30)],
    conflicts: [],
    now: NOW,
    timeZone: "Europe/Berlin" as const,
    people: [{ names: ["Anna"], emails: ["anna@example.com"], facts: [] }],
  };
}

const PLAN_TEXT = [
  "here is your plan",
  "",
  "**Calendar**",
  "",
  "- 09:00 Training",
  "- 14:00 Physio",
].join("\n");

describe("plan follow-up → slot booking (p1–p4)", () => {
  it("p1) after a plan, need a slot for 1 hour → 60 min today, not the same plan", () => {
    const recentTurns = [
      { role: "user", text: "what's on today" },
      { role: "assistant", text: PLAN_TEXT },
    ];
    const out = runAssistantTurnSync("i need a slot for 1 hour", ctx(), {
      recentTurns,
      focus: {
        lastTool: "daily_briefing",
        lastDate: "2026-12-04",
        lastResult: { kind: "briefing", date: "2026-12-04", emails: [], events: [] },
      },
    });
    expect(out.toolUsed).not.toBe("daily_briefing");
    expect(out.message.text).not.toBe(PLAN_TEXT);
    expect(out.message.text.toLowerCase()).not.toMatch(/^here is your plan/);
    expect(out.meetingDraft?.durationMinutes).toBe(60);
    expect(out.meetingDraft?.date).toBe("2026-12-04");
    expect(out.meetingDraft?.step).toBe("time");
    expect(out.viaAgent).toBe("scheduler");
    expect((out.meetingDraft?.offeredSlots?.length ?? 0) > 0 || /which time|welche zeit|nothing|frei/i.test(out.message.text)).toBe(
      true,
    );
  });

  it("p2) German Termin für eine Stunde", () => {
    const recentTurns = [
      { role: "user", text: "was hab ich heute" },
      { role: "assistant", text: "hier ist dein Plan\n\n- 09:00 Training" },
    ];
    const out = runAssistantTurnSync(
      "ich brauche einen Termin für eine Stunde",
      ctx(),
      {
        recentTurns,
        focus: {
          lastTool: "daily_briefing",
          lastDate: "2026-12-04",
          lastResult: { kind: "briefing", date: "2026-12-04", emails: [], events: [] },
        },
      },
    );
    expect(out.toolUsed).not.toBe("daily_briefing");
    expect(out.meetingDraft?.durationMinutes).toBe(60);
    expect(out.meetingDraft?.date).toBe("2026-12-04");
    expect(out.meetingDraft?.step).toBe("time");
    expect(out.viaAgent).toBe("scheduler");
  });

  it("p3) meeting summary + need a slot for 1 hour → duration 60, new times, not identical summary", () => {
    const summaryText = [
      "Here's the plan:",
      "",
      "- Sync",
      "- Today · 15:30 · 30 min",
      "- Blocked for you",
      "",
      "Does this look right?",
    ].join("\n");
    const draft = {
      status: "summary" as const,
      step: "summary" as const,
      date: "2026-12-04",
      start: "15:30",
      durationMinutes: 30,
      title: "Sync",
      attendees: [],
      blockForSelf: true,
      askedSteps: ["date", "time", "title", "who", "agenda"],
    };
    const recentTurns = [
      { role: "user", text: "schedule a meeting" },
      { role: "assistant", text: summaryText },
    ];
    const out = runAssistantTurnSync("i need a slot for 1 hour", ctx(), {
      recentTurns,
      focus: { meetingDraft: draft },
    });
    // Confirm-step duration edit keeps start (section 4 retraction — not askTime).
    expect(out.message.text).not.toBe(summaryText);
    expect(out.meetingDraft?.durationMinutes).toBe(60);
    expect(out.meetingDraft?.start).toBe("15:30");
    expect(out.meetingDraft?.step).toBe("summary");
    expect(out.meetingDraft?.date).toBe("2026-12-04");
    expect(out.message.text).toMatch(/15:30–16:30|1 h/);
    expect(out.message.text.toLowerCase()).not.toMatch(/you're free at/);
  });

  it("p4) after a plan, ambiguous change it → clarify, not repeated plan", () => {
    const recentTurns = [
      { role: "user", text: "what's on today" },
      { role: "assistant", text: PLAN_TEXT },
    ];
    const out = runAssistantTurnSync("change it", ctx(), {
      recentTurns,
      focus: {
        lastTool: "daily_briefing",
        lastDate: "2026-12-04",
        lastResult: { kind: "briefing", date: "2026-12-04", emails: [], events: [] },
      },
    });
    expect(out.toolUsed).toBe("ask_clarification");
    expect(out.message.text).not.toBe(PLAN_TEXT);
    expect(out.message.text.toLowerCase()).toMatch(/change|ändern|slot|what/i);
    expect(out.message.clarifyOptions?.length).toBeGreaterThan(0);

    const de = runAssistantTurnSync("änder das", ctx(), {
      recentTurns,
      focus: {
        lastTool: "daily_briefing",
        lastDate: "2026-12-04",
        lastResult: { kind: "briefing", date: "2026-12-04", emails: [], events: [] },
      },
    });
    expect(de.toolUsed).toBe("ask_clarification");
    expect(de.message.text).not.toBe(PLAN_TEXT);
  });
});

describe("parseDurationMinutes via flow", () => {
  it("accepts 1h / one hour on a fresh booking", () => {
    for (const text of [
      "schedule a meeting for 1 hour today",
      "schedule a meeting for one hour today",
      "schedule a meeting for 1h today",
    ]) {
      const out = runAssistantTurnSync(text, ctx());
      expect(out.meetingDraft?.durationMinutes, text).toBe(60);
      void nextConversationState;
    }
  });
});
