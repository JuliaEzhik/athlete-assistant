import { describe, expect, it } from "vitest";
import {
  createLesson,
  extractCorrectionNote,
  isChatCorrectionUtterance,
  lessonToPromptLine,
  retrieveLessons,
} from "./lessons.ts";

describe("lessons", () => {
  it("creates lessons with real note text", () => {
    const l = createLesson({
      utterance: "free spot tomorrow?",
      wrongTool: "general_chat",
      rightTool: "find_free_slots",
      note: "I meant calendar gaps, not the help menu",
      kind: "routing",
    });
    expect(l.id).toMatch(/^lesson_/);
    expect(l.note).toContain("calendar gaps");
    expect(lessonToPromptLine(l)).toMatch(/find_free_slots/);
  });

  it("retrieves by keyword overlap", () => {
    const lessons = [
      createLesson({
        utterance: "schedule with Anna",
        note: "Prefer afternoon slots",
        kind: "reject",
        createdAt: "2026-12-01T10:00:00.000Z",
      }),
      createLesson({
        utterance: "draft to Nike",
        note: "Keep replies short",
        kind: "style",
        createdAt: "2026-12-02T10:00:00.000Z",
      }),
      createLesson({
        utterance: "move the sponsor call",
        note: "Propose a reschedule, don’t brief the day",
        kind: "routing",
        wrongTool: "daily_briefing",
        rightTool: "create_meeting",
        createdAt: "2026-12-03T10:00:00.000Z",
      }),
    ];
    const hit = retrieveLessons(lessons, "can we move the sponsor call to Monday?");
    expect(hit[0]?.utterance).toMatch(/sponsor/);
    expect(hit[0]?.rightTool).toBe("create_meeting");
  });

  it("detects chat correction utterances", () => {
    expect(isChatCorrectionUtterance("no, I meant the Nike mail")).toBe(true);
    expect(isChatCorrectionUtterance("ich meinte ApexWear")).toBe(true);
    expect(isChatCorrectionUtterance("what's on tomorrow")).toBe(false);
    expect(extractCorrectionNote("no, I meant afternoon")).toBe("afternoon");
  });
});
