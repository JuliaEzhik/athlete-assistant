import { describe, expect, it, vi } from "vitest";
import type { IntentLlm } from "./tools/intentRouter.ts";
import { runAssistantTurn, runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState } from "./conversationState.ts";
import {
  formatDurationLabel,
  parseConfirmStepEdit,
  parseDurationMinutes,
  type MeetingDraft,
} from "./meetingFlow.ts";
import { formatTimeInTz, zonedLocalToUtc } from "./time.ts";
import type { NormalizedEvent } from "../schemas.ts";

const NOW = new Date("2026-12-05T19:00:00.000Z"); // Sat 5 Dec 20:00 Berlin

function evt(
  id: string,
  title: string,
  startH: number,
  startM: number,
  endH: number,
  endM: number,
  day = 7,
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

function ctx(events: NormalizedEvent[] = []) {
  return {
    messages: [] as never[],
    events,
    conflicts: [],
    now: NOW,
    timeZone: "Europe/Berlin" as const,
    people: [{ names: ["Anna"], emails: ["anna@example.com"], facts: [] }],
  };
}

const SUMMARY_DRAFT: MeetingDraft = {
  status: "summary",
  step: "summary",
  date: "2026-12-07",
  start: "11:00",
  durationMinutes: 30,
  attendees: [],
  blockForSelf: true,
  title: "Focus time",
  agenda: "huhu",
  askedSteps: ["date", "time", "title", "who", "agenda"],
};

describe("parseDurationMinutes table (#1)", () => {
  it("matches acceptance durations", () => {
    const cases: Array<[string, number | undefined]> = [
      ["i need duration 1 hour", 60],
      ["1 hour", 60],
      ["one hour", 60],
      ["1h", 60],
      ["1,5 h", 90],
      ["eine Stunde", 60],
      ["ich brauche 1 Stunde", 60],
      ["anderthalb Stunden", 90],
      ["mach es 90 Minuten", 90],
      ["half an hour", 30],
      ["duration 90", 90],
      ["dauer 2", 120],
      ["make it 45 min", 45],
      ["at 2pm", undefined],
    ];
    for (const [text, want] of cases) {
      expect(parseDurationMinutes(text), text).toBe(want);
    }
  });

  it("formatDurationLabel", () => {
    expect(formatDurationLabel(45)).toBe("45 min");
    expect(formatDurationLabel(60)).toBe("1 h");
    expect(formatDurationLabel(90)).toBe("1 h 30 min");
  });
});

describe("confirm-step in-place edits (#9–18)", () => {
  it("keeps Sibell's plan and proposes the revised time only after confirmation", async () => {
    const draft: MeetingDraft = {
      ...SUMMARY_DRAFT,
      date: "2026-12-11",
      start: "09:30",
      title: "call with Sibell",
      agenda: "partner training",
      attendees: [{ name: "Sibell", email: "sibell@example.com" }],
      blockForSelf: false,
    };
    const focus = { meetingDraft: draft };
    const prompt = "make a duration for 1 hour";
    const sync = runAssistantTurnSync(prompt, ctx(), { focus });
    expect(sync.meetingDraft?.durationMinutes).toBe(60);
    const route = vi.fn<IntentLlm["route"]>().mockResolvedValue({
      kind: "tool_calls",
      calls: [{ name: "ask_clarification", args: { question: "A meeting or an email?" } }],
    });
    const out = await runAssistantTurn(prompt, ctx(), { focus, intentLlm: { route } });
    expect(route).not.toHaveBeenCalled();
    expect(out.meetingDraft).toMatchObject({ ...draft, durationMinutes: 60 });
    expect(out.message.text).toContain("09:30–10:30");
    expect(out.actionCards).toEqual([]);
    const confirmed = await runAssistantTurn("confirm", ctx(), {
      focus: nextConversationState(focus, out),
    });
    expect(confirmed.actionCards[0]).toMatchObject({
      type: "create_event",
      status: "proposed",
      payload: { durationMinutes: 60, start: "2026-12-11T08:30:00.000Z", end: "2026-12-11T09:30:00.000Z" },
    });
  });

  it("#9 exact transcript: i need duration 1 hour keeps 11:00", () => {
    const out = runAssistantTurnSync("i need duration 1 hour", ctx(), {
      focus: { meetingDraft: SUMMARY_DRAFT },
    });
    expect(out.meetingDraft?.step).toBe("summary");
    expect(out.meetingDraft?.start).toBe("11:00");
    expect(out.meetingDraft?.durationMinutes).toBe(60);
    expect(out.message.text).toMatch(/11:00–12:00/);
    expect(out.message.text).toMatch(/1 h/);
    expect(out.message.text.toLowerCase()).not.toMatch(/you're free at|bist du frei/);
    expect(out.message.clarifyOptions?.map((o) => o.value)).toEqual(
      expect.arrayContaining(["confirm", "change", "cancel"]),
    );
  });

  it("#10 clash → keep_both / choose_another_time / keep_previous", () => {
    const clash = evt("design", "Design review", 11, 30, 12, 30);
    const out = runAssistantTurnSync("i need duration 1 hour", ctx([clash]), {
      focus: { meetingDraft: SUMMARY_DRAFT },
    });
    expect(out.message.text).toMatch(/Design review/i);
    const vals = out.message.clarifyOptions?.map((o) => o.value) ?? [];
    expect(vals).toEqual(
      expect.arrayContaining(["keep_both", "choose_another_time", "keep_previous"]),
    );
    expect(out.meetingDraft?.durationMinutes).toBe(60);
    expect(out.meetingDraft?.start).toBe("11:00");
    expect(out.meetingDraft?.editBackup?.durationMinutes).toBe(30);
  });

  it("#11 keep_previous → back to 30 min", () => {
    const clash = evt("design", "Design review", 11, 30, 12, 30);
    let focus = nextConversationState(undefined, {
      message: { role: "assistant", text: "clash" },
      toolUsed: "list_conflicts",
      meetingDraft: {
        ...SUMMARY_DRAFT,
        status: "collecting",
        step: "conflict",
        durationMinutes: 60,
        conflictEventId: "design",
        conflictTitle: "Design review",
        editBackup: { durationMinutes: 30, start: "11:00", date: "2026-12-07" },
        returnToSummary: true,
      },
    });
    void clash;
    const out = runAssistantTurnSync("keep_previous", ctx([clash]), { focus });
    expect(out.meetingDraft?.step).toBe("summary");
    expect(out.meetingDraft?.durationMinutes).toBe(30);
    expect(out.message.text).toMatch(/11:00–11:30/);
  });

  it("#12 keep_both → confirm → create_event 60 min", () => {
    const clash = evt("design", "Design review", 11, 30, 12, 30);
    let focus = nextConversationState(undefined, {
      message: { role: "assistant", text: "clash" },
      toolUsed: "list_conflicts",
      meetingDraft: {
        ...SUMMARY_DRAFT,
        status: "collecting",
        step: "conflict",
        durationMinutes: 60,
        conflictEventId: "design",
        conflictTitle: "Design review",
        editBackup: { durationMinutes: 30, start: "11:00", date: "2026-12-07" },
        returnToSummary: true,
        askedSteps: [...SUMMARY_DRAFT.askedSteps, "agenda"],
      },
    });
    const kept = runAssistantTurnSync("keep_both", ctx([clash]), { focus });
    focus = nextConversationState(focus, kept);
    expect(focus.meetingDraft?.step).toBe("summary");
    expect(focus.meetingDraft?.durationMinutes).toBe(60);
    const confirmed = runAssistantTurnSync("confirm", ctx([clash]), { focus });
    const card = confirmed.actionCards.find((c) => c.type === "create_event");
    expect(card?.payload.durationMinutes).toBe(60);
    expect(formatTimeInTz(String(card!.payload.start))).toBe("11:00");
    expect(formatTimeInTz(String(card!.payload.end))).toBe("12:00");
  });

  it("#13 choose_another_time → pick 10:30", () => {
    const clash = evt("design", "Design review", 11, 30, 12, 30);
    let focus = nextConversationState(undefined, {
      message: { role: "assistant", text: "clash" },
      toolUsed: "list_conflicts",
      meetingDraft: {
        ...SUMMARY_DRAFT,
        status: "collecting",
        step: "conflict",
        durationMinutes: 60,
        conflictEventId: "design",
        conflictTitle: "Design review",
        editBackup: { durationMinutes: 30, start: "11:00", date: "2026-12-07" },
        returnToSummary: true,
        askedSteps: [...SUMMARY_DRAFT.askedSteps],
      },
    });
    const times = runAssistantTurnSync("choose_another_time", ctx([clash]), { focus });
    focus = nextConversationState(focus, times);
    expect(focus.meetingDraft?.step).toBe("time");
    expect(focus.meetingDraft?.durationMinutes).toBe(60);
    const picked = runAssistantTurnSync("10:30", ctx([clash]), { focus });
    expect(picked.meetingDraft?.step).toBe("summary");
    expect(picked.meetingDraft?.start).toBe("10:30");
    expect(picked.message.text).toMatch(/10:30–11:30/);
    expect(picked.message.text).toMatch(/1 h/);
  });

  it("#14–15 DE / EN duration variants keep start", () => {
    for (const [text, mins, endBit] of [
      ["ich brauche 1 Stunde", 60, "11:00–12:00"],
      ["mach es 90 Minuten", 90, "11:00–12:30"],
      ["make it 1h", 60, "11:00–12:00"],
      ["one hour", 60, "11:00–12:00"],
      ["1,5 h", 90, "11:00–12:30"],
      ["eine Stunde", 60, "11:00–12:00"],
      ["duration 60 min", 60, "11:00–12:00"],
    ] as const) {
      const out = runAssistantTurnSync(text, ctx(), {
        focus: { meetingDraft: { ...SUMMARY_DRAFT } },
      });
      expect(out.meetingDraft?.start, text).toBe("11:00");
      expect(out.meetingDraft?.durationMinutes, text).toBe(mins);
      expect(out.message.text, text).toMatch(new RegExp(endBit.replace("–", "[–-]")));
    }
    const timeOnly = runAssistantTurnSync("um 14 Uhr statt", ctx(), {
      focus: { meetingDraft: { ...SUMMARY_DRAFT } },
    });
    expect(timeOnly.meetingDraft?.start).toBe("14:00");
    expect(timeOnly.meetingDraft?.durationMinutes).toBe(30);
  });

  it("#16 field-only edits", () => {
    const renamed = runAssistantTurnSync("rename to Deep work", ctx(), {
      focus: { meetingDraft: { ...SUMMARY_DRAFT } },
    });
    expect(renamed.meetingDraft?.title).toBe("Deep work");
    expect(renamed.meetingDraft?.start).toBe("11:00");

    const agenda = runAssistantTurnSync("agenda: roadmap", ctx(), {
      focus: { meetingDraft: { ...SUMMARY_DRAFT } },
    });
    expect(agenda.meetingDraft?.agenda).toBe("roadmap");

    const who = runAssistantTurnSync("add Anna", ctx(), {
      focus: { meetingDraft: { ...SUMMARY_DRAFT } },
    });
    expect(who.meetingDraft?.attendees.some((a) => /anna/i.test(a.name))).toBe(true);
    expect(who.meetingDraft?.blockForSelf).toBe(false);

    const day = runAssistantTurnSync("tomorrow instead", ctx(), {
      focus: { meetingDraft: { ...SUMMARY_DRAFT } },
    });
    expect(day.meetingDraft?.date).toBe("2026-12-06");
    expect(day.meetingDraft?.start).toBe("11:00");
  });

  it("#17 change it → Change menu", () => {
    for (const text of ["change it", "änder das"]) {
      const out = runAssistantTurnSync(text, ctx(), {
        focus: { meetingDraft: { ...SUMMARY_DRAFT } },
      });
      expect(out.meetingDraft?.step, text).toBe("change");
      expect(out.message.text.toLowerCase(), text).not.toMatch(/here's the plan|kurz zusammengefasst/);
      expect(out.message.text.toLowerCase(), text).not.toMatch(/you're free at/);
    }
  });

  it("#18 stub intentLlm never called for confirm edit", async () => {
    const llm: IntentLlm = {
      async route() {
        throw new Error("LLM must not be called");
      },
    };
    const out = await runAssistantTurn("i need duration 1 hour", ctx(), {
      intentLlm: llm,
      focus: { meetingDraft: SUMMARY_DRAFT },
    });
    expect(out.meetingDraft?.durationMinutes).toBe(60);
    expect(out.meetingDraft?.start).toBe("11:00");
  });

  it("parseConfirmStepEdit ignores pure clock without duration change", () => {
    const edit = parseConfirmStepEdit(
      "at 2pm",
      SUMMARY_DRAFT,
      NOW,
      "Europe/Berlin",
      ctx(),
    );
    expect(edit?.start).toBeTruthy();
    expect(edit?.durationMinutes).toBeUndefined();
  });
});
