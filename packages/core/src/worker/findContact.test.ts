import { describe, expect, it } from "vitest";
import { absorbEditIntoStyleProfile, getStyleProfile } from "./styleProfile.ts";
import { DEMO_PEOPLE, findPeople } from "./demoPeople.ts";
import { runAssistantTurnSync } from "./assistant.ts";
import { generateSeed } from "../seed/generate.ts";

const ANCHOR = new Date("2026-12-03T11:00:00.000Z");

describe("find_contact + style profile", () => {
  it("matches demo people by name", () => {
    const hits = findPeople(DEMO_PEOPLE, "Anna");
    expect(hits[0]?.emails[0]).toBe("anna@clinic.example");
    expect(hits[0]?.role).toBe("physio");
  });

  it("routes who-is / contact asks to find_contact", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    for (const text of ["who is Anna?", "find contact Markus", "wer ist Anna"]) {
      const out = runAssistantTurnSync(text, {
        messages: seed.googleMessages,
        events: seed.googleEvents,
        conflicts: [],
        now: ANCHOR,
        people: DEMO_PEOPLE,
      });
      expect(out.toolUsed, text).toBe("find_contact");
      expect(out.message.text.toLowerCase()).toMatch(/email|anna|markus|physio|manager/);
    }
  });

  it("absorbs draft edits into style profile examples", () => {
    const memory = absorbEditIntoStyleProfile({
      memory: {},
      before: "Hi — thanks for the note, I will come back shortly. Best,",
      after: "Thanks — I'll confirm by Friday.",
      note: "shorter",
    });
    const style = getStyleProfile(memory);
    expect(style?.examples.length).toBe(1);
    expect(style?.examples[0]?.output).toContain("Friday");
    expect(style?.rules.some((r) => /shorter|Prefer/i.test(r.text))).toBe(true);
  });
});
