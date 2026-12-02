import { describe, expect, it } from "vitest";
import { generateSeed } from "../seed/generate.ts";
import { planNightlyCleanup } from "./nightlyCleanup.ts";
import { markReminderDone, planReminders } from "./reminders.ts";
import {
  buildMeetingIntake,
  meetingIntakeToActionCard,
  meetingProposalToActionCard,
  parseMeetingRequest,
} from "./scheduleMeeting.ts";
import { runTeacher, teacherStatusLabel } from "./teacher.ts";

const ANCHOR = new Date("2026-12-02T12:00:00.000Z");

describe("nightly cleanup", () => {
  it("deletes expired messages and respects keep_marked policy", () => {
    const report = planNightlyCleanup({
      now: ANCHOR,
      retentionMonths: 3,
      deletedAtSourcePolicy: "keep_marked",
      messages: [
        {
          id: "old",
          source: "google",
          accountId: "a",
          sourceMessageId: "m_old",
          threadId: "t",
          subject: "x",
          receivedAt: "2025-01-01T00:00:00.000Z",
          expiresAt: "2025-04-01T00:00:00.000Z",
          originalDeleted: false,
          trackReply: false,
        },
        {
          id: "gone",
          source: "google",
          accountId: "a",
          sourceMessageId: "m_gone",
          threadId: "t",
          subject: "y",
          receivedAt: "2026-11-01T00:00:00.000Z",
          originalDeleted: true,
          trackReply: false,
        },
      ],
      expiring: [],
    });
    expect(report.deleteIds.some((d) => d.id === "old")).toBe(true);
    expect(report.markOriginalDeleted).toContain("gone");
  });
});

describe("reminders", () => {
  it("schedules onsite 60m and online 6m before", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents].filter((e) => e.status !== "cancelled");
    const planned = planReminders({
      events,
      now: new Date("2026-11-01T12:00:00.000Z"),
      day: ANCHOR,
      todos: [{ id: "todo_photos", title: "Send photos" }],
    });
    expect(planned.some((r) => r.kind === "meeting")).toBe(true);
    expect(planned.some((r) => r.kind === "todo" && r.target === "todo_photos")).toBe(true);
    const done = markReminderDone(planned[0]!);
    expect(done.status).toBe("done");
    expect(done.doneAt).toBeTruthy();
  });
});

describe("teacher agent", () => {
  it("writes rules and examples from corrections", () => {
    const result = runTeacher({
      now: ANCHOR,
      memory: { preferences: [], decisions: [], rules: [], examples: [] },
      corrections: [
        {
          messageId: "g_msg_media_1",
          from: "needs_you",
          to: "needs_manager",
          features: { sender: "desk@sportsdesk.example", keywords: ["interview"] },
          createdAt: ANCHOR.toISOString(),
          processedByTeacher: false,
        },
      ],
    });
    expect(result.newRuleIds.length).toBeGreaterThan(0);
    expect(result.memory.examples[0]?.decision).toBe("needs_manager");
    expect(result.memory.rules[0]?.text.toLowerCase()).toMatch(/sportsdesk|interview|needs manager/);
    expect(teacherStatusLabel(result.state)).toMatch(/active|sleeping/);
  });

  it("goes to sleep after low correction weeks", () => {
    const result = runTeacher({
      now: ANCHOR,
      memory: { preferences: [], decisions: [], rules: [], examples: [] },
      corrections: [],
      prev: {
        status: "active",
        lastCheckAt: ANCHOR.toISOString(),
        correctionRatePer100: 0,
        weeksBelowThreshold: 2,
        sleepBelowPer100: 5,
        weeksToSleep: 3,
      },
    });
    expect(result.state.status).toBe("sleeping");
    expect(result.newRuleIds).toHaveLength(0);
  });
});

describe("NL set a meeting", () => {
  it("parses manager coffee Tuesday afternoon and finds free slots", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const proposal = parseMeetingRequest({
      text: "Coffee with my manager next Tuesday afternoon, 45 min",
      events,
      now: ANCHOR,
    });
    expect(proposal.durationMinutes).toBe(45);
    expect(proposal.dayHint).toBe("tuesday");
    expect(proposal.partOfDay).toBe("afternoon");
    expect(proposal.withWhom).toMatch(/Markus/i);
    expect(proposal.suggestedSlots.length).toBeGreaterThan(0);
    expect(proposal.stated.duration).toBe(true);
    expect(proposal.stated.withWhom).toBe(true);
    const card = meetingProposalToActionCard(proposal);
    expect(card.type).toBe("create_event");
    expect(card.status).toBe("proposed");
    expect(card.payload.start).toBeTruthy();

    const intake = buildMeetingIntake(proposal);
    expect(intake.required).toContain("slot");
    expect(intake.optional).toContain("attendees");
    const slot = proposal.suggestedSlots[0]!;
    const filled = meetingIntakeToActionCard({
      title: "Coffee with Markus Weber",
      durationMinutes: 45,
      start: slot.start,
      end: slot.end,
      attendees: "Markus Weber",
    });
    expect(filled.payload.title).toMatch(/Coffee/);
  });
});
