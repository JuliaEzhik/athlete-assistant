/**
 * Unit tests for extractTemporalSlots — held-out phrasings from
 * cursor_improve_from_testing_v3.md §3 (not embedded as production regexes).
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_TZ } from "../time.ts";
import {
  briefingDateFromSlots,
  extractTemporalSlots,
} from "./extractTemporalSlots.ts";
import {
  regexRouteIntent,
  wantsAvailabilityCheck,
  wantsDailyBriefing,
  wantsDurationSlotSearch,
} from "./regexFallback.ts";

/** Mon 7 Dec 2026 07:45 Berlin */
const NOW = new Date("2026-12-07T06:45:00.000Z");

describe("extractTemporalSlots", () => {
  it("weekdays with next / this / possessives / compounds", () => {
    expect(extractTemporalSlots("anything on Thursday?", NOW, DEFAULT_TZ).dayIso).toBe(
      "2026-12-10",
    );
    expect(extractTemporalSlots("Was ist nächsten Dienstag?", NOW, DEFAULT_TZ).dayIso).toBe(
      "2026-12-08",
    );
    expect(extractTemporalSlots("how packed is my Friday?", NOW, DEFAULT_TZ).dayIso).toBe(
      "2026-12-11",
    );
    expect(extractTemporalSlots("friday's squad", NOW, DEFAULT_TZ).dayIso).toBe("2026-12-11");
    expect(extractTemporalSlots("Freitags Training", NOW, DEFAULT_TZ).dayIso).toBe("2026-12-11");
    const don = extractTemporalSlots("Donnerstagvormittag", NOW, DEFAULT_TZ);
    expect(don.dayIso).toBe("2026-12-10");
    expect(don.daypart).toBe("morning");
  });

  it("relative days and dates", () => {
    expect(extractTemporalSlots("today", NOW, DEFAULT_TZ).dayIso).toBe("2026-12-07");
    expect(extractTemporalSlots("heute", NOW, DEFAULT_TZ).dayIso).toBe("2026-12-07");
    expect(extractTemporalSlots("tomorrow afternoon", NOW, DEFAULT_TZ).dayIso).toBe(
      "2026-12-08",
    );
    expect(extractTemporalSlots("morgen früh", NOW, DEFAULT_TZ).daypart).toBe("morning");
    expect(extractTemporalSlots("übermorgen", NOW, DEFAULT_TZ).dayIso).toBe("2026-12-09");
    expect(extractTemporalSlots("24. Dezember", NOW, DEFAULT_TZ).dayIso).toBe("2026-12-24");
    expect(extractTemporalSlots("Dec 24", NOW, DEFAULT_TZ).dayIso).toBe("2026-12-24");
  });

  it("ranges week / weekend / next_week", () => {
    expect(extractTemporalSlots("Wie sieht meine Woche aus?", NOW, DEFAULT_TZ).range).toBe(
      "week",
    );
    expect(extractTemporalSlots("Und am Wochenende?", NOW, DEFAULT_TZ).range).toBe("weekend");
    expect(extractTemporalSlots("next week", NOW, DEFAULT_TZ).range).toBe("next_week");
  });

  it("dayparts and times", () => {
    expect(extractTemporalSlots("tomorrow afternoon", NOW, DEFAULT_TZ).daypart).toBe(
      "afternoon",
    );
    expect(extractTemporalSlots("nachmittag", NOW, DEFAULT_TZ).daypart).toBe("afternoon");
    expect(extractTemporalSlots("tonight", NOW, DEFAULT_TZ).daypart).toBe("evening");
    expect(extractTemporalSlots("is Thursday at 4pm open?", NOW, DEFAULT_TZ).time).toBe(
      "16:00",
    );
    expect(extractTemporalSlots("um 15 Uhr", NOW, DEFAULT_TZ).time).toBe("15:00");
    expect(extractTemporalSlots("um drei", NOW, DEFAULT_TZ).time).toBe("15:00");
    expect(extractTemporalSlots("16:00", NOW, DEFAULT_TZ).time).toBe("16:00");
  });

  it("durations and relative", () => {
    expect(extractTemporalSlots("1 hour", NOW, DEFAULT_TZ).durationMin).toBe(60);
    expect(extractTemporalSlots("2h session", NOW, DEFAULT_TZ).durationMin).toBe(120);
    expect(extractTemporalSlots("30-minütig", NOW, DEFAULT_TZ).durationMin).toBe(30);
    expect(extractTemporalSlots("eine Stunde", NOW, DEFAULT_TZ).durationMin).toBe(60);
    expect(extractTemporalSlots("in 2 Stunden", NOW, DEFAULT_TZ).relative).toBe("in 2h");
  });
});

describe("§3 routing via temporal slots", () => {
  it("day / week / weekend briefing", () => {
    const cases: Array<[string, string]> = [
      ["anything on Thursday?", "2026-12-10"],
      ["Was ist nächsten Dienstag?", "2026-12-08"],
      ["how packed is my Friday?", "2026-12-11"],
      ["what's happening tomorrow afternoon?", "2026-12-08"],
      ["give me a quick rundown of today", "2026-12-07"],
      ["Wie sieht meine Woche aus?", "week"],
      ["Was muss ich morgen früh wissen?", "2026-12-08"],
    ];
    for (const [text, wantDate] of cases) {
      expect(wantsDailyBriefing(text, NOW), text).toBe(true);
      const route = regexRouteIntent(text, { now: NOW });
      expect(route.tool, text).toBe("daily_briefing");
      expect(String(route.args.date), text).toBe(wantDate);
    }
  });

  it("free + time → availability; free + duration → slots", () => {
    expect(wantsAvailabilityCheck("is Thursday at 4pm open?", NOW)).toBe(true);
    expect(regexRouteIntent("is Thursday at 4pm open?", { now: NOW }).tool).toBe(
      "check_attendee_availability",
    );
    expect(regexRouteIntent("Hab ich Donnerstag um drei Zeit?", { now: NOW }).tool).toBe(
      "check_attendee_availability",
    );

    expect(wantsDurationSlotSearch("can I fit a 2 hour session in on Friday?", NOW)).toBe(
      true,
    );
    expect(
      regexRouteIntent("can I fit a 2 hour session in on Friday?", { now: NOW }).tool,
    ).toBe("find_free_slots");
    expect(regexRouteIntent("do I have a free hour on Wednesday?", { now: NOW }).tool).toBe(
      "find_free_slots",
    );
  });

  it("conflicts + daypart filter args", () => {
    const route = regexRouteIntent("what's double-booked on Wednesday afternoon?", {
      now: NOW,
    });
    expect(route.tool).toBe("list_conflicts");
    expect(route.args.day).toBe("2026-12-09");
    expect(route.args.partOfDay).toBe("afternoon");
  });

  it("briefingDateFromSlots maps ranges", () => {
    expect(
      briefingDateFromSlots(extractTemporalSlots("this weekend", NOW, DEFAULT_TZ)),
    ).toBe("weekend");
    expect(
      briefingDateFromSlots(extractTemporalSlots("my week", NOW, DEFAULT_TZ)),
    ).toBe("week");
  });
});
