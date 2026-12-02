import { describe, expect, it } from "vitest";
import { generateSeed } from "../seed/generate.ts";
import { measureTriageAccuracy } from "./accuracy.ts";
import { triageMessage, triageMessageSync } from "./hybrid.ts";
import { applySelfCheck } from "./selfCheck.ts";
import { triageLocal } from "./triageLocal.ts";

const ANCHOR = new Date("2026-12-02T12:00:00.000Z");

describe("worker triage (local)", () => {
  it("labels jury edge cases correctly", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const byId = Object.fromEntries(
      [...seed.googleMessages, ...seed.microsoftMessages].map((m) => [m.sourceMessageId, m]),
    );

    const cases: Array<[string, string]> = [
      ["g_msg_deadline_hidden", "needs_you"],
      ["g_msg_polite_no_action", "no_action"],
      ["g_msg_spam_lookalike", "no_action"],
      ["g_msg_followup_reply", "quick_reply"],
      ["g_msg_manager_contract", "needs_manager"],
    ];

    for (const [id, expected] of cases) {
      const message = byId[id];
      expect(message, id).toBeTruthy();
      const result = triageLocal({
        message,
        body: seed.bodies[id],
      });
      expect(result.bucket, id).toBe(expected);
      expect(result.sources).toContain(id);
      expect(result.summary.length).toBeGreaterThan(10);
    }
  });

  it("self-check strips unsupported claims", () => {
    const cleaned = applySelfCheck(
      {
        bucket: "needs_you",
        priorityScore: 80,
        summary: "Board needs a yes/no by Friday. She must fly to Tokyo tomorrow.",
        reasons: ["deadline"],
        deadlines: ["by Friday"],
        sources: ["m1"],
      },
      "No rush today — but the brand board needs a yes/no by Friday 17:00 CET.",
    );
    expect(cleaned.summary.toLowerCase()).toContain("friday");
    expect(cleaned.summary.toLowerCase()).not.toContain("tokyo");
  });

  it("respects memory examples as lessons", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const message = seed.googleMessages.find((m) => m.sourceMessageId === "g_msg_spam_lookalike")!;
    const result = triageLocal({
      message,
      body: seed.bodies[message.sourceMessageId],
      memory: {
        rules: [],
        examples: [{ messageId: message.sourceMessageId, decision: "needs_manager", note: "user override" }],
        decisions: [],
      },
    });
    expect(result.bucket).toBe("needs_manager");
    expect(result.meta.confidence).toBeGreaterThan(0.9);
  });

  it("hybrid stays local when confidence is high", async () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const message = seed.googleMessages.find((m) => m.sourceMessageId === "g_msg_deadline_hidden")!;
    let cloudCalls = 0;
    const out = await triageMessage(
      { message, body: seed.bodies[message.sourceMessageId] },
      {
        cloud: {
          async triage() {
            cloudCalls += 1;
            return {
              bucket: "no_action",
              priorityScore: 10,
              summary: "x",
              reasons: [],
              deadlines: [],
              sources: [message.sourceMessageId],
            };
          },
        },
      },
    );
    expect(out.meta.modelUsed).toBe("local");
    expect(cloudCalls).toBe(0);
    expect(out.bucket).toBe("needs_you");
  });

  it("measures accuracy against labelled seed (target ≥ 70%)", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const inbox = [...seed.googleMessages, ...seed.microsoftMessages].filter(
      (m) => !m.labels.includes("SENT") && !m.labels.includes("CATEGORY_PROMOTIONS"),
    );

    const results = inbox.map((message) => {
      const got = triageMessageSync({
        message,
        body: seed.bodies[message.sourceMessageId],
      });
      return {
        id: message.sourceMessageId,
        expected: seed.expectedBuckets[message.sourceMessageId] ?? "no_action",
        got,
      };
    });

    const report = measureTriageAccuracy(results);
    expect(report.total).toBeGreaterThan(10);
    expect(report.accuracy).toBeGreaterThanOrEqual(0.7);
  });
});
