import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { runSpecialist } from "../agents/runSpecialist.ts";
import {
  absorbFeedbackIntoAgentMemory,
  applyAgentMemoryToReply,
  type AgentFeedbackDoc,
  type AgentMemoryMap,
} from "./agentMemory.ts";

const ANCHOR = new Date("2026-12-02T12:00:00.000Z");

describe("agentMemory Teacher", () => {
  it("turns a correction into a rule that changes the next specialist output", () => {
    const feedback: AgentFeedbackDoc[] = [
      {
        id: "fb_1",
        agent: "scheduler",
        input: "propose slot",
        output: "morning 09:00",
        correction: "Prefer afternoon slots instead",
        kind: "slot_reject",
        createdAt: ANCHOR.toISOString(),
        processedByTeacher: false,
      },
    ];

    const absorbed = absorbFeedbackIntoAgentMemory({
      feedback,
      memory: {},
      now: ANCHOR,
      force: true,
    });
    expect(absorbed.newRuleIds.length).toBe(1);
    expect(absorbed.memory.scheduler?.rules[0]?.text.toLowerCase()).toMatch(/afternoon/);

    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const ctx = {
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      events,
      conflicts: detectConflicts(events),
      now: ANCHOR,
      agentMemory: absorbed.memory as AgentMemoryMap,
    };

    const before = runSpecialist(
      "scheduler",
      "find_free_slots",
      { date: "tomorrow" },
      { ...ctx, agentMemory: null },
      "free slot tomorrow",
    );
    const after = runSpecialist(
      "scheduler",
      "find_free_slots",
      { date: "tomorrow" },
      ctx,
      "free slot tomorrow",
    );

    expect(after.text).not.toBe(before.text);
    expect(after.text.toLowerCase()).toMatch(/afternoon|iselle learned/);
  });

  it("applyAgentMemoryToReply appends learned hints", () => {
    const memory: AgentMemoryMap = {
      mail: {
        agent: "mail",
        rules: [
          {
            id: "r1",
            text: "Keep draft replies short and direct.",
            createdAt: ANCHOR.toISOString(),
          },
        ],
        examples: [],
        updatedAt: ANCHOR.toISOString(),
      },
    };
    const long = "x".repeat(400);
    const out = applyAgentMemoryToReply("mail", long, memory);
    expect(out.length).toBeLessThan(long.length);
    expect(out.toLowerCase()).toMatch(/shorter|learned/);
  });
});
