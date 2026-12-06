import { describe, expect, it } from "vitest";
import { runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState } from "./conversationState.ts";
import { zonedLocalToUtc } from "./time.ts";
import type { NormalizedEvent } from "../schemas.ts";

/** Thu 4 Dec 2026 09:30 Europe/Berlin — morning still open */
const MORNING_NOW = new Date("2026-12-04T08:30:00.000Z");
/** 13:50 Berlin */
const AFTERNOON_NOW = new Date("2026-12-04T12:50:00.000Z");

function evt(
  id: string,
  title: string,
  startH: number,
  startM: number,
  endH: number,
  endM: number,
): NormalizedEvent {
  return {
    source: "google",
    accountId: "g",
    sourceEventId: id,
    iCalUID: `${id}@chief`,
    title,
    start: zonedLocalToUtc(2026, 12, 4, startH, startM).toISOString(),
    end: zonedLocalToUtc(2026, 12, 4, endH, endM).toISOString(),
    timeZone: "Europe/Berlin",
    isAllDay: false,
    attendees: [],
    status: "confirmed",
  };
}

function ctx(now: Date) {
  return {
    messages: [] as never[],
    events: [evt("busy_mid", "Mid block", 12, 0, 12, 30)],
    conflicts: [],
    now,
    timeZone: "Europe/Berlin" as const,
    people: [
      { names: ["Anna"], emails: ["anna@example.com"], facts: [] },
      { names: ["Markus"], emails: ["markus@example.com"], facts: [] },
    ],
  };
}

describe("meeting flow chips + change + afternoon refine", () => {
  it("t1) agenda step clarifyOptions is only Skip / Überspringen", () => {
    const en = runAssistantTurnSync("block for myself", ctx(AFTERNOON_NOW), {
      focus: {
        meetingDraft: {
          status: "collecting",
          step: "who",
          date: "2026-12-04",
          start: "15:30",
          durationMinutes: 30,
          title: "Sync",
          attendees: [],
          askedSteps: ["date", "time", "title"],
        },
      },
    });
    expect(en.meetingDraft?.step).toBe("agenda");
    expect(en.message.clarifyOptions?.map((o) => o.value)).toEqual(["skip"]);
    expect(en.message.clarifyOptions?.map((o) => o.label)).toEqual(["Skip"]);
    expect(en.message.text).toMatch(/agenda|notes|skip/i);

    const de = runAssistantTurnSync("nur für mich", ctx(AFTERNOON_NOW), {
      focus: {
        meetingDraft: {
          status: "collecting",
          step: "who",
          date: "2026-12-04",
          start: "15:30",
          durationMinutes: 30,
          title: "Sync",
          attendees: [],
          askedSteps: ["date", "time", "title"],
        },
      },
    });
    expect(de.meetingDraft?.step).toBe("agenda");
    expect(de.message.clarifyOptions?.map((o) => o.value)).toEqual(["skip"]);
    expect(de.message.clarifyOptions?.[0]?.label).toMatch(/Überspringen/i);
  });

  it("t2) who step: contacts + Just me, no Cancel", () => {
    const out = runAssistantTurnSync("Focus time", ctx(AFTERNOON_NOW), {
      focus: {
        meetingDraft: {
          status: "collecting",
          step: "title",
          date: "2026-12-04",
          start: "15:30",
          durationMinutes: 30,
          attendees: [],
          askedSteps: ["date", "time", "title"],
        },
      },
    });
    expect(out.meetingDraft?.step).toBe("who");
    const vals = out.message.clarifyOptions?.map((o) => o.value) ?? [];
    expect(vals).toContain("block for myself");
    expect(vals.some((v) => /with anna/i.test(v))).toBe(true);
    expect(vals).not.toContain("cancel");
    expect(out.message.clarifyOptions?.some((o) => /just me|nur für mich/i.test(o.label))).toBe(
      true,
    );
  });

  it("t3) time step: real slots + Other time, no 30 min chip", () => {
    const out = runAssistantTurnSync("today", ctx(AFTERNOON_NOW), {
      focus: {
        meetingDraft: {
          status: "collecting",
          step: "date",
          attendees: [],
          askedSteps: [],
        },
      },
    });
    expect(out.meetingDraft?.step).toBe("time");
    const opts = out.message.clarifyOptions ?? [];
    expect(opts.some((o) => o.value === "other time")).toBe(true);
    expect(opts.some((o) => /30\s*min/i.test(o.label))).toBe(false);
    expect(opts.filter((o) => /^\d{2}:\d{2}$/.test(o.value)).length).toBeGreaterThan(0);
  });

  it("t4) Change asks what to change, not the date", () => {
    const out = runAssistantTurnSync("change", ctx(AFTERNOON_NOW), {
      focus: {
        meetingDraft: {
          status: "summary",
          step: "summary",
          date: "2026-12-04",
          start: "15:30",
          durationMinutes: 30,
          title: "Sync",
          attendees: [],
          blockForSelf: true,
          askedSteps: ["date", "time", "who", "title"],
        },
      },
    });
    expect(out.meetingDraft?.step).toBe("change");
    expect(out.message.text).toMatch(/what do you want to change|was möchtest du ändern/i);
    const vals = out.message.clarifyOptions?.map((o) => o.value) ?? [];
    expect(vals).toEqual(
      expect.arrayContaining([
        "change_datetime",
        "change_attendees",
        "change_title",
        "change_agenda",
        "change_duration",
      ]),
    );
    expect(out.message.text).not.toMatch(/for which day|für welchen tag/i);
  });

  it("t5) Change → Attendees → Just me keeps date/time, returns to summary", () => {
    let focus = nextConversationState(undefined, {
      message: { role: "assistant", text: "summary" },
      actionCards: [],
      toolUsed: "create_meeting",
      meetingDraft: {
        status: "summary",
        step: "summary",
        date: "2026-12-04",
        start: "15:30",
        durationMinutes: 30,
        title: "Sync",
        attendees: [{ name: "Anna", email: "anna@example.com" }],
        blockForSelf: false,
        askedSteps: ["date", "time", "who", "title"],
      },
    });
    const menu = runAssistantTurnSync("change", ctx(AFTERNOON_NOW), { focus });
    focus = nextConversationState(focus, menu);
    const who = runAssistantTurnSync("change_attendees", ctx(AFTERNOON_NOW), { focus });
    focus = nextConversationState(focus, who);
    expect(focus.meetingDraft?.step).toBe("who");
    const done = runAssistantTurnSync("Just me", ctx(AFTERNOON_NOW), { focus });
    expect(done.meetingDraft?.step).toBe("summary");
    expect(done.meetingDraft?.date).toBe("2026-12-04");
    expect(done.meetingDraft?.start).toBe("15:30");
    expect(done.meetingDraft?.blockForSelf).toBe(true);
    expect(done.meetingDraft?.attendees).toEqual([]);
    const chips = done.message.clarifyOptions?.map((o) => o.value) ?? [];
    expect(chips).toEqual(expect.arrayContaining(["confirm", "change", "cancel"]));
  });

  it("t6) other time in the afternoon excludes morning offers", () => {
    const out = runAssistantTurnSync("any other time in the afternoon", ctx(MORNING_NOW), {
      focus: {
        meetingDraft: {
          status: "collecting",
          step: "time",
          date: "2026-12-04",
          offeredSlots: ["10:00", "11:00"],
          durationMinutes: 30,
          attendees: [],
          askedSteps: ["date", "time"],
        },
      },
    });
    const slots = out.meetingDraft?.offeredSlots ?? [];
    expect(slots.length).toBeGreaterThan(0);
    for (const s of slots) {
      const [hh] = s.split(":").map(Number);
      expect(hh!).toBeGreaterThanOrEqual(12);
      expect(hh!).toBeLessThan(18);
      expect(["10:00", "11:00"]).not.toContain(s);
    }
  });

  it("t7) German afternoon refine", () => {
    for (const text of [
      "noch eine andere Zeit nachmittags",
      "sonst wann am Nachmittag?",
    ]) {
      const out = runAssistantTurnSync(text, ctx(MORNING_NOW), {
        focus: {
          meetingDraft: {
            status: "collecting",
            step: "time",
            date: "2026-12-04",
            offeredSlots: ["10:00", "11:00"],
            durationMinutes: 30,
            attendees: [],
            askedSteps: ["date", "time"],
          },
        },
      });
      const slots = out.meetingDraft?.offeredSlots ?? [];
      expect(slots.length, text).toBeGreaterThan(0);
      for (const s of slots) {
        const [hh] = s.split(":").map(Number);
        expect(hh!, text).toBeGreaterThanOrEqual(12);
        expect(["10:00", "11:00"], text).not.toContain(s);
      }
    }
  });

  it("t8) after 3 / ab 15 Uhr", () => {
    for (const text of ["after 3", "ab 15 Uhr"]) {
      const out = runAssistantTurnSync(text, ctx(MORNING_NOW), {
        focus: {
          meetingDraft: {
            status: "collecting",
            step: "time",
            date: "2026-12-04",
            offeredSlots: ["10:00", "11:00"],
            durationMinutes: 30,
            attendees: [],
            askedSteps: ["date", "time"],
          },
        },
      });
      const slots = out.meetingDraft?.offeredSlots ?? [];
      expect(slots.length, text).toBeGreaterThan(0);
      for (const s of slots) {
        const [hh, mm] = s.split(":").map(Number);
        expect(hh! * 60 + mm!, text).toBeGreaterThanOrEqual(15 * 60);
        expect(["10:00", "11:00"], text).not.toContain(s);
      }
    }
  });

  it("t9) afternoon full → nearest next, no morning mix", () => {
    const busyAfternoon: NormalizedEvent[] = [];
    for (let h = 12; h < 18; h++) {
      busyAfternoon.push(evt(`b${h}`, `Busy ${h}`, h, 0, h + 1, 0));
    }
    const base = ctx(MORNING_NOW);
    const out = runAssistantTurnSync(
      "any other time in the afternoon",
      { ...base, events: busyAfternoon },
      {
        focus: {
          meetingDraft: {
            status: "collecting",
            step: "time",
            date: "2026-12-04",
            offeredSlots: ["10:00", "11:00"],
            durationMinutes: 30,
            attendees: [],
            askedSteps: ["date", "time"],
          },
        },
      },
    );
    expect(out.message.text.toLowerCase()).toMatch(
      /nothing left|nicht|nächste|nearest|window|frei/,
    );
    const slots = out.meetingDraft?.offeredSlots ?? [];
    for (const s of slots) {
      expect(["10:00", "11:00"]).not.toContain(s);
      if (out.meetingDraft?.date === "2026-12-04") {
        const [hh] = s.split(":").map(Number);
        expect(hh!).toBeGreaterThanOrEqual(12);
      }
    }
  });

  it("other time chip value returns a disjoint slot list", () => {
    const first = runAssistantTurnSync("today", ctx(AFTERNOON_NOW), {
      focus: {
        meetingDraft: {
          status: "collecting",
          step: "date",
          attendees: [],
          askedSteps: [],
        },
      },
    });
    expect(first.meetingDraft?.step).toBe("time");
    const prevSlots = [...(first.meetingDraft?.offeredSlots ?? [])];
    expect(prevSlots.length).toBeGreaterThan(0);
    const prevText = first.message.text;

    let focus = nextConversationState(undefined, first);
    const second = runAssistantTurnSync("other time", ctx(AFTERNOON_NOW), { focus });
    const nextSlots = second.meetingDraft?.offeredSlots ?? [];
    expect(second.message.text).not.toBe(prevText);
    if (nextSlots.length > 0) {
      for (const s of nextSlots) {
        expect(prevSlots).not.toContain(s);
      }
    } else {
      expect(second.message.text.toLowerCase()).toMatch(
        /nothing left|nicht|nächste|nearest|window|anderer tag|another day|frei/,
      );
    }

    // German typist label
    focus = nextConversationState(focus, second);
    if (focus.meetingDraft?.step === "time" && (focus.meetingDraft.offeredSlots?.length ?? 0) > 0) {
      const prevDe = [...(focus.meetingDraft.offeredSlots ?? [])];
      const prevDeText = second.message.text;
      const de = runAssistantTurnSync("Andere Zeit", ctx(AFTERNOON_NOW), { focus });
      expect(de.message.text).not.toBe(prevDeText);
      for (const s of de.meetingDraft?.offeredSlots ?? []) {
        expect(prevDe).not.toContain(s);
      }
    }
  });

  it("s1) after a time is picked → subject question, no Skip", () => {
    const out = runAssistantTurnSync("15:30", ctx(AFTERNOON_NOW), {
      focus: {
        meetingDraft: {
          status: "collecting",
          step: "time",
          date: "2026-12-04",
          offeredSlots: ["15:30", "16:00"],
          durationMinutes: 30,
          attendees: [],
          askedSteps: ["date", "time"],
        },
      },
    });
    expect(out.meetingDraft?.step).toBe("title");
    expect(out.message.text).toMatch(/what'?s the meeting about|worum geht/i);
    const vals = out.message.clarifyOptions?.map((o) => o.value) ?? [];
    expect(vals).not.toContain("skip");
    expect(
      vals.some((v) => /focus time|fokuszeit|call with|call mit/i.test(v)),
    ).toBe(true);
  });

  it("s2) typing a subject continues to who", () => {
    const out = runAssistantTurnSync("Sprint planning", ctx(AFTERNOON_NOW), {
      focus: {
        meetingDraft: {
          status: "collecting",
          step: "title",
          date: "2026-12-04",
          start: "15:30",
          durationMinutes: 30,
          attendees: [],
          askedSteps: ["date", "time", "title"],
        },
      },
    });
    expect(out.meetingDraft?.title).toBe("Sprint planning");
    expect(out.meetingDraft?.step).toBe("who");
  });

  it("s3) skip agenda → confirm uses subject as calendar title", () => {
    let focus = nextConversationState(undefined, {
      message: { role: "assistant", text: "who?" },
      actionCards: [],
      toolUsed: "ask_clarification",
      meetingDraft: {
        status: "collecting",
        step: "who",
        date: "2026-12-04",
        start: "15:30",
        durationMinutes: 30,
        title: "Sprint planning",
        attendees: [],
        askedSteps: ["date", "time", "title"],
      },
    });
    const who = runAssistantTurnSync("block for myself", ctx(AFTERNOON_NOW), { focus });
    focus = nextConversationState(focus, who);
    expect(focus.meetingDraft?.step).toBe("agenda");
    const agenda = runAssistantTurnSync("skip", ctx(AFTERNOON_NOW), { focus });
    focus = nextConversationState(focus, agenda);
    expect(focus.meetingDraft?.step).toBe("summary");
    const confirmed = runAssistantTurnSync("confirm", ctx(AFTERNOON_NOW), { focus });
    const create = confirmed.actionCards.find((c) => c.type === "create_event");
    expect(create?.payload.title).toBe("Sprint planning");
    expect(create?.payload.description).toBeUndefined();
  });

  it("s4) Change → Title re-asks subject only and returns to summary", () => {
    let focus = nextConversationState(undefined, {
      message: { role: "assistant", text: "summary" },
      actionCards: [],
      toolUsed: "create_meeting",
      meetingDraft: {
        status: "summary",
        step: "summary",
        date: "2026-12-04",
        start: "15:30",
        durationMinutes: 30,
        title: "Sync",
        attendees: [{ name: "Anna", email: "anna@example.com" }],
        blockForSelf: false,
        askedSteps: ["date", "time", "title", "who", "agenda"],
      },
    });
    const menu = runAssistantTurnSync("change", ctx(AFTERNOON_NOW), { focus });
    focus = nextConversationState(focus, menu);
    const subject = runAssistantTurnSync("change_title", ctx(AFTERNOON_NOW), { focus });
    focus = nextConversationState(focus, subject);
    expect(focus.meetingDraft?.step).toBe("title");
    expect(subject.message.text).toMatch(/what'?s the meeting about|worum geht/i);
    const done = runAssistantTurnSync("Board prep", ctx(AFTERNOON_NOW), { focus });
    expect(done.meetingDraft?.step).toBe("summary");
    expect(done.meetingDraft?.title).toBe("Board prep");
    expect(done.meetingDraft?.date).toBe("2026-12-04");
    expect(done.meetingDraft?.start).toBe("15:30");
    expect(done.meetingDraft?.attendees?.map((a) => a.name)).toEqual(["Anna"]);
  });
});
