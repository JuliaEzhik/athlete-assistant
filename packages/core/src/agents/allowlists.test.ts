import { describe, expect, it } from "vitest";
import {
  SPECIALIST_ALLOWLIST,
  assertSpecialistMayCall,
  specialistForTool,
  SpecialistPermissionError,
} from "./allowlists.ts";
import { runSpecialist } from "./runSpecialist.ts";
import { generateSeed } from "../seed/generate.ts";
import { detectConflicts } from "../calendarSync.ts";

const ANCHOR = new Date("2026-12-02T12:00:00.000Z");

describe("specialist allowlists", () => {
  it("mail cannot call calendar tools", () => {
    expect(() => assertSpecialistMayCall("mail", "find_free_slots")).toThrow(
      SpecialistPermissionError,
    );
    expect(() => assertSpecialistMayCall("mail", "create_meeting")).toThrow(
      SpecialistPermissionError,
    );
    expect(() => assertSpecialistMayCall("mail", "list_conflicts")).toThrow(
      SpecialistPermissionError,
    );
  });

  it("scheduler cannot call mail tools", () => {
    expect(() => assertSpecialistMayCall("scheduler", "search_email")).toThrow(
      SpecialistPermissionError,
    );
    expect(() => assertSpecialistMayCall("scheduler", "track_reply")).toThrow(
      SpecialistPermissionError,
    );
    expect(() => assertSpecialistMayCall("scheduler", "draft_reply")).toThrow(
      SpecialistPermissionError,
    );
  });

  it("briefing cannot call scheduler write tools", () => {
    expect(() => assertSpecialistMayCall("briefing", "create_meeting")).toThrow(
      SpecialistPermissionError,
    );
    expect(() => assertSpecialistMayCall("briefing", "set_reminder")).toThrow(
      SpecialistPermissionError,
    );
  });

  it("runSpecialist enforces allowlist before handler", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const ctx = {
      messages: seed.googleMessages,
      events,
      conflicts: detectConflicts(events),
      now: ANCHOR,
    };
    expect(() => runSpecialist("mail", "find_free_slots", { date: "tomorrow" }, ctx, "free slot")).toThrow(
      /not allowed/,
    );
  });

  it("maps domain tools to the right specialist", () => {
    expect(specialistForTool("find_free_slots")).toBe("scheduler");
    expect(specialistForTool("list_conflicts")).toBe("scheduler");
    expect(specialistForTool("search_email")).toBe("mail");
    expect(specialistForTool("find_contact")).toBe("mail");
    expect(specialistForTool("prioritize_emails")).toBe("mail");
    expect(specialistForTool("daily_briefing")).toBe("briefing");
    expect(specialistForTool("recap")).toBe("briefing");
    expect(specialistForTool("general_chat", "hi")).toBeNull();
    expect(specialistForTool("general_chat", "meeting brief for physio")).toBe("briefing");
  });

  it("allowlists are disjoint except intentional briefing general_chat", () => {
    const sched = new Set(SPECIALIST_ALLOWLIST.scheduler);
    const mail = new Set(SPECIALIST_ALLOWLIST.mail);
    for (const t of mail) expect(sched.has(t)).toBe(false);
  });
});
