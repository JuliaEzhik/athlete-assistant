import { describe, expect, it } from "vitest";
import {
  isBriefingDayFollowUp,
  parseBriefingDateArg,
  resolveBriefingFollowUp,
  resolveRelativeDay,
  resolveRelativeDayFollowUp,
  wasBriefingContext,
} from "./briefingFollowUp.ts";

const NOW = new Date("2026-12-03T11:00:00.000Z"); // Thu 12:00 Berlin
const TODAY = "2026-12-03";
const TOMORROW = "2026-12-04";
const DAY_AFTER = "2026-12-05";

describe("briefing follow-up from chat history", () => {
  it("parses 5th of december and dotted dates", () => {
    expect(parseBriefingDateArg("and for 5th of december", NOW)).toBe("2026-12-05");
    expect(parseBriefingDateArg("what about December 5?", NOW)).toBe("2026-12-05");
    expect(parseBriefingDateArg("for 5.12", NOW)).toBe("2026-12-05");
    expect(parseBriefingDateArg("tomorrow", NOW)).toBe("tomorrow");
  });

  it("detects day follow-ups", () => {
    expect(isBriefingDayFollowUp("and for 5th of december", NOW)).toBe(true);
    expect(isBriefingDayFollowUp("what about monday", NOW)).toBe(true);
    expect(isBriefingDayFollowUp("remind me tomorrow", NOW)).toBe(false);
  });

  it("continues briefing when prior assistant reply was a day plan", () => {
    const recent = [
      { role: "user", text: "what i have tomorrow" },
      {
        role: "assistant",
        text: "Tomorrow · Thu 4 Dec\n\nSchedule\n• 09:00 Physio\n\nProtect\n• 11:00–13:00",
      },
    ];
    expect(wasBriefingContext(recent)).toBe(true);
    const route = resolveBriefingFollowUp("and for 5th of december", recent, NOW);
    expect(route).toEqual({ tool: "daily_briefing", args: { date: "2026-12-05" } });
  });

  it("does not continue when there was no briefing", () => {
    const recent = [
      { role: "user", text: "hi" },
      { role: "assistant", text: "Iselle here\n\nI can help with\n• Brief today" },
    ];
    expect(resolveBriefingFollowUp("and for 5th of december", recent, NOW)).toBeNull();
  });

  it("does not treat move/reschedule asks as briefing follow-ups", () => {
    const recent = [
      { role: "user", text: "what's on tomorrow" },
      {
        role: "assistant",
        text: "Tomorrow · Thu 4 Dec\n\nSchedule\n• 09:00 Physio",
      },
    ];
    expect(isBriefingDayFollowUp("can we move the sponsor call to Monday?", NOW)).toBe(false);
    expect(
      resolveBriefingFollowUp("can we move the sponsor call to Monday?", recent, NOW),
    ).toBeNull();
  });
});

describe("resolveRelativeDay (general offline dates)", () => {
  it("counts day after/before from lastDate", () => {
    expect(resolveRelativeDay("and day after", NOW, TOMORROW)?.args).toEqual({
      date: DAY_AFTER,
    });
    expect(resolveRelativeDay("und am Tag danach", NOW, TOMORROW)?.args).toEqual({
      date: DAY_AFTER,
    });
    expect(resolveRelativeDay("and the day before", NOW, TOMORROW)?.args).toEqual({
      date: TODAY,
    });
    expect(resolveRelativeDay("und der Tag davor", NOW, TOMORROW)?.args).toEqual({
      date: TODAY,
    });
  });

  it("counts absolute relatives from today", () => {
    expect(resolveRelativeDay("übermorgen", NOW, TOMORROW)?.args).toEqual({ date: DAY_AFTER });
    expect(resolveRelativeDay("in 2 days", NOW, TOMORROW)?.args).toEqual({ date: DAY_AFTER });
    expect(resolveRelativeDay("in zwei Tagen", NOW, TOMORROW)?.args).toEqual({ date: DAY_AFTER });
    expect(resolveRelativeDay("in 1 week", NOW, TOMORROW)?.args).toEqual({
      date: "2026-12-10",
    });
    expect(resolveRelativeDay("in einer Woche", NOW, TOMORROW)?.args).toEqual({
      date: "2026-12-10",
    });
    expect(resolveRelativeDay("vorgestern", NOW, TOMORROW)?.args).toEqual({
      date: "2026-12-01",
    });
    expect(resolveRelativeDay("next Monday", NOW, TOMORROW)?.args).toEqual({
      date: "2026-12-07",
    });
    expect(resolveRelativeDay("nächsten Montag", NOW, TOMORROW)?.args).toEqual({
      date: "2026-12-07",
    });
    expect(resolveRelativeDay("what about Friday then", NOW, TOMORROW)?.args).toEqual({
      date: "2026-12-04",
    });
  });

  it("infers lastDate from prior briefing heading when focus is empty", () => {
    const recent = [
      { role: "user", text: "what's on tomorrow" },
      {
        role: "assistant",
        text: "Tomorrow · Fri 4 Dec\n\nSchedule\n• 09:00 Physio",
      },
    ];
    expect(resolveRelativeDayFollowUp("and day after", recent, undefined, NOW)?.args).toEqual({
      date: DAY_AFTER,
    });
  });
});
