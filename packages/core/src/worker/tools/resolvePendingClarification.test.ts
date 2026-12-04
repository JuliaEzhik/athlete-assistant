import { describe, expect, it } from "vitest";
import { resolvePendingClarification } from "./resolvePendingClarification.ts";

const pending = {
  question: "Which meeting do you mean?",
  forTool: "move_meeting" as const,
  missingSlot: "event",
  options: [
    { label: "Physio · Fri 09:00", value: "evt_1" },
    { label: "Sponsor call · Fri 14:00", value: "evt_2" },
    { label: "Press · Sat 11:00", value: "evt_3" },
  ],
  bestGuess: "evt_1",
  utterance: "move it",
  partialArgs: {},
};

describe("resolvePendingClarification", () => {
  it("resolves ordinals and option taps", () => {
    const second = resolvePendingClarification("the second", pending);
    expect(second?.kind).toBe("route");
    if (second?.kind === "route") {
      expect(second.route).toEqual({
        tool: "move_meeting",
        args: { eventId: "evt_2" },
      });
    }
    const tap = resolvePendingClarification("evt_2", pending);
    expect(tap?.kind).toBe("route");
  });

  it("resolves die zweite", () => {
    const r = resolvePendingClarification("die zweite", pending);
    expect(r?.kind).toBe("route");
    if (r?.kind === "route") expect(r.filled.eventId).toBe("evt_2");
  });

  it("treats unmatched replies as rephrase (not null)", () => {
    const r = resolvePendingClarification("open deadlines from yesterday?", pending);
    expect(r?.kind).toBe("rephrase");
  });

  it("maps Catch me up option to recap_yesterday", () => {
    const intentPending = {
      question: "What would you like to do?",
      missingSlot: "intent",
      options: [
        { label: "Catch me up (yesterday)", value: "recap_yesterday" },
        { label: "Brief today", value: "brief_today" },
        { label: "Check mail", value: "check_mail" },
      ],
      bestGuess: "recap_yesterday",
    };
    const r = resolvePendingClarification("recap_yesterday", intentPending);
    expect(r?.kind).toBe("intent_shortcut");
    if (r?.kind === "intent_shortcut") expect(r.intent).toBe("recap_yesterday");
  });
});
