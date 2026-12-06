import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState } from "./conversationState.ts";
import {
  isBareMeetingPrompt,
  runMeetingFlow,
  type MeetingDraft,
} from "./meetingFlow.ts";
import { zonedLocalToUtc } from "./time.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const UI_ROOT = join(HERE, "../../../ui/src");
/** Sat 5 Dec 2026 evening Berlin — next Tuesday is 8 Dec. */
const NOW = new Date("2026-12-05T19:00:00.000Z");

function emptyCtx(extra: { events?: never[]; now?: Date } = {}) {
  return {
    messages: [] as never[],
    events: (extra.events ?? []) as never[],
    conflicts: [] as never[],
    now: extra.now ?? NOW,
    timeZone: "Europe/Berlin" as const,
  };
}

function slotHour(hhmm: string): number {
  return Number(hhmm.split(":")[0]);
}

describe("meeting flow fresh start", () => {
  it("#1 chip / bare Set a meeting asks who or day — not morning slot dump", () => {
    const chatSrc = readFileSync(join(UI_ROOT, "components/AssistantChat.tsx"), "utf8");
    expect(chatSrc).toMatch(/label:\s*"Set a meeting"/);
    expect(chatSrc).toMatch(/prompt:\s*"Set a meeting"/);
    expect(chatSrc).not.toMatch(
      /prompt:\s*"Set a meeting with my manager Tuesday afternoon"/,
    );
    expect(isBareMeetingPrompt("Set a meeting")).toBe(true);
    expect(isBareMeetingPrompt("Termin vereinbaren")).toBe(true);
    expect(isBareMeetingPrompt("Set a meeting with my manager Tuesday afternoon")).toBe(
      false,
    );

    for (const prompt of ["Set a meeting", "Termin vereinbaren"]) {
      const out = runAssistantTurnSync(prompt, emptyCtx());
      expect(out.viaAgent, prompt).toBe("scheduler");
      expect(out.actionCards.length, prompt).toBe(0);
      expect(out.message.text, prompt).toMatch(
        /For which day|Für welchen Tag|With whom|Mit wem/i,
      );
      expect(out.message.text, prompt).not.toMatch(
        /Great,.*you're free at 10:15|frei um 10:15/i,
      );
      expect(out.meetingDraft?.offeredSlots?.length ?? 0, prompt).toBe(0);
      expect(out.meetingDraft?.attendees?.length ?? 0, prompt).toBe(0);
      expect(out.meetingDraft?.date, prompt).toBeUndefined();
    }
  });

  it("#2 full sentence honours afternoon (and DE Nachmittag)", () => {
    const en = runAssistantTurnSync(
      "Set a meeting with my manager Tuesday afternoon",
      emptyCtx(),
    );
    expect(en.viaAgent).toBe("scheduler");
    expect(en.meetingDraft?.date).toBe("2026-12-08");
    expect(en.meetingDraft?.partOfDay).toBe("afternoon");
    expect(en.meetingDraft?.attendees?.[0]?.name).toMatch(/Markus/i);
    expect(en.meetingDraft?.attendees?.[0]?.email).toMatch(/markus@weber-mgmt\.example/i);

    const slots = en.meetingDraft?.offeredSlots ?? [];
    if (slots.length > 0) {
      for (const s of slots) {
        const h = slotHour(s);
        expect(h, s).toBeGreaterThanOrEqual(12);
        expect(h, s).toBeLessThan(18);
      }
      expect(slots).not.toContain("10:15");
      expect(slots).not.toContain("11:00");
    } else {
      expect(en.message.text).toMatch(/nothing left|no free|kein freies|nicht.*frei|window/i);
    }

    const de = runAssistantTurnSync(
      "Termin vereinbaren mit meinem Manager Dienstag Nachmittag",
      emptyCtx(),
    );
    expect(de.meetingDraft?.date).toBe("2026-12-08");
    expect(de.meetingDraft?.partOfDay).toBe("afternoon");
    const deSlots = de.meetingDraft?.offeredSlots ?? [];
    for (const s of deSlots) {
      const h = slotHour(s);
      expect(h, s).toBeGreaterThanOrEqual(12);
      expect(h, s).toBeLessThan(18);
    }
  });

  it("#3 topic switch clears meetingDraft; later Set a meeting is fresh", () => {
    const start = runAssistantTurnSync(
      "Set a meeting with my manager Tuesday afternoon",
      emptyCtx(),
    );
    let focus = nextConversationState(undefined, start);
    expect(focus.meetingDraft?.offeredSlots?.length ?? 0).toBeGreaterThan(0);

    const compose = runAssistantTurnSync("Write an email", emptyCtx(), { focus });
    expect(compose.toolUsed).toBe("compose_email");
    focus = nextConversationState(focus, compose);
    expect(focus.meetingDraft).toBeUndefined();

    const seed = generateSeed({ anchor: NOW });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const conflictCtx = {
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      events,
      conflicts: detectConflicts(events),
      now: NOW,
      timeZone: "Europe/Berlin" as const,
    };
    // Re-seed a mid-flow draft then switch to conflicts.
    const mid = runAssistantTurnSync(
      "Set a meeting with my manager Tuesday afternoon",
      emptyCtx(),
    );
    focus = nextConversationState(undefined, mid);
    const conflicts = runAssistantTurnSync("What calendar conflicts do I have?", conflictCtx, {
      focus,
    });
    expect(conflicts.toolUsed).toBe("list_conflicts");
    focus = nextConversationState(focus, conflicts);
    expect(focus.meetingDraft).toBeUndefined();

    const again = runAssistantTurnSync("Set a meeting", emptyCtx(), { focus });
    expect(again.message.text).toMatch(/For which day|With whom|Für welchen Tag|Mit wem/i);
    expect(again.meetingDraft?.offeredSlots?.length ?? 0).toBe(0);
    expect(again.message.text).not.toMatch(/10:15|11:00/);
  });

  it("#4 cancel / reject-style clear; next Set a meeting is fresh", () => {
    const start = runAssistantTurnSync(
      "Set a meeting with my manager Tuesday afternoon",
      emptyCtx(),
    );
    let focus = nextConversationState(undefined, start);
    expect(focus.meetingDraft).toBeDefined();

    const cancelled = runAssistantTurnSync("cancel", emptyCtx(), { focus });
    expect(cancelled.meetingDraft).toBeNull();
    focus = nextConversationState(focus, cancelled);
    expect(focus.meetingDraft).toBeUndefined();

    const again = runAssistantTurnSync("Set a meeting", emptyCtx(), { focus });
    expect(again.message.text).toMatch(/For which day|With whom/i);
    expect(again.meetingDraft?.date).toBeUndefined();

    // Simulate approve/reject clearing confirmed draft (UI sets meetingDraft undefined).
    const booked = runAssistantTurnSync(
      "Set a meeting with my manager Tuesday afternoon",
      emptyCtx(),
    );
    const confirmed: MeetingDraft = {
      ...booked.meetingDraft!,
      status: "confirmed",
      step: "summary",
      start: booked.meetingDraft?.offeredSlots?.[0] ?? "14:00",
    };
    const afterApprove = nextConversationState(
      { meetingDraft: confirmed },
      {
        toolUsed: "create_meeting",
        message: { role: "assistant", text: "Booked." },
        meetingDraft: null,
      },
    );
    expect(afterApprove.meetingDraft).toBeUndefined();
    const fresh = runAssistantTurnSync("Set a meeting", emptyCtx(), { focus: afterApprove });
    expect(fresh.meetingDraft?.offeredSlots?.length ?? 0).toBe(0);
  });

  it("#5 open draft still refines; after cancel those phrases do not resume", () => {
    const start = runAssistantTurnSync(
      "Set a meeting with my manager Tuesday afternoon",
      emptyCtx(),
    );
    let focus = nextConversationState(undefined, start);
    const firstSlots = [...(focus.meetingDraft?.offeredSlots ?? [])];
    expect(firstSlots.length).toBeGreaterThan(0);

    const other = runAssistantTurnSync("other time", emptyCtx(), { focus });
    expect(other.toolUsed).toBe("find_free_slots");
    expect(other.meetingDraft?.status).toBe("collecting");
    const nextSlots = other.meetingDraft?.offeredSlots ?? [];
    for (const s of nextSlots) {
      expect(firstSlots).not.toContain(s);
    }
    focus = nextConversationState(focus, other);

    const later = runAssistantTurnSync("later", emptyCtx(), { focus });
    expect(later.meetingDraft?.status).toBe("collecting");
    focus = nextConversationState(focus, later);

    const cancelled = runAssistantTurnSync("abbrechen", emptyCtx(), { focus });
    expect(cancelled.meetingDraft).toBeNull();
    focus = nextConversationState(focus, cancelled);

    const orphan = runAssistantTurnSync("other time", emptyCtx(), { focus });
    expect(orphan.meetingDraft?.status === "collecting" && orphan.meetingDraft?.date).toBeFalsy();
  });

  it("#6 morning / evening windows", () => {
    const morning = runMeetingFlow(
      "Set a meeting with my manager Tuesday morning",
      emptyCtx(),
      null,
    );
    expect(morning.meetingDraft?.partOfDay).toBe("morning");
    for (const s of morning.meetingDraft?.offeredSlots ?? []) {
      const h = slotHour(s);
      expect(h).toBeGreaterThanOrEqual(8);
      expect(h).toBeLessThan(12);
    }

    const evening = runMeetingFlow(
      "Set a meeting with Anna Tuesday evening",
      {
        ...emptyCtx(),
        people: [{ names: ["Anna"], emails: ["anna@example.com"], facts: [] }],
      },
      null,
    );
    expect(evening.meetingDraft?.partOfDay).toBe("evening");
    for (const s of evening.meetingDraft?.offeredSlots ?? []) {
      const h = slotHour(s);
      expect(h).toBeGreaterThanOrEqual(18);
      expect(h).toBeLessThan(21);
    }

    const deMorning = runMeetingFlow(
      "Termin mit Markus Dienstag Vormittag",
      emptyCtx(),
      null,
    );
    expect(deMorning.meetingDraft?.partOfDay).toBe("morning");
    for (const s of deMorning.meetingDraft?.offeredSlots ?? []) {
      expect(slotHour(s)).toBeLessThan(12);
    }
  });

  it("busy afternoon → honest empty-window, no morning mix", () => {
    const busy = [];
    for (let h = 12; h < 18; h++) {
      busy.push({
        source: "google" as const,
        accountId: "g",
        sourceEventId: `b${h}`,
        iCalUID: `b${h}@t`,
        title: `Busy ${h}`,
        start: zonedLocalToUtc(2026, 12, 8, h, 0).toISOString(),
        end: zonedLocalToUtc(2026, 12, 8, h + 1, 0).toISOString(),
        timeZone: "Europe/Berlin",
        isAllDay: false,
        attendees: [],
        status: "confirmed" as const,
      });
    }
    const out = runAssistantTurnSync(
      "Set a meeting with my manager Tuesday afternoon",
      emptyCtx({ events: busy as never[] }),
    );
    expect(out.message.text.toLowerCase()).toMatch(
      /nothing left|nearest|window|kein|nicht|nächste|frei/,
    );
    for (const s of out.meetingDraft?.offeredSlots ?? []) {
      if (out.meetingDraft?.date === "2026-12-08") {
        expect(slotHour(s)).toBeGreaterThanOrEqual(12);
      }
      expect(["10:15", "11:00"]).not.toContain(s);
    }
  });
});
