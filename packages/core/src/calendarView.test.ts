import { describe, expect, it } from "vitest";
import { generateSeed } from "./seed/generate.ts";
import { toFullCalendarEvents, unifyCalendarEvents } from "./calendarView.ts";
import type { NormalizedEvent } from "./schemas.ts";

const anchor = new Date("2026-12-02T12:00:00.000Z");

describe("unifyCalendarEvents", () => {
  it("dedupes Lake Como camp (same iCalUID) to one display event", () => {
    const seed = generateSeed({ anchor });
    const unified = unifyCalendarEvents({
      googleEvents: seed.googleEvents,
      microsoftEvents: seed.microsoftEvents,
    });
    const camps = unified.filter((e) => e.iCalUID === "camp-como-2026@federation-sport.example");
    expect(camps).toHaveLength(1);
    expect(camps[0].source).toBe("google");
    expect(camps[0].linkedSourceEventIds).toContain("g_evt_manual_camp");
    expect(camps[0].linkedSourceEventIds).toContain("ms_evt_camp");
  });

  it("keeps unlinked events from both sources", () => {
    const google: NormalizedEvent[] = [
      {
        source: "google",
        accountId: "acc_google",
        sourceEventId: "g1",
        iCalUID: "only-g@test",
        title: "Physio",
        start: "2026-12-04T15:00:00.000Z",
        end: "2026-12-04T16:00:00.000Z",
        timeZone: "Europe/Berlin",
        isAllDay: false,
        attendees: [],
        status: "confirmed",
        sequence: 0,
        lastModified: "2026-12-01T00:00:00.000Z",
      },
    ];
    const microsoft: NormalizedEvent[] = [
      {
        source: "microsoft",
        accountId: "acc_microsoft",
        sourceEventId: "m1",
        iCalUID: "only-ms@test",
        title: "Squad",
        start: "2026-12-05T10:00:00.000Z",
        end: "2026-12-05T11:00:00.000Z",
        timeZone: "Europe/Berlin",
        isAllDay: false,
        attendees: [],
        status: "confirmed",
        sequence: 0,
        lastModified: "2026-12-01T00:00:00.000Z",
      },
    ];
    const unified = unifyCalendarEvents({ googleEvents: google, microsoftEvents: microsoft });
    expect(unified).toHaveLength(2);
  });

  it("marks conflicts on unified rows", () => {
    const seed = generateSeed({ anchor });
    const unified = unifyCalendarEvents({
      googleEvents: seed.googleEvents,
      microsoftEvents: seed.microsoftEvents,
    });
    expect(unified.some((e) => e.conflict)).toBe(true);
  });

  it("toFullCalendarEvents respects source toggles", () => {
    const seed = generateSeed({ anchor });
    const unified = unifyCalendarEvents({
      googleEvents: seed.googleEvents,
      microsoftEvents: seed.microsoftEvents,
    });
    const onlyG = toFullCalendarEvents(unified, { showGoogle: true, showMicrosoft: false });
    expect(onlyG.every((e) => e.extendedProps.source !== "microsoft")).toBe(true);
  });
});
