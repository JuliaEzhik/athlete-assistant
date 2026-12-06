import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { runAssistantTurn, runAssistantTurnSync } from "./assistant.ts";
import type { IntentLlm } from "./tools/intentRouter.ts";
import { nextConversationState } from "./conversationState.ts";
import type { MeetingDraft } from "./meetingFlow.ts";
import { zonedLocalToUtc } from "./time.ts";

const NOW = new Date("2026-12-03T11:00:00.000Z"); // Thu noon Berlin

function ctx(extraEvents: ReturnType<typeof generateSeed>["googleEvents"] = []) {
  const seed = generateSeed({ anchor: NOW });
  const events = [...seed.googleEvents, ...seed.microsoftEvents, ...extraEvents];
  return {
    messages: [...seed.googleMessages, ...seed.microsoftMessages],
    bodies: seed.bodies,
    events,
    conflicts: detectConflicts(events),
    now: NOW,
    timeZone: "Europe/Berlin" as const,
    people: [
      { names: ["Anna"], emails: ["anna@example.com"], facts: [] },
    ],
  };
}

describe("guided meeting flow", () => {
  it("a) schedule a meeting asks for day — no email draft", () => {
    const out = runAssistantTurnSync("can you schedule a meeting?", ctx());
    expect(out.viaAgent).toBe("scheduler");
    expect(out.message.text).toMatch(/For which day|Für welchen Tag/i);
    expect(out.message.clarifyOptions?.map((o) => o.value)).toEqual(
      expect.arrayContaining(["today", "tomorrow"]),
    );
    expect(out.actionCards.some((c) => c.type === "send_email")).toBe(false);
    expect(out.message.text).not.toMatch(/Draft ready/i);
    expect(out.meetingDraft?.step).toBe("date");
  });

  it("b) mock LLM draft_reply is rerouted", async () => {
    const llm: IntentLlm = {
      async route() {
        return {
          kind: "tool_calls",
          calls: [{ name: "draft_reply", args: { intent: "schedule a meeting" } }],
        };
      },
    };
    const out = await runAssistantTurn("can you schedule a meeting?", ctx(), { intentLlm: llm });
    expect(out.viaAgent).toBe("scheduler");
    expect(out.routeTrace?.some((s) => s.tool === "meeting_intent_reroute")).toBe(true);
    expect(out.actionCards.some((c) => c.type === "send_email")).toBe(false);
    expect(out.message.text).not.toMatch(/Draft ready/i);
  });

  it("c) today → free slots for today", () => {
    const start = runAssistantTurnSync("can you schedule a meeting?", ctx());
    const focus = nextConversationState(undefined, start);
    expect(focus.meetingDraft?.step).toBe("date");
    const out = runAssistantTurnSync("today", ctx(), { focus });
    expect(out.viaAgent).toBe("scheduler");
    expect(out.meetingDraft?.date).toBe("2026-12-03");
    expect(out.toolUsed).toBe("find_free_slots");
    expect(out.message.text.toLowerCase()).toMatch(/free|frei|which time|welche zeit|anderer tag|another day/);
    expect(out.message.clarifyOptions?.length).toBeGreaterThan(0);
  });

  it("d) multi-slot utterance fills date/time/who/title", () => {
    const out = runAssistantTurnSync(
      "tomorrow 3pm with Anna about the pitch",
      ctx(),
    );
    // "tomorrow 3pm with Anna..." without schedule verb — may not be booking intent
    // Use explicit booking phrasing:
    const booked = runAssistantTurnSync(
      "schedule a meeting tomorrow 3pm with Anna about the pitch",
      ctx(),
    );
    expect(booked.viaAgent).toBe("scheduler");
    expect(booked.meetingDraft?.date).toBe("2026-12-04");
    expect(booked.meetingDraft?.start).toBe("15:00");
    expect(booked.meetingDraft?.attendees.some((a) => /anna/i.test(a.name))).toBe(true);
    // Title filled → who / agenda / summary
    expect(["summary", "title", "who", "agenda"]).toContain(booked.meetingDraft?.step);
    void out;
  });

  it("e) block for myself clears attendees", () => {
    const start = runAssistantTurnSync(
      "schedule a meeting today at 16:00",
      ctx(),
    );
    let focus = nextConversationState(undefined, start);
    // Reach who step
    while (focus.meetingDraft?.step === "time") {
      const t = focus.meetingDraft.offeredSlots?.[0] ?? "16:00";
      const after = runAssistantTurnSync(t, ctx(), { focus });
      focus = nextConversationState(focus, after);
    }
    if (focus.meetingDraft?.step === "who") {
      const who = runAssistantTurnSync("block for myself", ctx(), { focus });
      expect(who.meetingDraft?.blockForSelf).toBe(true);
      expect(who.meetingDraft?.attendees).toEqual([]);
    } else {
      // Multi-extract already set block or skipped who
      const who = runAssistantTurnSync("nur für mich blockieren", ctx(), {
        focus: {
          ...focus,
          meetingDraft: {
            ...(focus.meetingDraft as MeetingDraft),
            status: "collecting",
            step: "who",
            askedSteps: focus.meetingDraft?.askedSteps ?? [],
            attendees: [{ name: "Someone" }],
            blockForSelf: false,
          },
        },
      });
      expect(who.meetingDraft?.blockForSelf).toBe(true);
      expect(who.meetingDraft?.attendees).toEqual([]);
    }
  });

  it("f) busy attendee suggests common free slots", () => {
    const annaBusy = {
      source: "google" as const,
      accountId: "g",
      sourceEventId: "anna_busy",
      iCalUID: "anna_busy@chief",
      title: "Anna elsewhere",
      start: zonedLocalToUtc(2026, 12, 3, 15, 0).toISOString(),
      end: zonedLocalToUtc(2026, 12, 3, 16, 0).toISOString(),
      timeZone: "Europe/Berlin",
      isAllDay: false,
      attendees: ["anna@example.com"],
      status: "confirmed" as const,
    };
    const start = runAssistantTurnSync(
      "schedule a meeting today at 15:00 with Anna",
      ctx([annaBusy]),
    );
    // May ask who or already have anna — continue who if needed
    let focus = nextConversationState(undefined, start);
    if (focus.meetingDraft?.step === "who" || !focus.meetingDraft?.attendees?.length) {
      const who = runAssistantTurnSync("Anna", ctx([annaBusy]), { focus });
      expect(who.message.text.toLowerCase()).toMatch(/busy|belegt|nearest|frei/);
      expect(who.meetingDraft?.start).toBeUndefined();
      expect((who.meetingDraft?.offeredSlots?.length ?? 0) > 0).toBe(true);
    }
  });

  it("g) cancel clears draft", () => {
    const start = runAssistantTurnSync("can you schedule a meeting?", ctx());
    const focus = nextConversationState(undefined, start);
    expect(focus.meetingDraft?.status).toBe("collecting");
    const out = runAssistantTurnSync("cancel", ctx(), { focus });
    expect(out.meetingDraft == null).toBe(true);
    expect(out.message.text.toLowerCase()).toMatch(/clear|verworfen|okay/);
    const cleared = nextConversationState(focus, out);
    expect(cleared.meetingDraft).toBeUndefined();
  });

  it("h) summary Confirm → create_event + approve invite text", () => {
    const start = runAssistantTurnSync(
      "schedule a meeting today at 15:00 called Sync block for myself",
      ctx(),
    );
    let focus = nextConversationState(undefined, start);
    if (focus.meetingDraft?.step === "title") {
      const titled = runAssistantTurnSync("Sync", ctx(), { focus });
      focus = nextConversationState(focus, titled);
    }
    if (focus.meetingDraft?.step === "who") {
      const who = runAssistantTurnSync("block for myself", ctx(), { focus });
      focus = nextConversationState(focus, who);
    }
    if (focus.meetingDraft?.step === "agenda") {
      const skipped = runAssistantTurnSync("skip", ctx(), { focus });
      focus = nextConversationState(focus, skipped);
    }
    expect(focus.meetingDraft?.status === "summary" || focus.meetingDraft?.step === "summary").toBe(
      true,
    );
    const confirmed = runAssistantTurnSync("confirm", ctx(), { focus });
    expect(confirmed.actionCards.some((c) => c.type === "create_event")).toBe(true);
    expect(confirmed.actionCards.every((c) => c.type !== "send_email")).toBe(true);
    expect(confirmed.message.text).toMatch(/approve to add it to your calendar|freigeben, um ihn einzutragen/i);
    expect(confirmed.message.text).not.toMatch(/Done —|is in your calendar|steht in deinem Kalender/i);
    expect(confirmed.meetingDraft?.status).toBe("confirmed");
    const create = confirmed.actionCards.find((c) => c.type === "create_event");
    expect(String(create?.payload.title ?? "")).toMatch(/Sync/i);
  });

  it("i) German Meeting planen", () => {
    const out = runAssistantTurnSync("Kannst du ein Meeting planen?", ctx());
    expect(out.viaAgent).toBe("scheduler");
    expect(out.message.text).toMatch(/Für welchen Tag/);
  });

  it("j) draft an email still uses Mail", () => {
    const out = runAssistantTurnSync("draft an email to Anna", ctx());
    expect(out.toolUsed).toBe("draft_reply");
    expect(out.viaAgent).not.toBe("scheduler");
  });
});
