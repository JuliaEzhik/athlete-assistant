import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState, toModelHistory } from "./conversationState.ts";

const ANCHOR = new Date("2026-12-03T11:00:00.000Z");
const APEX = "g_msg_apexwear_campaign";

describe("conversationState", () => {
  it("maps recent turns to user/model history for Gemini", () => {
    const hist = toModelHistory(
      [
        { role: "user", text: "hi" },
        { role: "assistant", text: "Hello" },
        { role: "user", text: "what's on tomorrow" },
      ],
      16,
    );
    expect(hist).toEqual([
      { role: "user", text: "hi" },
      { role: "model", text: "Hello" },
      { role: "user", text: "what's on tomorrow" },
    ]);
  });

  it("updates focus from mail tools and clears pending clarify after success", () => {
    const next = nextConversationState(
      {
        pendingClarification: {
          question: "Which email?",
          options: [{ label: "Apex", value: APEX }],
        },
        lastDate: "2026-12-04",
      },
      {
        toolUsed: "read_email",
        routeSource: "regex",
        message: { role: "assistant", text: "Here’s the Apex mail.", sources: [APEX] },
      },
    );
    expect(next.focusedMessageId).toBe(APEX);
    expect(next.lastTool).toBe("read_email");
    expect(next.pendingClarification).toBeUndefined();
    expect(next.lastDate).toBe("2026-12-04");
  });

  it("stores briefingDate as lastDate", () => {
    const next = nextConversationState(
      undefined,
      {
        toolUsed: "daily_briefing",
        routeSource: "regex",
        message: { role: "assistant", text: "Tomorrow · Fri 4 Dec\n\nSchedule", sources: [] },
        briefingDate: "2026-12-04",
      },
    );
    expect(next.lastTool).toBe("daily_briefing");
    expect(next.lastDate).toBe("2026-12-04");
  });

  it("routes focused follow-ups to read_email (eval group 12)", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    for (const text of ["what did they want?", "summarize that email", "worum ging's da?"]) {
      const out = runAssistantTurnSync(
        text,
        {
          messages: [...seed.googleMessages, ...seed.microsoftMessages],
          bodies: seed.bodies,
          events,
          conflicts: detectConflicts(events),
          now: ANCHOR,
          timeZone: "Europe/Berlin",
          contextRef: APEX,
          activeEmail: {
            messageId: APEX,
            subject: "ApexWear spring campaign — quick thoughts",
            from: "t.berger@apexwear.example",
          },
        },
        {
          recentTurns: [
            {
              role: "assistant",
              text: "Draft ready for “ApexWear spring campaign — quick thoughts”.",
              sources: [APEX],
            },
          ],
          focus: { focusedMessageId: APEX, lastTool: "draft_reply" },
        },
      );
      expect(out.toolUsed, text).toBe("read_email");
      expect(out.message.text.toLowerCase()).not.toMatch(/i can help with/);
    }
  });
});
