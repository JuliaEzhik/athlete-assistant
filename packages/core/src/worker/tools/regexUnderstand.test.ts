import { describe, expect, it } from "vitest";
import { planFromUnderstanding } from "./planFromUnderstanding.ts";
import { regexUnderstand } from "./regexUnderstand.ts";

const NOW = new Date("2026-12-06T17:00:00.000Z");

describe("regexUnderstand", () => {
  it("fast-path greeting → smalltalk confidence 1", () => {
    const u = regexUnderstand("hi", null, NOW);
    expect(u.intent).toBe("smalltalk");
    expect(u.confidence).toBe(1);
  });

  it("compose phrasing → compose_email with body_points, confidence ≤ 0.7", () => {
    const u = regexUnderstand(
      "drop Pia a line that I'm running 5 minutes late",
      null,
      NOW,
    );
    expect(u.intent).toBe("compose_email");
    expect(u.confidence).toBeLessThanOrEqual(0.7);
    expect(u.slots.person?.[0]?.name.toLowerCase()).toContain("pia");
    const plan = planFromUnderstanding(u);
    expect("tool" in plan && plan.tool).toBe("compose_email");
  });

  it("cancel Training → cancel_event", () => {
    const u = regexUnderstand("sag das Training am Freitag ab", null, NOW);
    expect(u.intent).toBe("cancel_event");
    expect(u.language).toBe("de");
    expect(u.slots.event_ref?.title_hint?.toLowerCase()).toMatch(/train/);
    expect(u.confidence).toBeLessThanOrEqual(0.7);
  });

  it("reminder → set_reminder", () => {
    const u = regexUnderstand(
      "don't let me forget to book the train tomorrow at 18:00",
      null,
      NOW,
    );
    expect(u.intent).toBe("set_reminder");
    expect(u.slots.reminder_text?.toLowerCase()).toMatch(/book|train/);
  });

  it("open compose + next-meeting question → new_request / next_meeting", () => {
    const u = regexUnderstand(
      "Kannst du mir sagen, wann mein nächstes Meeting ist?",
      { composeDraft: { to: "Markus", intent: "Move" } },
      NOW,
    );
    expect(u.continuation).toBe("new_request");
    expect(u.intent).toBe("next_meeting");
  });

  it("confirm chip while meeting draft open → confidence 1", () => {
    const u = regexUnderstand(
      "confirm",
      {
        meetingDraft: {
          status: "summary",
          step: "summary",
          attendees: [],
          askedSteps: [],
          lang: "en",
        },
      },
      NOW,
    );
    expect(u.confidence).toBe(1);
    expect(u.continuation).toBe("answers_open_question");
  });
});
