import { describe, expect, it } from "vitest";
import { detectConflicts } from "../../calendarSync.ts";
import { generateSeed } from "../../seed/generate.ts";
import { DEFAULT_ATHLETE_PROFILE } from "../profile.ts";
import { emptyAgentMemory } from "../agentMemory.ts";
import {
  buildDateTable,
  buildTurnContext,
  buildTurnContextFromAssistant,
} from "./buildTurnContext.ts";
import { runAssistantTurnSync } from "../assistant.ts";

const ANCHOR = new Date("2026-12-03T11:00:00.000Z"); // Thu 12:00 Berlin (CET)

describe("buildTurnContext", () => {
  it("builds a Berlin date table from vorgestern through +7 with relative tags", () => {
    const lines = buildDateTable(ANCHOR, "Europe/Berlin");
    expect(lines).toHaveLength(10);
    expect(lines[0]).toMatch(/Tue 1 Dec \(2026-12-01\) = vorgestern/);
    expect(lines[1]).toMatch(/Wed 2 Dec \(2026-12-02\) = gestern/);
    expect(lines[2]).toMatch(/Thu 3 Dec \(2026-12-03\) = today/);
    expect(lines[3]).toMatch(/Fri 4 Dec \(2026-12-04\) = tomorrow/);
    expect(lines[4]).toMatch(/Sat 5 Dec \(2026-12-05\) = day after tomorrow/);
  });

  it("includes profile, calendar window, inbox, and focus", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const inbox = seed.googleMessages.slice(0, 3).map((m) => ({
      messageId: m.sourceMessageId,
      bucket: "needs_you" as const,
      summary: m.snippet || m.subject,
      deadlines: [] as string[],
      subject: m.subject,
      from: m.from,
      receivedAt: m.receivedAt,
    }));
    const ctx = buildTurnContext({
      now: ANCHOR,
      timeZone: "Europe/Berlin",
      profile: DEFAULT_ATHLETE_PROFILE,
      events,
      conflicts: detectConflicts(events),
      inbox,
      messages: seed.googleMessages,
      activeEmail: {
        messageId: seed.googleMessages[0]!.sourceMessageId,
        subject: seed.googleMessages[0]!.subject,
        from: seed.googleMessages[0]!.from,
      },
      focus: {
        lastTool: "daily_briefing",
        pendingClarification: undefined,
        lastDate: "2026-12-04",
      },
      people: [
        {
          names: ["Anna"],
          emails: ["anna@example.com"],
          role: "physio",
          org: "Clinic",
          facts: [],
        },
      ],
      userText: "set up a call with Anna",
      agentMemory: {
        iselle: {
          ...emptyAgentMemory("iselle", ANCHOR),
          rules: [
            {
              id: "r1",
              text: "Prefer afternoon slots when proposing times.",
              createdAt: ANCHOR.toISOString(),
            },
          ],
        },
      },
    });

    const prompt = ctx.toPrompt();
    expect(prompt).toContain("## Now");
    expect(prompt).toContain("Europe/Berlin");
    expect(prompt).toContain("= today");
    expect(prompt).toContain("Ava Lindgren");
    expect(prompt).toContain("Languages:");
    expect(prompt).toContain("## Calendar");
    expect(prompt).toContain("## Inbox");
    expect(prompt).toMatch(/needs_you/);
    expect(prompt).toContain("Focused email:");
    expect(prompt).toContain("Last action: daily_briefing");
    expect(prompt).toContain("Last day discussed: Fri 4 Dec (2026-12-04)");
    expect(prompt).toContain("Anna");
    expect(prompt).toContain("anna@example.com");
    expect(prompt).toContain("Prefer afternoon slots");
    expect(ctx.dateTableLines).toHaveLength(10);
  });

  it("buildTurnContextFromAssistant mirrors AssistantContext fields", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = seed.googleEvents;
    const turn = buildTurnContextFromAssistant(
      {
        messages: seed.googleMessages,
        events,
        conflicts: [],
        now: ANCHOR,
        timeZone: "Europe/Berlin",
        profile: DEFAULT_ATHLETE_PROFILE,
        contextRef: "g_msg_deadline_hidden",
      },
      { userText: "summarize that email" },
    );
    expect(turn.toPrompt()).toContain("g_msg_deadline_hidden");
  });

  it("orchestrator logs turn_context on the route trace without changing the tool", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const out = runAssistantTurnSync("what's on tomorrow", {
      messages: seed.googleMessages,
      events: [...seed.googleEvents, ...seed.microsoftEvents],
      conflicts: [],
      now: ANCHOR,
      timeZone: "Europe/Berlin",
      profile: DEFAULT_ATHLETE_PROFILE,
    });
    expect(out.toolUsed).toBe("daily_briefing");
    expect(out.turnContext).toBeTruthy();
    expect(out.turnContext).toContain("## Now");
    expect(out.turnContext).toContain("= tomorrow");
    const step = out.routeTrace?.find((s) => s.tool === "turn_context");
    expect(step?.ok).toBe(true);
    expect(step?.note).toContain("## Calendar");
  });
});
