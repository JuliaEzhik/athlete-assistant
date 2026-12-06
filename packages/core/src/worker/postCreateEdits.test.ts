import { describe, expect, it } from "vitest";
import type { IntentLlm } from "./tools/intentRouter.ts";
import { runAssistantTurn, runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState } from "./conversationState.ts";
import type { LastCreatedEvent } from "./editEvent.ts";
import { formatTimeInTz, zonedLocalToUtc } from "./time.ts";
import type { NormalizedEvent } from "../schemas.ts";

/** Fri 4 Dec 2026 13:00 Europe/Berlin — after the 14:00 meeting would still be editable */
const NOW = new Date("2026-12-04T12:00:00.000Z");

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
    sequence: 0,
    lastModified: NOW.toISOString(),
  };
}

function created(overrides: Partial<LastCreatedEvent> = {}): LastCreatedEvent {
  const start = zonedLocalToUtc(2026, 12, 4, 14, 0).toISOString();
  const end = zonedLocalToUtc(2026, 12, 4, 14, 30).toISOString();
  return {
    id: "sprint_evt",
    title: "Sprint planning",
    start,
    end,
    durationMinutes: 30,
    attendees: [{ name: "Anna", email: "anna@example.com" }],
    date: "2026-12-04",
    createdAt: NOW.toISOString(),
    approved: true,
    ...overrides,
  };
}

function ctx(extra: NormalizedEvent[] = []) {
  return {
    messages: [] as never[],
    events: [
      evt("sprint_evt", "Sprint planning", 14, 0, 14, 30),
      ...extra,
    ],
    conflicts: [],
    now: NOW,
    timeZone: "Europe/Berlin" as const,
    people: [{ names: ["Anna"], emails: ["anna@example.com"], facts: [] }],
  };
}

const RECAP =
  "Done — Sprint planning on Fri 4 Dec, 14:00–14:30 with Anna is in your calendar.";

describe("post-create edits (e1–e12)", () => {
  it("e1) make a duration 1 hour when free → update_event 14:00–15:00", () => {
    const focus = {
      lastCreatedEvent: created(),
      meetingDraft: {
        status: "confirmed" as const,
        step: "summary" as const,
        date: "2026-12-04",
        start: "14:00",
        durationMinutes: 30,
        title: "Sprint planning",
        attendees: [{ name: "Anna", email: "anna@example.com" }],
        askedSteps: ["date", "time", "title", "who", "agenda"],
      },
    };
    const out = runAssistantTurnSync("make a duration 1 hour", ctx(), {
      focus,
      recentTurns: [
        { role: "user", text: "confirm" },
        { role: "assistant", text: RECAP },
      ],
    });
    expect(out.toolUsed).toBe("edit_event");
    expect(out.message.text).not.toBe(RECAP);
    expect(out.message.text.toLowerCase()).toMatch(/yes|extend|14:00|15:00|60/);
    expect(out.message.text).not.toMatch(/what would you like to do/i);
    const card = out.actionCards.find((c) => c.type === "update_event");
    expect(card).toBeTruthy();
    expect(formatTimeInTz(String(card!.payload.start))).toBe("14:00");
    expect(formatTimeInTz(String(card!.payload.end))).toBe("15:00");
    expect(card!.payload.durationMinutes).toBe(60);
    expect(out.actionCards.every((c) => c.type !== "create_event")).toBe(true);
  });

  it("e2) conflict → three chips naming Design review", () => {
    const clash = evt("design", "Design review", 14, 30, 15, 0);
    const out = runAssistantTurnSync("make a duration 1 hour", ctx([clash]), {
      focus: { lastCreatedEvent: created() },
      recentTurns: [{ role: "assistant", text: RECAP }],
    });
    expect(out.message.text).toMatch(/Design review/i);
    expect(out.message.text).toMatch(/14:30/);
    const vals = out.message.clarifyOptions?.map((o) => o.value) ?? [];
    expect(vals).toEqual(
      expect.arrayContaining(["extend_anyway", "move_to_free", "keep_as_is"]),
    );
  });

  it("e3) move_to_free → pick slot → update_event same event 60 min", () => {
    const clash = evt("design", "Design review", 14, 30, 15, 0);
    let focus = nextConversationState(undefined, {
      message: { role: "assistant", text: "clash" },
      toolUsed: "edit_event",
      lastCreatedEvent: created(),
    });
    const offer = runAssistantTurnSync("make a duration 1 hour", ctx([clash]), {
      focus,
      recentTurns: [{ role: "assistant", text: RECAP }],
    });
    focus = nextConversationState(focus, offer);
    const move = runAssistantTurnSync("move_to_free", ctx([clash]), { focus });
    focus = nextConversationState(focus, move);
    expect(move.message.clarifyOptions?.length).toBeGreaterThan(0);
    const slot = move.message.clarifyOptions![0]!.value;
    const picked = runAssistantTurnSync(slot, ctx([clash]), { focus });
    const card = picked.actionCards.find((c) => c.type === "update_event");
    expect(card).toBeTruthy();
    expect(card!.payload.eventId).toBe("sprint_evt");
    expect(card!.payload.durationMinutes).toBe(60);
    const start = new Date(String(card!.payload.start)).getTime();
    const end = new Date(String(card!.payload.end)).getTime();
    expect(end - start).toBe(60 * 60_000);
  });

  it("e4) German Dauer auf eine Stunde", () => {
    const out = runAssistantTurnSync("mach die Dauer auf eine Stunde", ctx(), {
      focus: { lastCreatedEvent: created() },
      recentTurns: [{ role: "assistant", text: RECAP }],
    });
    expect(out.toolUsed).toBe("edit_event");
    expect(out.message.text).toMatch(/Ja|verlängern|Approve/i);
    expect(out.actionCards.some((c) => c.type === "update_event")).toBe(true);
  });

  it("e5) make it 1h / extend to 90 min / anderthalb Stunden", () => {
    for (const [text, mins] of [
      ["make it 1h", 60],
      ["extend to 90 min", 90],
      ["verlängere auf anderthalb Stunden", 90],
    ] as const) {
      const out = runAssistantTurnSync(text, ctx(), {
        focus: { lastCreatedEvent: created() },
      });
      expect(out.toolUsed, text).toBe("edit_event");
      const card = out.actionCards.find((c) => c.type === "update_event");
      expect(card?.payload.durationMinutes, text).toBe(mins);
    }
  });

  it("e6) move it to 3pm", () => {
    const out = runAssistantTurnSync("move it to 3pm", ctx(), {
      focus: { lastCreatedEvent: created() },
    });
    expect(out.toolUsed).toBe("edit_event");
    if (out.actionCards.some((c) => c.type === "update_event")) {
      const card = out.actionCards.find((c) => c.type === "update_event")!;
      expect(formatTimeInTz(String(card.payload.start))).toBe("15:00");
      expect(formatTimeInTz(String(card.payload.end))).toBe("15:30");
    } else {
      expect(out.message.clarifyOptions?.map((o) => o.value)).toEqual(
        expect.arrayContaining(["extend_anyway", "move_to_free", "keep_as_is"]),
      );
    }
  });

  it("e7) add Anna", () => {
    const out = runAssistantTurnSync("add Anna", ctx(), {
      focus: {
        lastCreatedEvent: created({
          attendees: [],
        }),
      },
    });
    expect(out.toolUsed).toBe("edit_event");
    const card = out.actionCards.find((c) => c.type === "update_event");
    expect(card).toBeTruthy();
    const attendees = card!.payload.attendees as string[];
    expect(attendees.some((a) => /anna/i.test(a))).toBe(true);
  });

  it("e8) rename to Sprint review", () => {
    const out = runAssistantTurnSync("rename to Sprint review", ctx(), {
      focus: { lastCreatedEvent: created() },
    });
    expect(out.toolUsed).toBe("edit_event");
    const card = out.actionCards.find((c) => c.type === "update_event");
    expect(card?.payload.title).toBe("Sprint review");
  });

  it("e9) change it / änder das → clarify chips", () => {
    for (const text of ["change it", "änder das"]) {
      const out = runAssistantTurnSync(text, ctx(), {
        focus: { lastCreatedEvent: created() },
        recentTurns: [{ role: "assistant", text: RECAP }],
      });
      expect(out.message.text, text).not.toBe(RECAP);
      expect(out.message.text.toLowerCase(), text).toMatch(
        /duration|dauer|time|zeit|attendee|teilnehmer|title|titel/,
      );
      expect((out.message.clarifyOptions?.length ?? 0) > 0, text).toBe(true);
    }
  });

  it("e10) not approved → updates pending create card, no second create", () => {
    const out = runAssistantTurnSync("make a duration 1 hour", ctx(), {
      focus: { lastCreatedEvent: created({ approved: false, id: undefined }) },
    });
    expect(out.toolUsed).toBe("edit_event");
    const creates = out.actionCards.filter((c) => c.type === "create_event");
    expect(creates.length).toBe(1);
    expect(creates[0]!.payload.durationMinutes).toBe(60);
    expect(formatTimeInTz(String(creates[0]!.payload.end))).toBe("15:00");
    expect(out.actionCards.every((c) => c.type !== "update_event")).toBe(true);
  });

  it("e11) extension overlaps only itself → treated as free", () => {
    // Only the created event exists in calendar (self)
    const out = runAssistantTurnSync("make a duration 1 hour", ctx(), {
      focus: { lastCreatedEvent: created() },
    });
    expect(out.actionCards.some((c) => c.type === "update_event")).toBe(true);
    expect(out.message.clarifyOptions?.some((o) => o.value === "extend_anyway")).toBeFalsy();
  });

  it("e12) reply never identical to recap; Gemini general_chat swapped", async () => {
    const llm: IntentLlm = {
      async route() {
        return { kind: "text", text: RECAP };
      },
    };
    // Offline path
    const offline = runAssistantTurnSync("make a duration 1 hour", ctx(), {
      focus: { lastCreatedEvent: created() },
      recentTurns: [{ role: "assistant", text: RECAP }],
    });
    expect(offline.message.text).not.toBe(RECAP);

    // Stub Gemini returns recap text → parser/swap path still edits
    const llmOut = await runAssistantTurn("make a duration 1 hour", ctx(), {
      intentLlm: llm,
      focus: { lastCreatedEvent: created() },
      recentTurns: [
        { role: "user", text: "confirm" },
        { role: "assistant", text: RECAP },
      ],
    });
    // text-kind may return as general_chat unless edit route runs first — editContinue is before LLM
    expect(llmOut.message.text).not.toBe(RECAP);
    expect(llmOut.toolUsed === "edit_event" || llmOut.actionCards.length > 0).toBe(true);
  });
});
