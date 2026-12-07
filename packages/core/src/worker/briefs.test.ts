import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import {
  buildDailyBriefing,
  formatEmailBriefLine,
  pickMostSpecificDeadline,
  wantsAheadOnlyBriefing,
  type BriefingInboxItem,
} from "./dailyBriefing.ts";
import { buildMeetingBrief } from "./meetingBrief.ts";
import { triageMessageSync } from "./hybrid.ts";
import {
  aboutBlurbFromEmail,
  buildSelfHints,
  formatAttendees,
  formatNextMeetingBrief,
  isSelfBookedSlot,
  resolveNextMeeting,
  runNextMeetingBrief,
  type BriefEvent,
} from "./nextMeetingBrief.ts";
import { addDaysToIsoDate, DEFAULT_TZ, localDateInTz, zonedLocalToUtc } from "./time.ts";

const ANCHOR = new Date("2026-12-02T12:00:00.000Z");
const LIVE_NOW = new Date("2026-12-07T06:45:00.000Z"); // Mon 07:45 Berlin

function buildInbox(anchor: Date): BriefingInboxItem[] {
  const seed = generateSeed({ anchor, fresh: true });
  return [...seed.googleMessages, ...seed.microsoftMessages]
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
}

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

describe("briefing polish (§5)", () => {
  it("picks one most-specific deadline per message", () => {
    expect(
      pickMostSpecificDeadline([
        "bis Montag",
        "bis Montag 12:00 ausfüllen",
        "Abgabe bis Montag 12:00",
      ]),
    ).toBe("Abgabe bis Montag 12:00");

    const inbox: BriefingInboxItem[] = [
      {
        messageId: "ms_msg_selection_de",
        bucket: "needs_you",
        summary: "Bitte den Fragebogen bis Montag 12:00 ausfüllen.",
        deadlines: ["bis Montag", "bis Montag 12:00", "Abgabe bis Montag 12:00"],
        subject: "Nominierungsfragebogen — bitte bis Montag",
        from: "selection@federation-sport.example",
        receivedAt: "2026-12-05T09:00:00.000Z",
      },
    ];
    const briefing = buildDailyBriefing({
      date: LIVE_NOW,
      events: [],
      conflicts: [],
      inbox,
      now: LIVE_NOW,
      includeAllInbox: true,
    });
    const selectionLines = briefing.deadlines.filter((d) =>
      /Nominierungsfragebogen/i.test(d),
    );
    expect(selectionLines).toHaveLength(1);
  });

  it("formats email lines with sender and subject", () => {
    const line = formatEmailBriefLine({
      from: "selection@federation-sport.example",
      subject: "Nominierungsfragebogen — bitte bis Montag",
      summary: "Bitte den Fragebogen bis Montag 12:00 ausfüllen.",
    });
    expect(line).toMatch(/^\*\*Selection\*\* — Nominierungsfragebogen/);
    expect(line).toContain(": ");

    const seed = generateSeed({ anchor: LIVE_NOW, fresh: true });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const briefing = buildDailyBriefing({
      date: LIVE_NOW,
      events,
      conflicts: detectConflicts(events),
      inbox: buildInbox(LIVE_NOW),
      now: LIVE_NOW,
      includeAllInbox: true,
    });
    for (const e of briefing.topEmails) {
      expect(e.summary).toMatch(/^\*\*.+\*\* — /);
    }
  });

  it("shows all-day events without 00:00", () => {
    const day = zonedLocalToUtc(2026, 12, 7, 12, 0, DEFAULT_TZ);
    const allDay = {
      source: "microsoft" as const,
      accountId: "acc",
      sourceEventId: "allday1",
      iCalUID: "allday1@example",
      title: "Squad logistics 14",
      start: "2026-12-06T23:00:00.000Z", // Mon all-day Berlin
      end: "2026-12-07T23:00:00.000Z",
      timeZone: DEFAULT_TZ,
      isAllDay: true,
      attendees: [] as string[],
      status: "confirmed" as const,
      sequence: 0,
      lastModified: LIVE_NOW.toISOString(),
    };
    const en = buildDailyBriefing({
      date: day,
      events: [allDay],
      conflicts: [],
      inbox: [],
      now: LIVE_NOW,
      lang: "en",
    });
    expect(en.scheduleSummary).toContain("All day · Squad logistics 14");
    expect(en.scheduleSummary).not.toContain("00:00");

    const de = buildDailyBriefing({
      date: day,
      events: [allDay],
      conflicts: [],
      inbox: [],
      now: LIVE_NOW,
      lang: "de",
    });
    expect(de.scheduleSummary).toContain("Ganztägig · Squad logistics 14");
    expect(de.scheduleSummary).not.toContain("00:00");
  });

  it("Protect never says Tomorrow and uses Free/Frei hours", () => {
    const seed = generateSeed({ anchor: LIVE_NOW, fresh: true });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const briefing = buildDailyBriefing({
      date: LIVE_NOW,
      events,
      conflicts: [],
      inbox: [],
      now: LIVE_NOW,
      lang: "en",
    });
    expect(briefing.restGaps.join(" ")).not.toMatch(/Tomorrow/i);
    expect(briefing.restGaps[0]).toMatch(/^(Free |No free block)/);

    const packedDay = zonedLocalToUtc(2026, 12, 7, 12, 0, DEFAULT_TZ);
    const blocks = [7, 9, 11, 13, 15, 17, 19].map((hour, i) => ({
      source: "google" as const,
      accountId: "acc",
      sourceEventId: `packed_${i}`,
      iCalUID: `packed_${i}@example`,
      title: `Block ${i}`,
      start: zonedLocalToUtc(2026, 12, 7, hour, 0, DEFAULT_TZ).toISOString(),
      end: zonedLocalToUtc(2026, 12, 7, hour + 2, 0, DEFAULT_TZ).toISOString(),
      timeZone: DEFAULT_TZ,
      isAllDay: false,
      attendees: [] as string[],
      status: "confirmed" as const,
      sequence: 0,
      lastModified: LIVE_NOW.toISOString(),
    }));
    const full = buildDailyBriefing({
      date: packedDay,
      events: blocks,
      conflicts: [],
      inbox: [],
      now: LIVE_NOW,
      lang: "en",
    });
    expect(full.restGaps).toEqual(["No free block today"]);
    expect(full.restGaps.join(" ")).not.toMatch(/Tomorrow/i);

    const de = buildDailyBriefing({
      date: packedDay,
      events: blocks,
      conflicts: [],
      inbox: [],
      now: LIVE_NOW,
      lang: "de",
    });
    expect(de.restGaps[0]).toMatch(/^(Frei |Kein freier Block)/);
  });

  it("other-day plans only list due emails, else inbox count", () => {
    const seed = generateSeed({ anchor: LIVE_NOW, fresh: true });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const inbox = buildInbox(LIVE_NOW);
    const tomorrow = zonedLocalToUtc(2026, 12, 8, 12, 0, DEFAULT_TZ);
    const briefing = buildDailyBriefing({
      date: tomorrow,
      events,
      conflicts: detectConflicts(events),
      inbox,
      now: LIVE_NOW,
      lang: "en",
      includeAllInbox: false,
    });
    // No Monday-due mail should dump the full inbox onto Tuesday.
    const hasInboxLine = briefing.topEmails.some((e) => /^Inbox: \d+ need you$/.test(e.summary));
    const hasDueMail = briefing.topEmails.some((e) => e.messageId && e.summary.includes("**"));
    expect(hasInboxLine || hasDueMail).toBe(true);
    if (hasInboxLine) {
      expect(briefing.topEmails).toHaveLength(1);
      expect(briefing.deadlines.length).toBe(0);
    }
  });

  it("DE briefing dates are localized (no Mon/Wed/Dec)", () => {
    const seed = generateSeed({ anchor: LIVE_NOW, fresh: true });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const friday = zonedLocalToUtc(2026, 12, 11, 12, 0, DEFAULT_TZ);
    const briefing = buildDailyBriefing({
      date: friday,
      events,
      conflicts: [],
      inbox: [],
      now: LIVE_NOW,
      lang: "de",
      includeAllInbox: false,
    });
    expect(briefing.scheduleSummary).not.toMatch(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun|Dec)\b/);
  });

  it("next-meeting brief skips self-only training and never lists Ava", () => {
    const seed = generateSeed({ anchor: LIVE_NOW, fresh: true });
    const events: BriefEvent[] = [...seed.googleEvents, ...seed.microsoftEvents].map((e) => ({
      sourceEventId: e.sourceEventId,
      title: e.title,
      start: e.start,
      end: e.end,
      isAllDay: e.isAllDay,
      status: e.status,
      attendees: e.attendees,
      organizer: e.organizer,
      location: e.location,
      onlineMeetingUrl: e.onlineMeetingUrl,
    }));

    const resolution = resolveNextMeeting(events, LIVE_NOW, DEFAULT_TZ, 7);
    expect(resolution.kind).toBe("found");
    if (resolution.kind !== "found") return;
    expect(resolution.event.title).toMatch(/Selection committee/i);
    expect(resolution.event.title).not.toMatch(/Training block/i);

    const text = formatNextMeetingBrief({
      resolution,
      emails: [],
      lang: "en",
      now: LIVE_NOW,
    });
    expect(text).not.toMatch(/with Ava/i);
    expect(text.toLowerCase()).not.toContain("ava lindgren");

    const deText = formatNextMeetingBrief({
      resolution,
      emails: [],
      lang: "de",
      now: LIVE_NOW,
    });
    expect(deText).not.toMatch(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun|Dec)\b/);

    const training: BriefEvent = {
      sourceEventId: "train",
      title: "Training block 15",
      start: zonedLocalToUtc(2026, 12, 7, 8, 0, DEFAULT_TZ).toISOString(),
      end: zonedLocalToUtc(2026, 12, 7, 10, 0, DEFAULT_TZ).toISOString(),
      attendees: ["ava@lindgren-sport.example"],
    };
    expect(formatAttendees(training)).toBe("Training (solo)");
    expect(formatAttendees(training)).not.toMatch(/Ava/i);

    const out = runNextMeetingBrief({
      userText: "Brief me for my next meeting",
      events,
      now: LIVE_NOW,
    });
    expect(out.text).toMatch(/Selection committee/i);
    expect(out.text).not.toMatch(/with Ava/i);
  });

  it("next-meeting DE day labels use German abbreviations", () => {
    const today = localDateInTz(LIVE_NOW, DEFAULT_TZ);
    const wed = addDaysToIsoDate(today, 2);
    const [y, m, d] = wed.split("-").map(Number);
    const event: BriefEvent = {
      sourceEventId: "sel",
      title: "Selection committee 15",
      start: zonedLocalToUtc(y!, m!, d!, 9, 0, DEFAULT_TZ).toISOString(),
      end: zonedLocalToUtc(y!, m!, d!, 10, 0, DEFAULT_TZ).toISOString(),
      attendees: ["office@federation-sport.example"],
      organizer: "office@federation-sport.example",
    };
    const text = formatNextMeetingBrief({
      resolution: {
        kind: "found",
        event,
        noneLeftToday: true,
        nextDayIsTomorrow: false,
      },
      emails: [],
      lang: "de",
      now: LIVE_NOW,
    });
    expect(text).toMatch(/Mi\.?|Mitt/);
    expect(text).not.toMatch(/\bWed\b/);
    expect(text).not.toMatch(/\bDec\b/);
  });

  // §7 — time-of-day awareness
  it("34: at 12:30 past training is Earlier, 12:00 deadline overdue", () => {
    const seed = generateSeed({ anchor: LIVE_NOW, fresh: true });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const inbox = buildInbox(LIVE_NOW);
    const noon = zonedLocalToUtc(2026, 12, 7, 12, 30, DEFAULT_TZ);
    const briefing = buildDailyBriefing({
      date: noon,
      events,
      conflicts: detectConflicts(events),
      inbox,
      now: noon,
      lang: "en",
      includeAllInbox: true,
    });

    // Upcoming list must not still show "07:00 Training…"
    const parts = briefing.scheduleSummary.split(/\s•\s/);
    const aheadParts = parts.filter((p) => !/^Earlier:/i.test(p));
    expect(aheadParts.join(" ")).not.toMatch(/07:00\s+Training/i);
    expect(briefing.scheduleSummary).toMatch(/Earlier:\s*Training block 15/i);

    const overdue = briefing.deadlines.filter((d) => /Nominierungsfragebogen/i.test(d));
    expect(overdue.length).toBeGreaterThan(0);
    expect(overdue[0]).toMatch(/overdue since 12:00/i);
  });

  it("35: at 19:00 left/tonight differs from urgent and shows Tomorrow", () => {
    const seed = generateSeed({ anchor: LIVE_NOW, fresh: true });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const inbox = buildInbox(LIVE_NOW);
    const evening = zonedLocalToUtc(2026, 12, 7, 19, 0, DEFAULT_TZ);

    expect(wantsAheadOnlyBriefing("anything left tonight?")).toBe(true);
    expect(wantsAheadOnlyBriefing("Was steht heute noch an?")).toBe(true);
    expect(wantsAheadOnlyBriefing("What's urgent today?")).toBe(false);

    const urgent = buildDailyBriefing({
      date: evening,
      events,
      conflicts: [],
      inbox,
      now: evening,
      lang: "en",
      includeAllInbox: true,
      aheadOnly: false,
    });
    const left = buildDailyBriefing({
      date: evening,
      events,
      conflicts: [],
      inbox,
      now: evening,
      lang: "en",
      includeAllInbox: true,
      aheadOnly: true,
    });
    const leftDe = buildDailyBriefing({
      date: evening,
      events,
      conflicts: [],
      inbox,
      now: evening,
      lang: "de",
      includeAllInbox: true,
      aheadOnly: true,
    });

    expect(urgent.scheduleSummary).toMatch(/Tomorrow:/i);
    expect(left.scheduleSummary).toMatch(/Tomorrow:/i);
    expect(left.scheduleSummary).not.toMatch(/Earlier:/i);
    expect(urgent.scheduleSummary).not.toBe(left.scheduleSummary);
    expect(leftDe.scheduleSummary).toMatch(/Morgen:/i);
    expect(leftDe.scheduleSummary).not.toMatch(/Früher:/i);
  });

  it("self-booked physio slot omits with-clause and uses Me + email About", () => {
    const start = zonedLocalToUtc(2026, 12, 7, 11, 0, DEFAULT_TZ).toISOString();
    const end = zonedLocalToUtc(2026, 12, 7, 11, 30, DEFAULT_TZ).toISOString();
    const event: BriefEvent = {
      sourceEventId: "physio_self",
      title: "Physio check-up mit Dr. Keller",
      start,
      end,
      attendees: ["juliazhuravleva.iselle@outlook.de"],
      organizer: "juliazhuravleva.iselle@outlook.de",
    };
    const selfHints = buildSelfHints({
      name: "Julia Zhuravleva",
      emails: ["juliazhuravleva.iselle@outlook.de", "iselle.test.julia@gmail.com"],
    });
    expect(isSelfBookedSlot(event, selfHints)).toBe(true);
    expect(formatAttendees(event, selfHints)).toBe("Me");

    const mailSummary =
      "Please arrive 10 minutes early for your physio check-up with Dr. Keller. Bring your training log. We will review load and mobility.";
    const text = formatNextMeetingBrief({
      resolution: {
        kind: "found",
        event,
        noneLeftToday: false,
        nextDayIsTomorrow: false,
      },
      emails: [
        {
          id: "m1",
          from: "reception@physio-keller.example",
          subject: "Physio check-up confirmation",
          receivedAt: "2026-12-06T10:00:00.000Z",
          summary: mailSummary,
        },
      ],
      lang: "en",
      now: LIVE_NOW,
      selfHints,
    });

    expect(text).toMatch(/Next up:.*Physio check-up/i);
    expect(text).not.toMatch(/with Julia/i);
    expect(text).not.toMatch(/with Juliazhuravleva/i);
    expect(text).toMatch(/\*\*Who\*\*[\s\S]*?- Me\b/);
    expect(text).toContain(aboutBlurbFromEmail(mailSummary)!);
    expect(text).not.toMatch(/No notes saved/i);
  });

  it("empty attendees is a self slot with no with-clause", () => {
    const event: BriefEvent = {
      sourceEventId: "hold",
      title: "Blocked for errands",
      start: zonedLocalToUtc(2026, 12, 7, 14, 0, DEFAULT_TZ).toISOString(),
      end: zonedLocalToUtc(2026, 12, 7, 15, 0, DEFAULT_TZ).toISOString(),
      attendees: [],
    };
    const selfHints = buildSelfHints({
      emails: ["juliazhuravleva.iselle@outlook.de"],
    });
    expect(isSelfBookedSlot(event, selfHints)).toBe(true);
    const text = formatNextMeetingBrief({
      resolution: {
        kind: "found",
        event,
        noneLeftToday: false,
        nextDayIsTomorrow: false,
      },
      emails: [],
      lang: "en",
      now: LIVE_NOW,
      selfHints,
    });
    expect(text).not.toMatch(/\bwith\b/i);
    expect(text).toMatch(/\*\*Who\*\*[\s\S]*?- Me\b/);
  });

  // §9 — next-meeting brief noise
  it("38: next-meeting brief uses Federation office and ranks Nominierung first", () => {
    const seed = generateSeed({ anchor: LIVE_NOW, fresh: true });
    const events: BriefEvent[] = [...seed.googleEvents, ...seed.microsoftEvents].map((e) => ({
      sourceEventId: e.sourceEventId,
      title: e.title,
      start: e.start,
      end: e.end,
      isAllDay: e.isAllDay,
      status: e.status,
      attendees: e.attendees,
      organizer: e.organizer,
      location: e.location,
      onlineMeetingUrl: e.onlineMeetingUrl,
    }));
    const briefings = buildInbox(LIVE_NOW).map((i) => ({
      messageId: i.messageId,
      from: i.from,
      subject: i.subject,
      summary: i.summary,
      receivedAt: i.receivedAt,
    }));

    const out = runNextMeetingBrief({
      userText: "Brief me for my next meeting",
      events,
      briefings,
      now: LIVE_NOW,
    });

    expect(out.text).not.toMatch(/with Office\b/i);
    expect(out.text).toMatch(/Federation office/i);
    expect(out.text).toMatch(/Nominierungsfragebogen/i);

    const emailSection = (out.text.split(/\*\*Emails\*\*/i)[1] ?? "").split(/\*\*[^*]+\*\*/)[0] ?? "";
    const emailLines = emailSection
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith("- "));
    expect(emailLines.length).toBeLessThanOrEqual(3);
    expect(emailLines[0]).toMatch(/Nominierungsfragebogen/i);
  });

  // §11 — conflict lines name both events
  it("43: Friday briefing conflict line contains both titles", () => {
    const seed = generateSeed({ anchor: LIVE_NOW, fresh: true });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const friday = zonedLocalToUtc(2026, 12, 11, 12, 0, DEFAULT_TZ);
    const briefing = buildDailyBriefing({
      date: friday,
      events,
      conflicts: detectConflicts(events),
      inbox: [],
      now: LIVE_NOW,
      lang: "en",
      includeAllInbox: false,
    });

    expect(briefing.conflicts.length).toBeGreaterThan(0);
    const note = briefing.conflicts.map((c) => c.note).join(" ");
    expect(note).toMatch(/Training block 17/i);
    expect(note).toMatch(/Squad logistics 16/i);
    expect(note).toMatch(/↔/);
  });
});
