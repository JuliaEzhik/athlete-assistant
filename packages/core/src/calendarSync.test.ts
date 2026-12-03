import { describe, expect, it } from "vitest";
import {
  applyMicrosoftChange,
  detectConflicts,
  emptySyncState,
  findGoogleDedupeCandidate,
  normalizeTitle,
  rescheduleNote,
  syncMicrosoftDelta,
  titlesSimilar,
  type CalendarSyncState,
} from "./calendarSync.ts";
import { generateSeed } from "./seed/generate.ts";
import type { NormalizedEvent } from "./schemas.ts";

const anchor = new Date("2026-12-02T12:00:00.000Z");

function msEvent(partial: Partial<NormalizedEvent> & Pick<NormalizedEvent, "sourceEventId" | "title" | "start" | "end">): NormalizedEvent {
  return {
    source: "microsoft",
    accountId: "acc_microsoft",
    iCalUID: `${partial.sourceEventId}@test.example`,
    timeZone: "Europe/Berlin",
    isAllDay: false,
    attendees: ["ava.lindgren@federation-sport.example"],
    status: "confirmed",
    sequence: 0,
    lastModified: "2026-12-01T10:00:00.000Z",
    ...partial,
  };
}

function gEvent(partial: Partial<NormalizedEvent> & Pick<NormalizedEvent, "sourceEventId" | "title" | "start" | "end">): NormalizedEvent {
  return {
    source: "google",
    accountId: "acc_google",
    iCalUID: `${partial.sourceEventId}@test.example`,
    timeZone: "Europe/Berlin",
    isAllDay: false,
    attendees: ["ava@lindgren-sport.example"],
    status: "confirmed",
    sequence: 0,
    lastModified: "2026-12-01T10:00:00.000Z",
    ...partial,
  };
}

describe("title / time helpers", () => {
  it("normalizes titles", () => {
    expect(normalizeTitle("  Training Camp — Lake Como! ")).toBe("training camp lake como");
  });

  it("detects similar titles", () => {
    expect(titlesSimilar("Training camp — Lake Como", "Training camp Lake Como")).toBe(true);
    expect(titlesSimilar("Physio", "ApexWear call")).toBe(false);
  });
});

describe("dedupe: manual Google copy", () => {
  it("links by iCalUID without creating a duplicate (seed camp)", () => {
    const seed = generateSeed({ anchor });
    const ms = seed.microsoftEvents.find((e) => e.sourceEventId === "ms_evt_camp")!;
    const google = seed.googleEvents.find((e) => e.sourceEventId === "g_evt_manual_camp")!;
    expect(ms.iCalUID).toBe(google.iCalUID);

    const state: CalendarSyncState = {
      googleEvents: [google],
      microsoftEvents: [],
      links: [],
    };
    const result = applyMicrosoftChange(state, { event: ms });
    expect(result.ops.some((o) => o.type === "create_google_event")).toBe(false);
    expect(result.ops.some((o) => o.type === "upsert_link")).toBe(true);
    const link = result.state.links[0];
    expect(link.createdBy).toBe("manual");
    expect(link.googleEventId).toBe("g_evt_manual_camp");
    expect(result.state.googleEvents).toHaveLength(1);
  });

  it("dedupes by start/end ±5 min + similar title when iCalUID differs", () => {
    const ms = msEvent({
      sourceEventId: "ms_fuzzy",
      iCalUID: "fuzzy-ms@test",
      title: "Squad Meeting Weekly",
      start: "2026-12-05T14:00:00.000Z",
      end: "2026-12-05T15:00:00.000Z",
    });
    const google = gEvent({
      sourceEventId: "g_fuzzy",
      iCalUID: "fuzzy-g@test",
      title: "Squad meeting weekly",
      start: "2026-12-05T14:03:00.000Z",
      end: "2026-12-05T15:02:00.000Z",
    });
    expect(findGoogleDedupeCandidate([google], ms)?.sourceEventId).toBe("g_fuzzy");
    const result = applyMicrosoftChange(
      { googleEvents: [google], microsoftEvents: [], links: [] },
      { event: ms },
    );
    expect(result.ops.find((o) => o.type === "upsert_link")).toMatchObject({
      type: "upsert_link",
      link: expect.objectContaining({ createdBy: "manual" }),
    });
  });
});

describe("create mirror when no Google match", () => {
  it("creates Google event + sync link", () => {
    const ms = msEvent({
      sourceEventId: "ms_new",
      title: "Nutrition workshop",
      start: "2026-12-10T13:00:00.000Z",
      end: "2026-12-10T14:00:00.000Z",
    });
    const result = applyMicrosoftChange(emptySyncState(), { event: ms });
    expect(result.ops.map((o) => o.type)).toEqual(["create_google_event", "upsert_link"]);
    expect(result.state.googleEvents).toHaveLength(1);
    expect(result.state.links[0].createdBy).toBe("sync");
  });

  it("proposes instead of creating when autoMirror is false", () => {
    const ms = msEvent({
      sourceEventId: "ms_ask",
      title: "Ask first",
      start: "2026-12-10T13:00:00.000Z",
      end: "2026-12-10T14:00:00.000Z",
    });
    const result = applyMicrosoftChange(emptySyncState(), { event: ms }, { autoMirror: false });
    expect(result.ops[0]?.type).toBe("propose_create_google_event");
    expect(result.state.googleEvents).toHaveLength(0);
  });
});

describe("reschedule", () => {
  it("updates Google and writes moved-from note", () => {
    const ms0 = msEvent({
      sourceEventId: "ms_evt_squad",
      iCalUID: "squad@test",
      title: "Squad meeting",
      start: "2026-12-05T14:00:00.000Z",
      end: "2026-12-05T15:00:00.000Z",
      sequence: 0,
    });
    let state = emptySyncState();
    state = applyMicrosoftChange(state, { event: ms0 }).state;

    const ms1 = {
      ...ms0,
      start: "2026-12-05T15:30:00.000Z",
      end: "2026-12-05T16:30:00.000Z",
      sequence: 1,
      lastModified: "2026-12-02T08:00:00.000Z",
    };
    const result = applyMicrosoftChange(state, { event: ms1 });
    const update = result.ops.find((o) => o.type === "update_google_event");
    expect(update).toMatchObject({
      type: "update_google_event",
      rescheduleNote: rescheduleNote(ms0.start, ms1.start),
    });
    expect(result.state.googleEvents[0].start).toBe(ms1.start);
  });
});

describe("cancellation", () => {
  it("cancels Google mirror and marks link cancelled (default)", () => {
    const ms = msEvent({
      sourceEventId: "ms_ado",
      title: "Anti-doping education",
      start: "2026-12-03T10:00:00.000Z",
      end: "2026-12-03T11:30:00.000Z",
    });
    let state = applyMicrosoftChange(emptySyncState(), { event: ms }).state;
    const cancelled = { ...ms, status: "cancelled" as const, sequence: 2, lastModified: "2026-12-02T16:00:00.000Z" };
    const result = applyMicrosoftChange(state, { event: cancelled });
    expect(result.ops.some((o) => o.type === "cancel_google_event")).toBe(true);
    expect(result.state.links[0].syncState).toBe("cancelled");
    expect(result.state.googleEvents[0].status).toBe("cancelled");
  });

  it("supports delete mode", () => {
    const ms = msEvent({
      sourceEventId: "ms_del",
      title: "Temp",
      start: "2026-12-03T10:00:00.000Z",
      end: "2026-12-03T11:00:00.000Z",
    });
    let state = applyMicrosoftChange(emptySyncState(), { event: ms }).state;
    const result = applyMicrosoftChange(
      state,
      { event: { ...ms, status: "cancelled", sequence: 1 } },
      { cancelMode: "delete" },
    );
    expect(result.ops.some((o) => o.type === "delete_google_event")).toBe(true);
    expect(result.state.googleEvents).toHaveLength(0);
  });
});

describe("idempotency", () => {
  it("re-running the same change is a no-op", () => {
    const ms = msEvent({
      sourceEventId: "ms_once",
      title: "Once",
      start: "2026-12-08T09:00:00.000Z",
      end: "2026-12-08T10:00:00.000Z",
    });
    const first = applyMicrosoftChange(emptySyncState(), { event: ms });
    const second = applyMicrosoftChange(first.state, { event: ms });
    expect(first.applied).toBe(true);
    expect(second.applied).toBe(false);
    expect(second.ops).toHaveLength(0);
    expect(second.state.googleEvents).toHaveLength(1);
  });
});

describe("conflicts", () => {
  it("flags overlaps across both calendars from seed", () => {
    const seed = generateSeed({ anchor });
    const conflicts = detectConflicts([...seed.googleEvents, ...seed.microsoftEvents]);
    expect(conflicts.length).toBeGreaterThan(0);
    const ids = new Set(conflicts.flatMap((c) => [c.eventIdA, c.eventIdB]));
    // physio / apex / federation medical are tagged conflict in seed
    expect(
      [...ids].some((id) => id.includes("physio") || id.includes("sponsor") || id.includes("medical")),
    ).toBe(true);
  });

  it("does not treat linked same-iCalUID pair as a conflict", () => {
    const seed = generateSeed({ anchor });
    const g = seed.googleEvents.find((e) => e.sourceEventId === "g_evt_manual_camp")!;
    const m = seed.microsoftEvents.find((e) => e.sourceEventId === "ms_evt_camp")!;
    const conflicts = detectConflicts([g, m]);
    expect(conflicts).toHaveLength(0);
  });

  it("ignores all-day markers against timed events", () => {
    const timed = gEvent({
      sourceEventId: "g_timed",
      title: "Training",
      start: "2026-12-03T08:00:00.000Z",
      end: "2026-12-03T10:00:00.000Z",
    });
    const allDay = msEvent({
      sourceEventId: "ms_day",
      title: "Travel day",
      start: "2026-12-03T00:00:00.000Z",
      end: "2026-12-04T00:00:00.000Z",
      isAllDay: true,
    });
    expect(detectConflicts([timed, allDay])).toHaveLength(0);
  });

  it("dedupes linked twins colliding with the same third event", () => {
    const campG = gEvent({
      sourceEventId: "g_camp",
      iCalUID: "camp@example",
      title: "Camp",
      start: "2026-12-10T08:00:00.000Z",
      end: "2026-12-10T16:00:00.000Z",
    });
    const campMs = msEvent({
      sourceEventId: "ms_camp",
      iCalUID: "camp@example",
      title: "Camp",
      start: "2026-12-10T08:00:00.000Z",
      end: "2026-12-10T16:00:00.000Z",
    });
    const training = gEvent({
      sourceEventId: "g_train",
      title: "Training",
      start: "2026-12-10T10:00:00.000Z",
      end: "2026-12-10T12:00:00.000Z",
    });
    expect(detectConflicts([campG, campMs, training])).toHaveLength(1);
  });
});

describe("edge cases", () => {
  it("all-day events sync", () => {
    const ms = msEvent({
      sourceEventId: "ms_allday",
      title: "Travel day",
      start: "2026-12-12T00:00:00.000Z",
      end: "2026-12-13T00:00:00.000Z",
      isAllDay: true,
    });
    const result = applyMicrosoftChange(emptySyncState(), { event: ms });
    expect(result.state.googleEvents[0].isAllDay).toBe(true);
  });

  it("links recurring instances separately via originalStartTime", () => {
    const base = msEvent({
      sourceEventId: "ms_recur",
      iCalUID: "recur@test",
      title: "Weekly check-in",
      start: "2026-12-01T09:00:00.000Z",
      end: "2026-12-01T09:30:00.000Z",
    });
    const inst1 = { ...base, start: "2026-12-01T09:00:00.000Z", end: "2026-12-01T09:30:00.000Z" };
    const inst2 = {
      ...base,
      start: "2026-12-08T09:00:00.000Z",
      end: "2026-12-08T09:30:00.000Z",
      lastModified: "2026-12-02T09:00:00.000Z",
    };
    let state = emptySyncState();
    state = applyMicrosoftChange(state, {
      event: inst1,
      originalStartTime: "2026-12-01T09:00:00.000Z",
    }).state;
    state = applyMicrosoftChange(state, {
      event: inst2,
      originalStartTime: "2026-12-08T09:00:00.000Z",
    }).state;
    expect(state.links).toHaveLength(2);
    expect(state.googleEvents).toHaveLength(2);
  });

  it("attendee-only changes do not rewrite Google times", () => {
    const ms = msEvent({
      sourceEventId: "ms_att",
      title: "Briefing",
      start: "2026-12-09T11:00:00.000Z",
      end: "2026-12-09T11:30:00.000Z",
      attendees: ["a@test"],
    });
    let state = applyMicrosoftChange(emptySyncState(), { event: ms }).state;
    const withAttendee = {
      ...ms,
      attendees: ["a@test", "b@test"],
      lastModified: "2026-12-02T12:00:00.000Z",
    };
    const result = applyMicrosoftChange(state, { event: withAttendee });
    expect(result.ops.some((o) => o.type === "update_google_event")).toBe(false);
    expect(result.applied).toBe(true);
  });

  it("deleted-then-recreated revives the Google mirror", () => {
    const ms = msEvent({
      sourceEventId: "ms_recreate",
      title: "Lab test",
      start: "2026-12-11T08:00:00.000Z",
      end: "2026-12-11T09:00:00.000Z",
    });
    let state = applyMicrosoftChange(emptySyncState(), { event: ms }).state;
    state = applyMicrosoftChange(state, { event: { ...ms, status: "cancelled", sequence: 1 } }).state;
    expect(state.links[0].syncState).toBe("cancelled");
    const recreated = {
      ...ms,
      sequence: 0,
      lastModified: "2026-12-02T18:00:00.000Z",
      iCalUID: "ms_recreate_v2@test",
    };
    const result = applyMicrosoftChange(state, { event: recreated });
    expect(result.applied).toBe(true);
    expect(result.state.links[0].syncState).toBe("linked");
    expect(result.state.googleEvents[0].status).toBe("confirmed");
    expect(result.state.googleEvents[0].iCalUID).toBe("ms_recreate_v2@test");
  });

  it("same title same time with different iCalUID is a real double-booking conflict", () => {
    const a = gEvent({
      sourceEventId: "g1",
      iCalUID: "a@test",
      title: "Training",
      start: "2026-12-04T07:00:00.000Z",
      end: "2026-12-04T09:00:00.000Z",
    });
    const b = msEvent({
      sourceEventId: "m1",
      iCalUID: "b@test",
      title: "Training",
      start: "2026-12-04T07:00:00.000Z",
      end: "2026-12-04T09:00:00.000Z",
    });
    expect(detectConflicts([a, b])).toHaveLength(1);
  });

  it("does not overwrite a hand-edited Google event; flags conflict", () => {
    const ms = msEvent({
      sourceEventId: "ms_hand",
      title: "Coach 1:1",
      start: "2026-12-06T10:00:00.000Z",
      end: "2026-12-06T11:00:00.000Z",
    });
    let state = applyMicrosoftChange(emptySyncState(), { event: ms }).state;
    // User edits Google copy
    state = {
      ...state,
      googleEvents: state.googleEvents.map((g) => ({
        ...g,
        start: "2026-12-06T10:30:00.000Z",
        end: "2026-12-06T11:30:00.000Z",
        title: "Coach 1:1 (moved by Ava)",
      })),
    };
    const msUpdate = {
      ...ms,
      start: "2026-12-06T12:00:00.000Z",
      end: "2026-12-06T13:00:00.000Z",
      sequence: 1,
      lastModified: "2026-12-02T20:00:00.000Z",
    };
    const result = applyMicrosoftChange(state, { event: msUpdate });
    expect(result.ops.some((o) => o.type === "flag_google_local_edit")).toBe(true);
    expect(result.ops.some((o) => o.type === "update_google_event")).toBe(false);
    expect(result.state.links[0].syncState).toBe("conflict");
    // Google keeps Ava's edit
    expect(result.state.googleEvents[0].start).toBe("2026-12-06T10:30:00.000Z");
  });

  it("DST / timezone: preserves MS instants when mirroring", () => {
    const ms = msEvent({
      sourceEventId: "ms_dst",
      title: "Spring squad",
      start: "2026-03-29T09:00:00.000Z",
      end: "2026-03-29T10:00:00.000Z",
      timeZone: "Europe/Berlin",
    });
    const result = applyMicrosoftChange(emptySyncState(), { event: ms });
    expect(result.state.googleEvents[0].start).toBe(ms.start);
    expect(result.state.googleEvents[0].timeZone).toBe("Europe/Berlin");
  });
});

describe("syncMicrosoftDelta batch + seed smoke", () => {
  it("mirrors new MS events from seed that are not already on Google", () => {
    const seed = generateSeed({ anchor });
    const state: CalendarSyncState = {
      googleEvents: [...seed.googleEvents],
      microsoftEvents: [],
      links: [],
    };
    // Only feed MS events that aren't the manual-copy camp (already on Google)
    const changes = seed.microsoftEvents
      .filter((e) => e.status === "confirmed")
      .slice(0, 5)
      .map((event) => ({ event }));
    const result = syncMicrosoftDelta(state, changes);
    expect(result.applied).toBe(true);
    // Camp should link manual; others may create
    const campChange = seed.microsoftEvents.find((e) => e.sourceEventId === "ms_evt_camp")!;
    const campResult = applyMicrosoftChange(
      { googleEvents: seed.googleEvents, microsoftEvents: [], links: [] },
      { event: campChange },
    );
    expect(campResult.state.links[0].createdBy).toBe("manual");
  });

  it("batch is idempotent", () => {
    const seed = generateSeed({ anchor });
    const changes = seed.microsoftEvents.slice(0, 3).map((event) => ({ event }));
    const first = syncMicrosoftDelta(emptySyncState(), changes);
    const second = syncMicrosoftDelta(first.state, changes);
    expect(second.applied).toBe(false);
    expect(second.ops).toHaveLength(0);
  });
});

describe("reschedule note wording", () => {
  it("matches demo copy style", () => {
    // Displayed in Europe/Berlin (UTC+1 in December)
    expect(rescheduleNote("2026-12-05T14:00:00.000Z", "2026-12-05T15:30:00.000Z")).toBe(
      "moved from 15:00 to 16:30",
    );
  });
});
