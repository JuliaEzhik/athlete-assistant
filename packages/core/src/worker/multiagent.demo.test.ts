import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { absorbFeedbackIntoAgentMemory } from "./agentMemory.ts";
import { orchestrateAssistantTurnSync } from "./orchestrator.ts";

const ANCHOR = new Date("2026-12-02T12:00:00.000Z");

describe("multiagent demo beat", () => {
  it("splits slot+draft across scheduler and mail, then learns from a correction", () => {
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

    const split = orchestrateAssistantTurnSync(
      "find a free slot tomorrow afternoon and draft an invite",
      ctx,
    );
    expect(split.specialists?.sort()).toEqual(["mail", "scheduler"]);
    expect(split.actionCards.every((c) => c.viaAgent === "scheduler" || c.viaAgent === "mail")).toBe(
      true,
    );

    const learned = absorbFeedbackIntoAgentMemory({
      feedback: [
        {
          id: "fb_demo",
          agent: "scheduler",
          input: split.message.text.slice(0, 80),
          output: split.message.text.slice(0, 80),
          correction: "Prefer afternoon slots instead",
          kind: "slot_reject",
          createdAt: ANCHOR.toISOString(),
          processedByTeacher: false,
        },
      ],
      memory: {},
      force: true,
      now: ANCHOR,
    });
    expect(learned.memory.scheduler?.rules[0]?.text).toMatch(/afternoon/i);

    const again = orchestrateAssistantTurnSync("free slot tomorrow", {
      ...ctx,
      agentMemory: learned.memory,
    });
    expect(again.viaAgent).toBe("scheduler");
    expect(again.message.text.toLowerCase()).toMatch(/afternoon|iselle learned/);
  });
});
