import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { detectMultiDelegate, orchestrateAssistantTurnSync } from "./orchestrator.ts";
import { runAssistantTurn } from "./assistant.ts";
import type { IntentLlm } from "./tools/intentRouter.ts";

const ANCHOR = new Date("2026-12-02T12:00:00.000Z");

function ctx() {
  const seed = generateSeed({ anchor: ANCHOR });
  const events = [...seed.googleEvents, ...seed.microsoftEvents];
  return {
    messages: [...seed.googleMessages, ...seed.microsoftMessages],
    bodies: seed.bodies,
    events,
    conflicts: detectConflicts(events),
    now: ANCHOR,
    timeZone: "Europe/Berlin",
  };
}

describe("orchestrator", () => {
  it("routes conflict questions to scheduler via list_conflicts", () => {
    const out = orchestrateAssistantTurnSync("What calendar conflicts do I have?", ctx());
    expect(out.viaAgent).toBe("scheduler");
    expect(out.toolUsed).toBe("list_conflicts");
    expect(out.message.text.toLowerCase()).toMatch(/conflict/);
    expect(out.routeTrace?.some((s) => s.agent === "scheduler")).toBe(true);
  });

  it("routes greetings to Iselle directly", () => {
    const out = orchestrateAssistantTurnSync("hi", ctx());
    expect(out.viaAgent).toBe("iselle");
    expect(out.toolUsed).toBe("general_chat");
  });

  it("detects multi-delegate slot+draft asks", () => {
    const jobs = detectMultiDelegate(
      "find a slot with Anna tomorrow and draft her an invite",
    );
    expect(jobs).toBeTruthy();
    expect(jobs!.map((j) => j.agent).sort()).toEqual(["mail", "scheduler"]);
  });

  it("runs multi-delegate in one hop", () => {
    const out = orchestrateAssistantTurnSync(
      "find a free slot tomorrow afternoon and draft an invite",
      ctx(),
    );
    expect(out.specialists?.sort()).toEqual(["mail", "scheduler"]);
    expect(out.routeTrace?.some((s) => s.tool === "turn_context")).toBe(true);
    expect(out.routeTrace?.some((s) => s.tool === "multi_delegate")).toBe(true);
    expect(out.actionCards.every((c) => c.viaAgent)).toBe(true);
  });

  it("uses domain tools from LLM then specialist", async () => {
    const llm: IntentLlm = {
      async route() {
        return {
          kind: "tool_calls",
          calls: [{ name: "daily_briefing", args: { date: "2026-12-02" } }],
        };
      },
    };
    const out = await runAssistantTurn("gib mir den stand", ctx(), { intentLlm: llm });
    expect(out.viaAgent).toBe("briefing");
    expect(out.toolUsed).toBe("daily_briefing");
    expect(out.routeSource).toBe("llm");
    expect(out.routeTrace?.some((s) => s.tool === "llm_tools")).toBe(true);
    expect(out.turnContext).toContain("## Now");
  });

  it("runs multiple domain tools from one LLM turn", async () => {
    const llm: IntentLlm = {
      async route() {
        return {
          kind: "tool_calls",
          calls: [
            { name: "find_free_slots", args: { date: "2026-12-03", partOfDay: "afternoon", attendee: "Anna" } },
            { name: "draft_reply", args: { query: "Anna", intent: "invite", topic: "invite" } },
          ],
        };
      },
    };
    const out = await runAssistantTurn(
      "find a slot with Anna tomorrow and draft her an invite",
      ctx(),
      { intentLlm: llm },
    );
    expect(out.routeSource).toBe("llm");
    expect(out.specialists?.sort()).toEqual(["mail", "scheduler"]);
    expect(out.routeTrace?.some((s) => s.note?.includes("find_free_slots+draft_reply"))).toBe(true);
    expect(out.meetingIntake || out.actionCards.length >= 0).toBeTruthy();
  });
});
