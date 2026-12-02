import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { buildDailyBriefing } from "./dailyBriefing.ts";
import { buildMeetingBrief } from "./meetingBrief.ts";
import { triageMessageSync } from "./hybrid.ts";

const ANCHOR = new Date("2026-12-02T12:00:00.000Z");

describe("daily briefing + meeting brief", () => {
  it("builds a briefing with top emails and source ids", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const inbox = [...seed.googleMessages, ...seed.microsoftMessages]
      .filter((m) => !m.labels.includes("SENT") && !m.labels.includes("CATEGORY_PROMOTIONS"))
      .map((message) => {
        const triage = triageMessageSync({
          message,
          body: seed.bodies[message.sourceMessageId],
        });
        return {
          messageId: message.sourceMessageId,
          bucket: triage.bucket,
          summary: triage.summary,
          deadlines: triage.deadlines,
          subject: message.subject,
          from: message.from,
          receivedAt: message.receivedAt,
        };
      });

    const briefing = buildDailyBriefing({
      date: ANCHOR,
      events,
      conflicts: detectConflicts(events),
      inbox,
    });

    expect(briefing.date).toBe("2026-12-02");
    expect(briefing.scheduleSummary.length).toBeGreaterThan(10);
    expect(briefing.topEmails.length).toBeGreaterThan(0);
    expect(briefing.topEmails.length).toBeLessThanOrEqual(3);
    expect(briefing.sourceMessageIds).toEqual(briefing.topEmails.map((t) => t.messageId));
    expect(briefing.restGaps.length).toBeGreaterThan(0);
  });

  it("builds a meeting brief with past emails as sources", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const event =
      seed.microsoftEvents.find((e) => e.sourceEventId === "ms_evt_camp") ??
      seed.microsoftEvents[0]!;

    const messages = [...seed.googleMessages, ...seed.microsoftMessages].map((message) => ({
      message,
      body: seed.bodies[message.sourceMessageId],
      summary: message.snippet,
    }));

    const brief = buildMeetingBrief({ event, messages });
    expect(brief.eventId).toBe(event.sourceEventId);
    expect(brief.who.length).toBeGreaterThan(0);
    expect(brief.openPoints.length).toBeGreaterThan(0);
    expect(brief.goal.length).toBeGreaterThan(10);
    expect(brief.sources.some((s) => s.messageId || s.label)).toBe(true);
    expect(brief.confidence).toBeGreaterThan(0.5);
  });
});
