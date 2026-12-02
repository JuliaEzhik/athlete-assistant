import { describe, expect, it } from "vitest";
import { generateSeed } from "../seed/generate.ts";
import { applyReplyArrival, isFollowupOverdue, startFollowup } from "./followups.ts";

const ANCHOR = new Date("2026-12-02T12:00:00.000Z");

describe("followups", () => {
  it("starts waiting and auto-closes when reply arrives", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const outbound = seed.googleMessages.find((m) => m.sourceMessageId === "g_msg_followup_out")!;
    let fu = startFollowup({ message: outbound, daysToWait: 3, now: ANCHOR });
    expect(fu.status).toBe("waiting");

    fu = applyReplyArrival(fu, seed.googleMessages, seed.bodies);
    expect(fu.status).toBe("answered");
    expect(fu.answerSummary?.length).toBeGreaterThan(10);
  });

  it("flags overdue after nextCheckAt", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const outbound = seed.googleMessages.find((m) => m.sourceMessageId === "g_msg_followup_out")!;
    const fu = startFollowup({ message: outbound, daysToWait: 1, now: new Date("2026-11-01T12:00:00.000Z") });
    expect(isFollowupOverdue(fu, ANCHOR)).toBe(true);
  });
});
