import { describe, expect, it } from "vitest";
import {
  planFromUnderstanding,
  planToToolCall,
  type Understanding,
} from "./planFromUnderstanding.ts";

function u(partial: Partial<Understanding> & Pick<Understanding, "intent">): Understanding {
  return {
    continuation: "new_request",
    confidence: 0.9,
    language: "en",
    slots: {},
    ...partial,
  };
}

describe("planFromUnderstanding", () => {
  it("maps compose_email with body_points onto compose_email args", () => {
    const plan = planFromUnderstanding(
      u({
        intent: "compose_email",
        language: "en",
        slots: {
          person: [{ name: "Pia" }],
          body_points: ["I'm running 5 minutes late"],
        },
      }),
    );
    expect(plan).toEqual({
      tool: "compose_email",
      args: {
        to: "Pia",
        intent: "I'm running 5 minutes late",
        bodyPoints: ["I'm running 5 minutes late"],
      },
    });
  });

  it("maps cancel_event to move_meeting with cancel + titleHint", () => {
    const plan = planFromUnderstanding(
      u({
        intent: "cancel_event",
        language: "de",
        slots: {
          event_ref: { title_hint: "Training", date: "2026-12-11" },
        },
      }),
    );
    expect(plan).toEqual({
      tool: "move_meeting",
      args: {
        cancel: true,
        titleHint: "Training",
        date: "2026-12-11",
      },
    });
  });

  it("maps set_reminder with reminder_text + when", () => {
    const plan = planFromUnderstanding(
      u({
        intent: "set_reminder",
        slots: {
          reminder_text: "Pack my bag",
          when: "2026-12-07T07:00",
        },
      }),
    );
    expect(plan).toEqual({
      tool: "set_reminder",
      args: {
        text: "Pack my bag",
        when: "2026-12-07T07:00",
      },
    });
  });

  it("honours new_request continuation while a compose draft is open", () => {
    const plan = planFromUnderstanding(
      u({
        intent: "next_meeting",
        continuation: "new_request",
        language: "de",
        confidence: 0.92,
      }),
      {
        focus: {
          composeDraft: { to: "Markus", intent: "Move" },
        },
        userText: "Kannst du mir sagen, wann mein nächstes Meeting ist?",
      },
    );
    expect(plan).toEqual({ tool: "prep_next_meeting", args: {} });
    // Open draft is context only — plan still runs the new intent.
  });

  it("clarifies unclear / very low confidence", () => {
    const plan = planFromUnderstanding(
      u({ intent: "unclear", confidence: 0.2, language: "en" }),
    );
    expect("clarify" in plan).toBe(true);
    if ("clarify" in plan) {
      expect(plan.clarify.question.toLowerCase()).toMatch(/meeting|email|reminder/);
    }
    expect(planToToolCall(plan).tool).toBe("ask_clarification");
  });
});
