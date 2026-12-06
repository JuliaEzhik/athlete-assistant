import { describe, expect, it } from "vitest";
import { runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState } from "./conversationState.ts";
import {
  findFreeSlots,
  findOverlappingEvent,
  snapUpToQuarterHour,
} from "./scheduleMeeting.ts";
import { formatTimeInTz, zonedLocalToUtc } from "./time.ts";
import type { NormalizedEvent } from "../schemas.ts";

/** Fri 4 Dec 2026 13:50 Europe/Berlin */
const NOW = new Date("2026-12-04T12:50:00.000Z");

function evt(
  id: string,
  title: string,
  startH: number,
  startM: number,
  endH: number,
  endM: number,
  day = 4,
): NormalizedEvent {
  return {
    source: "google",
    accountId: "g",
    sourceEventId: id,
    iCalUID: `${id}@chief`,
    title,
    start: zonedLocalToUtc(2026, 12, day, startH, startM).toISOString(),
    end: zonedLocalToUtc(2026, 12, day, endH, endM).toISOString(),
    timeZone: "Europe/Berlin",
    isAllDay: false,
    attendees: [],
    status: "confirmed",
  };
}

const SEED_EVENTS = [
  evt("morning", "Morning block", 9, 0, 10, 0),
  evt("two_pm", "Existing call", 14, 0, 15, 0),
];

function ctx(extra: NormalizedEvent[] = []) {
  return {
    messages: [] as never[],
    events: [...SEED_EVENTS, ...extra],
    conflicts: [],
    now: NOW,
    timeZone: "Europe/Berlin" as const,
  };
}

describe("slots after now + conflicts", () => {
  it("snaps up to the next quarter hour", () => {
    const floor = NOW.getTime() + 15 * 60_000; // 14:05
    const snapped = snapUpToQuarterHour(floor);
    expect(formatTimeInTz(new Date(snapped).toISOString())).toBe("14:15");
  });

  it("a) schedule today never offers past 09:00; first slot after now", () => {
    for (const text of ["Schedule a meeting today", "Termin für heute"]) {
      const out = runAssistantTurnSync(text, ctx());
      expect(out.viaAgent).toBe("scheduler");
      const slots = out.meetingDraft?.offeredSlots ?? [];
      expect(slots.length).toBeGreaterThan(0);
      for (const s of slots) {
        const [hh, mm] = s.split(":").map(Number);
        const mins = hh! * 60 + mm!;
        expect(mins, `${text} slot ${s}`).toBeGreaterThanOrEqual(14 * 60);
      }
      expect(slots).not.toContain("09:00");
      // Snapped — not 13:50
      expect(slots[0]).not.toBe("13:50");
    }
  });

  it("b) morning-only at 13:50 yields no morning slots", () => {
    const slots = findFreeSlots({
      events: SEED_EVENTS,
      now: NOW,
      durationMinutes: 30,
      partOfDay: "morning",
      targetDateIso: "2026-12-04",
      count: 5,
    });
    expect(slots).toHaveLength(0);
  });

  it("c) past date explained + future slots", () => {
    const out = runAssistantTurnSync("schedule a meeting yesterday afternoon", ctx());
    expect(out.message.text.toLowerCase()).toMatch(/already passed|schon vorbei|passed/);
    const slots = out.meetingDraft?.offeredSlots ?? [];
    for (const s of slots) {
      // Must be future relative to now on a non-past day
      expect(s).not.toBe("09:00");
    }
  });

  it("d) today at 2 / um 14 Uhr → clash question", () => {
    for (const text of [
      "Schedule a meeting today at 2",
      "heute um 14 Uhr Meeting planen",
    ]) {
      const out = runAssistantTurnSync(text, ctx());
      expect(out.meetingDraft?.step).toBe("conflict");
      expect(out.meetingDraft?.conflictEventId).toBe("two_pm");
      expect(out.message.text).toMatch(/Clash|Konflikt/);
      expect(out.message.text).toMatch(/Existing call|14:00/);
      expect(out.actionCards).toHaveLength(0);
      expect(out.message.clarifyOptions?.map((o) => o.value)).toEqual(
        expect.arrayContaining([
          "cancel_existing",
          "choose_another_time",
          "keep_both",
        ]),
      );
    }
  });

  it("e) choose another time → free slots after now", () => {
    const start = runAssistantTurnSync("Schedule a meeting today at 2", ctx());
    const focus = nextConversationState(undefined, start);
    const out = runAssistantTurnSync("choose_another_time", ctx(), { focus });
    expect(out.meetingDraft?.step).toBe("time");
    expect(out.meetingDraft?.start).toBeUndefined();
    const slots = out.meetingDraft?.offeredSlots ?? [];
    expect(slots.length).toBeGreaterThan(0);
    expect(slots.some((s) => {
      const [hh, mm] = s.split(":").map(Number);
      return hh! * 60 + mm! >= 15 * 60;
    })).toBe(true);
    for (const s of slots) {
      const [hh] = s.split(":").map(Number);
      expect(hh!).toBeGreaterThanOrEqual(14);
    }
  });

  it("f) keep both → create_event for 14:00, existing untouched", () => {
    const start = runAssistantTurnSync(
      "Schedule a meeting today at 14:00 called Sync block for myself",
      ctx(),
    );
    let focus = nextConversationState(undefined, start);
    expect(focus.meetingDraft?.step).toBe("conflict");
    const kept = runAssistantTurnSync("keep_both", ctx(), { focus });
    focus = nextConversationState(focus, kept);
    // May be on subject / who / agenda / summary — drive to confirm
    if (focus.meetingDraft?.step === "title") {
      const titled = runAssistantTurnSync("Sync", ctx(), { focus });
      focus = nextConversationState(focus, titled);
    }
    if (focus.meetingDraft?.step === "who") {
      const who = runAssistantTurnSync("block for myself", ctx(), { focus });
      focus = nextConversationState(focus, who);
    }
    if (focus.meetingDraft?.step === "agenda") {
      const skipped = runAssistantTurnSync("skip", ctx(), { focus });
      focus = nextConversationState(focus, skipped);
    }
    if (focus.meetingDraft?.step === "summary" || focus.meetingDraft?.status === "summary") {
      const confirmed = runAssistantTurnSync("confirm", ctx(), { focus });
      expect(confirmed.actionCards.some((c) => c.type === "create_event")).toBe(true);
      expect(confirmed.actionCards.every((c) => c.type !== "update_event")).toBe(true);
      const create = confirmed.actionCards.find((c) => c.type === "create_event");
      expect(formatTimeInTz(String(create!.payload.start))).toBe("14:00");
    } else {
      expect(kept.meetingDraft?.keepBoth || kept.meetingDraft?.start === "14:00").toBeTruthy();
    }
  });

  it("g) cancel existing → update_event Approve card", () => {
    const start = runAssistantTurnSync("Schedule a meeting today at 2", ctx());
    const focus = nextConversationState(undefined, start);
    const out = runAssistantTurnSync("cancel_existing", ctx(), { focus });
    expect(out.actionCards.some((c) => c.type === "update_event")).toBe(true);
    const cancel = out.actionCards.find((c) => c.type === "update_event")!;
    expect(cancel.payload.cancel).toBe(true);
    expect(cancel.payload.eventId).toBe("two_pm");
    expect(cancel.status).toBe("proposed");
  });

  it("overlap helper finds the 14:00 event", () => {
    const start = zonedLocalToUtc(2026, 12, 4, 14, 0).toISOString();
    const end = zonedLocalToUtc(2026, 12, 4, 14, 30).toISOString();
    const hit = findOverlappingEvent(SEED_EVENTS, start, end);
    expect(hit?.sourceEventId).toBe("two_pm");
  });
});
