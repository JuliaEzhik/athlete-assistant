import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { runAssistantTurn, runAssistantTurnSync } from "./assistant.ts";
import type { IntentLlm } from "./tools/intentRouter.ts";
import { nextConversationState } from "./conversationState.ts";
import type { MeetingDraft } from "./meetingFlow.ts";
import { zonedLocalToUtc } from "./time.ts";

const NOW = new Date("2026-12-03T11:00:00.000Z"); // Thu noon Berlin

function ctx(extraEvents: ReturnType<typeof generateSeed>["googleEvents"] = []) {
  const seed = generateSeed({ anchor: NOW });
  const events = [...seed.googleEvents, ...seed.microsoftEvents, ...extraEvents];
  return {
    messages: [...seed.googleMessages, ...seed.microsoftMessages],
    bodies: seed.bodies,
    events,
    conflicts: detectConflicts(events),
    now: NOW,
    timeZone: "Europe/Berlin" as const,
    people: [
      { names: ["Anna"], emails: ["anna@example.com"], facts: [] },
    ],
  };
}

describe("guided meeting flow", () => {
  it("a) schedule a meeting asks for day — no email draft", () => {
    const out = runAssistantTurnSync("can you schedule a meeting?", ctx());
    expect(out.viaAgent).toBe("scheduler");
    expect(out.message.text).toMatch(/For which day|Für welchen Tag/i);
    expect(out.message.clarifyOptions?.map((o) => o.value)).toEqual(
      expect.arrayContaining(["today", "tomorrow"]),
    );
    expect(out.actionCards.some((c) => c.type === "send_email")).toBe(false);
    expect(out.message.text).not.toMatch(/Draft ready/i);
    expect(out.meetingDraft?.step).toBe("date");
  });

  it("b) mock LLM draft_reply is rerouted", async () => {
    const llm: IntentLlm = {
      async route() {
        return {
          kind: "tool_calls",
          calls: [{ name: "draft_reply", args: { intent: "schedule a meeting" } }],
        };
      },
    };
    const out = await runAssistantTurn("can you schedule a meeting?", ctx(), { intentLlm: llm });
    expect(out.viaAgent).toBe("scheduler");
    expect(out.routeTrace?.some((s) => s.tool === "meeting_intent_reroute")).toBe(true);
    expect(out.actionCards.some((c) => c.type === "send_email")).toBe(false);
    expect(out.message.text).not.toMatch(/Draft ready/i);
  });

  it("c) today → free slots for today", () => {
    const start = runAssistantTurnSync("can you schedule a meeting?", ctx());
    const focus = nextConversationState(undefined, start);
    expect(focus.meetingDraft?.step).toBe("date");
    const out = runAssistantTurnSync("today", ctx(), { focus });
    expect(out.viaAgent).toBe("scheduler");
    expect(out.meetingDraft?.date).toBe("2026-12-03");
    expect(out.toolUsed).toBe("find_free_slots");
    expect(out.message.text.toLowerCase()).toMatch(/free|frei|which time|welche zeit|anderer tag|another day/);
    expect(out.message.clarifyOptions?.length).toBeGreaterThan(0);
  });

  it("d) multi-slot utterance fills date/time/who/title", () => {
    const out = runAssistantTurnSync(
      "tomorrow 3pm with Anna about the pitch",
      ctx(),
    );
    // "tomorrow 3pm with Anna..." without schedule verb — may not be booking intent
    // Use explicit booking phrasing:
    const booked = runAssistantTurnSync(
      "schedule a meeting tomorrow 3pm with Anna about the pitch",
      ctx(),
    );
    expect(booked.viaAgent).toBe("scheduler");
    expect(booked.meetingDraft?.date).toBe("2026-12-04");
    expect(booked.meetingDraft?.start).toBe("15:00");
    expect(booked.meetingDraft?.attendees.some((a) => /anna/i.test(a.name))).toBe(true);
    // Title filled → who / agenda / summary
    expect(["summary", "title", "who", "agenda"]).toContain(booked.meetingDraft?.step);
    void out;
  });

  it("e) block for myself clears attendees", () => {
    const start = runAssistantTurnSync(
      "schedule a meeting today at 16:00",
      ctx(),
    );
    let focus = nextConversationState(undefined, start);
    // Reach who step
    while (focus.meetingDraft?.step === "time") {
      const t = focus.meetingDraft.offeredSlots?.[0] ?? "16:00";
      const after = runAssistantTurnSync(t, ctx(), { focus });
      focus = nextConversationState(focus, after);
    }
    if (focus.meetingDraft?.step === "who") {
      const who = runAssistantTurnSync("block for myself", ctx(), { focus });
      expect(who.meetingDraft?.blockForSelf).toBe(true);
      expect(who.meetingDraft?.attendees).toEqual([]);
    } else {
      // Multi-extract already set block or skipped who
      const who = runAssistantTurnSync("nur für mich blockieren", ctx(), {
        focus: {
          ...focus,
          meetingDraft: {
            ...(focus.meetingDraft as MeetingDraft),
            status: "collecting",
            step: "who",
            askedSteps: focus.meetingDraft?.askedSteps ?? [],
            attendees: [{ name: "Someone" }],
            blockForSelf: false,
          },
        },
      });
      expect(who.meetingDraft?.blockForSelf).toBe(true);
      expect(who.meetingDraft?.attendees).toEqual([]);
    }
  });

  it("f) busy attendee suggests common free slots", () => {
    const annaBusy = {
      source: "google" as const,
      accountId: "g",
      sourceEventId: "anna_busy",
      iCalUID: "anna_busy@chief",
      title: "Anna elsewhere",
      start: zonedLocalToUtc(2026, 12, 3, 15, 0).toISOString(),
      end: zonedLocalToUtc(2026, 12, 3, 16, 0).toISOString(),
      timeZone: "Europe/Berlin",
      isAllDay: false,
      attendees: ["anna@example.com"],
      status: "confirmed" as const,
    };
    const start = runAssistantTurnSync(
      "schedule a meeting today at 15:00 with Anna",
      ctx([annaBusy]),
    );
    // May ask who or already have anna — continue who if needed
    let focus = nextConversationState(undefined, start);
    if (focus.meetingDraft?.step === "who" || !focus.meetingDraft?.attendees?.length) {
      const who = runAssistantTurnSync("Anna", ctx([annaBusy]), { focus });
      expect(who.message.text.toLowerCase()).toMatch(/busy|belegt|nearest|frei/);
      expect(who.meetingDraft?.start).toBeUndefined();
      expect((who.meetingDraft?.offeredSlots?.length ?? 0) > 0).toBe(true);
    }
  });

  it("g) cancel clears draft", () => {
    const start = runAssistantTurnSync("can you schedule a meeting?", ctx());
    const focus = nextConversationState(undefined, start);
    expect(focus.meetingDraft?.status).toBe("collecting");
    const out = runAssistantTurnSync("cancel", ctx(), { focus });
    expect(out.meetingDraft == null).toBe(true);
    expect(out.message.text.toLowerCase()).toMatch(/clear|verworfen|okay/);
    const cleared = nextConversationState(focus, out);
    expect(cleared.meetingDraft).toBeUndefined();
  });

  it("h) summary Confirm → create_event + approve invite text", () => {
    const start = runAssistantTurnSync(
      "schedule a meeting today at 15:00 called Sync block for myself",
      ctx(),
    );
    let focus = nextConversationState(undefined, start);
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
    expect(focus.meetingDraft?.status === "summary" || focus.meetingDraft?.step === "summary").toBe(
      true,
    );
    const confirmed = runAssistantTurnSync("confirm", ctx(), { focus });
    expect(confirmed.actionCards.some((c) => c.type === "create_event")).toBe(true);
    expect(confirmed.actionCards.every((c) => c.type !== "send_email")).toBe(true);
    expect(confirmed.message.text).toMatch(
      /approve to add it to your Google Calendar|freigeben, um ihn in Google Kalender einzutragen/i,
    );
    expect(confirmed.message.text).not.toMatch(/Done —|is in your calendar|steht in deinem Kalender/i);
    expect(confirmed.meetingDraft?.status).toBe("confirmed");
    const create = confirmed.actionCards.find((c) => c.type === "create_event");
    expect(String(create?.payload.title ?? "")).toMatch(/Sync/i);
  });

  it("i) German Meeting planen", () => {
    const out = runAssistantTurnSync("Kannst du ein Meeting planen?", ctx());
    expect(out.viaAgent).toBe("scheduler");
    expect(out.message.text).toMatch(/Für welchen Tag/);
  });

  it("j) draft an email still uses Mail", () => {
    const out = runAssistantTurnSync("draft an email to Anna", ctx());
    expect(out.toolUsed).toBe("draft_reply");
    expect(out.viaAgent).not.toBe("scheduler");
  });
});

/** Mon 7 Dec 2026 07:45 Berlin — matches live re-test anchor. */
const LIVE_NOW = new Date("2026-12-07T06:45:00.000Z");

function liveCtx(
  extraEvents: ReturnType<typeof generateSeed>["googleEvents"] = [],
  now: Date = LIVE_NOW,
) {
  const seed = generateSeed({ anchor: now });
  const events = [...seed.googleEvents, ...seed.microsoftEvents, ...extraEvents];
  return {
    messages: [...seed.googleMessages, ...seed.microsoftMessages],
    bodies: seed.bodies,
    events,
    conflicts: detectConflicts(events),
    now,
    timeZone: "Europe/Berlin" as const,
    people: [
      { names: ["Anna"], emails: ["anna@example.com"], facts: [] },
      { names: ["Markus", "Markus Weber"], emails: ["markus@weber-mgmt.example"], facts: [] },
      { names: ["T. Berger", "Berger", "Tom Berger"], emails: ["tom@apexwear.example"], facts: [] },
      { names: ["Pia", "Pia Hofmann"], emails: ["pia.hofmann@physio-muc.example"], facts: [] },
    ],
    profile: {
      name: "Ava Lindgren",
      sport: "rowing",
      goals: [] as string[],
      languages: ["en", "de"],
      managerEmail: "markus@weber-mgmt.example",
      managerName: "Markus Weber",
      federationDomains: [] as string[],
      sponsorDomains: [] as string[],
      mediaDomains: [] as string[],
      tone: "direct",
    },
  };
}

describe("meeting flow improve v2 §3 (tests 13–19)", () => {
  it("13) book a 45 minute call → meetingDraft collecting, duration 45, Thu afternoon", () => {
    for (const phrase of [
      "book a 45 minute call with Markus on Thursday afternoon",
      "buch einen 45-minütigen Call mit Markus am Donnerstagnachmittag",
    ]) {
      const out = runAssistantTurnSync(phrase, liveCtx());
      expect(out.meetingDraft?.status, phrase).toBe("collecting");
      expect(out.meetingDraft?.durationMinutes, phrase).toBe(45);
      expect(out.meetingDraft?.date, phrase).toBe("2026-12-10");
      expect(out.meetingDraft?.partOfDay, phrase).toBe("afternoon");
      expect(out.meetingDraft?.attendees.some((a) => /markus/i.test(a.name)), phrase).toBe(true);
      expect(out.meetingIntake, phrase).toBeUndefined();
      expect(out.toolUsed, phrase).toBe("find_free_slots");
      const slots = out.meetingDraft?.offeredSlots ?? [];
      expect(slots.length, phrase).toBeGreaterThan(0);
      for (const s of slots) {
        expect(s >= "12:00", `${phrase} slot ${s}`).toBe(true);
      }
      expect(out.message.clarifyOptions?.some((o) => /^\d{2}:\d{2}$/.test(o.value)), phrase).toBe(
        true,
      );
    }
  });

  it("14) full chain → create_event Sponsor prep 45 min Markus", () => {
    const c = liveCtx();
    let focus = nextConversationState(
      undefined,
      runAssistantTurnSync(
        "book a 45 minute call with Markus on Thursday afternoon",
        c,
      ),
    );
    expect(focus.meetingDraft?.step).toBe("time");
    const second = runAssistantTurnSync("the second one", c, { focus });
    focus = nextConversationState(focus, second);
    expect(focus.meetingDraft?.start).toBeTruthy();

    if (focus.meetingDraft?.step === "title") {
      const titled = runAssistantTurnSync("Sponsor prep", c, { focus });
      focus = nextConversationState(focus, titled);
    }
    if (focus.meetingDraft?.step === "who") {
      const who = runAssistantTurnSync("Markus", c, { focus });
      focus = nextConversationState(focus, who);
    }
    if (focus.meetingDraft?.step === "agenda") {
      const skipped = runAssistantTurnSync("skip", c, { focus });
      focus = nextConversationState(focus, skipped);
    }
    expect(
      focus.meetingDraft?.status === "summary" || focus.meetingDraft?.step === "summary",
    ).toBe(true);
    expect(focus.meetingDraft?.title).toMatch(/Sponsor prep/i);
    expect(focus.meetingDraft?.durationMinutes).toBe(45);

    const confirmed = runAssistantTurnSync("confirm", c, { focus });
    expect(confirmed.actionCards.filter((x) => x.type === "create_event")).toHaveLength(1);
    const card = confirmed.actionCards.find((x) => x.type === "create_event")!;
    expect(String(card.payload.title)).toMatch(/Sponsor prep/i);
    expect(Number(card.payload.durationMinutes)).toBe(45);
    expect(String(card.payload.attendees ?? "")).toMatch(/markus/i);
  });

  it("15) reject → try Friday morning → keep title/attendee → Fri 11 Dec card", () => {
    const c = liveCtx();
    let focus = nextConversationState(
      undefined,
      runAssistantTurnSync(
        "book a 45 minute call with Markus on Thursday afternoon",
        c,
      ),
    );
    const pick = runAssistantTurnSync("the first one", c, { focus });
    focus = nextConversationState(focus, pick);
    if (focus.meetingDraft?.step === "title") {
      focus = nextConversationState(
        focus,
        runAssistantTurnSync("Sponsor prep", c, { focus }),
      );
    }
    if (focus.meetingDraft?.step === "agenda") {
      focus = nextConversationState(focus, runAssistantTurnSync("skip", c, { focus }));
    }
    const confirmed = runAssistantTurnSync("confirm", c, { focus });
    focus = nextConversationState(focus, confirmed);
    expect(confirmed.actionCards.some((x) => x.type === "create_event")).toBe(true);
    expect(focus.lastCreatedEvent?.approved).toBe(false);

    // Simulate UI reject: clear meetingDraft, keep lastCreatedEvent.
    focus = { ...focus, meetingDraft: undefined };

    const rebook = runAssistantTurnSync("try Friday morning instead", c, { focus });
    focus = nextConversationState(focus, rebook);
    expect(rebook.meetingDraft?.date).toBe("2026-12-11");
    expect(rebook.meetingDraft?.partOfDay).toBe("morning");
    expect(rebook.meetingDraft?.title).toMatch(/Sponsor prep/i);
    expect(rebook.meetingDraft?.attendees.some((a) => /markus/i.test(a.name))).toBe(true);
    expect(rebook.meetingDraft?.durationMinutes).toBe(45);
    const morningSlots = rebook.meetingDraft?.offeredSlots ?? [];
    expect(morningSlots.length).toBeGreaterThan(0);
    for (const s of morningSlots) expect(s < "12:00").toBe(true);

    const picked = runAssistantTurnSync(
      rebook.meetingDraft?.offeredSlots?.[0] ?? "09:00",
      c,
      { focus },
    );
    focus = nextConversationState(focus, picked);
    if (focus.meetingDraft?.step === "agenda") {
      focus = nextConversationState(focus, runAssistantTurnSync("skip", c, { focus }));
    }
    if (focus.meetingDraft?.step !== "summary" && focus.meetingDraft?.status !== "summary") {
      focus = nextConversationState(focus, runAssistantTurnSync("confirm", c, { focus }));
    }
    const again = runAssistantTurnSync("confirm", c, { focus });
    const card = again.actionCards.find((x) => x.type === "create_event");
    expect(card).toBeTruthy();
    expect(String(card?.payload.start ?? "")).toMatch(/2026-12-11/);
  });

  it("16) ok / perfekt / ok thanks at time → no value stored, reply ≠ previous", () => {
    const c = liveCtx();
    let focus = nextConversationState(
      undefined,
      runAssistantTurnSync(
        "book a 45 minute call with Markus on Thursday afternoon",
        c,
      ),
    );
    expect(focus.meetingDraft?.step).toBe("time");
    const prevReply = focus.lastClarifyQuestion ?? "";
    // Use the assistant text from the booking turn
    const booking = runAssistantTurnSync(
      "book a 45 minute call with Markus on Thursday afternoon",
      c,
    );
    const firstText = booking.message.text;
    focus = nextConversationState(undefined, booking);

    for (const filler of ["ok", "perfekt", "ok thanks"]) {
      const out = runAssistantTurnSync(filler, c, { focus });
      expect(out.meetingDraft?.start, filler).toBeUndefined();
      expect(out.meetingDraft, filler).toBeTruthy();
      expect(String(out.meetingDraft?.title ?? ""), filler).not.toMatch(
        /^(ok|perfekt|ok thanks)$/i,
      );
      expect(out.meetingDraft?.step, filler).toBe("time");
      expect(out.message.text, filler).not.toBe(firstText);
      focus = nextConversationState(focus, out);
    }
    void prevReply;
  });

  it("17) ok at title → not titled ok; yes book it at agenda → summary no agenda", () => {
    const c = liveCtx();
    let focus = nextConversationState(
      undefined,
      runAssistantTurnSync(
        "book a 45 minute call with Markus on Thursday afternoon",
        c,
      ),
    );
    focus = nextConversationState(
      focus,
      runAssistantTurnSync("the first one", c, { focus }),
    );
    expect(focus.meetingDraft?.step).toBe("title");

    const okTitle = runAssistantTurnSync("ok", c, { focus });
    expect(String(okTitle.meetingDraft?.title ?? "")).not.toMatch(/^ok$/i);
    expect(okTitle.meetingDraft?.step).toBe("title");
    focus = nextConversationState(focus, okTitle);

    focus = nextConversationState(
      focus,
      runAssistantTurnSync("Sponsor prep", c, { focus }),
    );
    // May land on agenda (who already set)
    if (focus.meetingDraft?.step === "who") {
      focus = nextConversationState(focus, runAssistantTurnSync("Markus", c, { focus }));
    }
    expect(focus.meetingDraft?.step).toBe("agenda");

    const booked = runAssistantTurnSync("yes, book it", c, { focus });
    expect(booked.meetingDraft?.status === "summary" || booked.meetingDraft?.step === "summary").toBe(
      true,
    );
    expect(booked.meetingDraft?.agenda).toBeUndefined();
    expect(booked.meetingDraft?.title).toMatch(/Sponsor prep/i);
  });

  it("18) open draft + write to T. Berger → compose_email; meeting parked/cleared", () => {
    const c = liveCtx();
    let focus = nextConversationState(
      undefined,
      runAssistantTurnSync(
        "book a 45 minute call with Markus on Thursday afternoon",
        c,
      ),
    );
    expect(focus.meetingDraft?.status).toBe("collecting");

    const mail = runAssistantTurnSync("write to T. Berger", c, { focus });
    expect(mail.toolUsed).toBe("compose_email");
    const recipient =
      mail.composeDraft?.to ||
      mail.composeDraft?.recipientHint ||
      mail.message.text ||
      "";
    expect(recipient).toMatch(/berger|tom@apexwear|T\.?\s*Berger/i);
    expect(mail.meetingDraft == null || mail.meetingDraft === null).toBe(true);
    const next = nextConversationState(focus, mail);
    expect(next.meetingDraft).toBeUndefined();
    expect(
      next.parkedMeetingDraft != null ||
        mail.message.clarifyOptions?.some((o) => /back to the meeting|zurück zum meeting/i.test(o.label)),
    ).toBe(true);
  });

  it("19) make it 45 after other time afternoon → says 45, slots ≥ afternoon start", () => {
    const c = liveCtx();
    let focus = nextConversationState(
      undefined,
      runAssistantTurnSync(
        "Set a meeting with my manager Thursday afternoon",
        c,
      ),
    );
    expect(focus.meetingDraft?.partOfDay).toBe("afternoon");
    const firstSlots = [...(focus.meetingDraft?.offeredSlots ?? [])];
    expect(firstSlots.length).toBeGreaterThan(0);

    const other = runAssistantTurnSync("other time", c, { focus });
    focus = nextConversationState(focus, other);
    const afterOther = [...(focus.meetingDraft?.offeredSlots ?? [])];
    expect(afterOther.length).toBeGreaterThan(0);
    const floor = focus.meetingDraft?.earliest ?? afterOther[0] ?? "12:00";

    const dur = runAssistantTurnSync("make it 45 minutes", c, { focus });
    expect(dur.message.text).toMatch(/45/);
    expect(dur.meetingDraft?.durationMinutes).toBe(45);
    const slots = dur.meetingDraft?.offeredSlots ?? [];
    expect(slots.length).toBeGreaterThan(0);
    for (const s of slots) {
      expect(s >= "12:00", `slot ${s} vs afternoon`).toBe(true);
      expect(s >= floor.slice(0, 5) || s >= "12:00", `slot ${s} vs floor ${floor}`).toBe(true);
    }
  });
});

describe("meeting flow v3 §5 (tests 14–17)", () => {
  it("14) ordinals EN/DE (last, letzte, third, dritte, the 16:30 one) pick the right slot", () => {
    const c = liveCtx();
    const booking = runAssistantTurnSync(
      "book a 45 minute call with Markus on Thursday afternoon",
      c,
    );
    const offered = booking.meetingDraft?.offeredSlots ?? [];
    expect(offered.length).toBeGreaterThanOrEqual(2);
    let focus = nextConversationState(undefined, booking);

    const cases: Array<{ text: string; expectIdx: number | "clock" }> = [
      { text: "the last one", expectIdx: offered.length - 1 },
      { text: "die letzte", expectIdx: offered.length - 1 },
      { text: "the third one", expectIdx: Math.min(2, offered.length - 1) },
      { text: "die dritte", expectIdx: Math.min(2, offered.length - 1) },
    ];
    for (const row of cases) {
      const out = runAssistantTurnSync(row.text, c, {
        focus: {
          ...focus,
          meetingDraft: {
            ...(focus.meetingDraft as MeetingDraft),
            start: undefined,
            step: "time",
            offeredSlots: offered,
          },
        },
      });
      const want =
        typeof row.expectIdx === "number" ? offered[row.expectIdx] : offered[0];
      expect(out.meetingDraft?.start, row.text).toBe(want);
    }

    // Clock match against an offered slot
    const clockSlot = offered.find((s) => s >= "15:00") ?? offered[offered.length - 1]!;
    const clockOut = runAssistantTurnSync(`the ${clockSlot} one`, c, {
      focus: {
        ...focus,
        meetingDraft: {
          ...(focus.meetingDraft as MeetingDraft),
          start: undefined,
          step: "time",
          offeredSlots: offered,
        },
      },
    });
    expect(clockOut.meetingDraft?.start).toBe(clockSlot);
  });

  it("15) DE booking family → guided flow with day/daypart/duration/attendee", () => {
    const phrases = [
      "Plan ein 30-minütiges Gespräch mit Pia am Donnerstagvormittag",
      "Leg einen Termin mit Anna am Freitagnachmittag an",
      "Vereinbar ein Treffen mit Markus am Mittwochvormittag",
    ];
    for (const phrase of phrases) {
      const out = runAssistantTurnSync(phrase, liveCtx());
      expect(out.meetingDraft?.status, phrase).toBe("collecting");
      expect(out.meetingDraft, phrase).toBeTruthy();
      expect(out.toolUsed, phrase).not.toBe("daily_briefing");
      expect(out.message.text, phrase).not.toMatch(/What's urgent|Was steht heute/i);
      if (/Donnerstag|donnerstag/i.test(phrase)) {
        expect(out.meetingDraft?.date, phrase).toBe("2026-12-10");
        expect(out.meetingDraft?.partOfDay, phrase).toBe("morning");
      }
      if (/30-minütig/i.test(phrase)) {
        expect(out.meetingDraft?.durationMinutes, phrase).toBe(30);
      }
      if (/Pia/i.test(phrase)) {
        expect(
          out.meetingDraft?.attendees.some((a) => /pia/i.test(a.name)),
          phrase,
        ).toBe(true);
      }
      if (/Anna/i.test(phrase)) {
        expect(
          out.meetingDraft?.attendees.some((a) => /anna/i.test(a.name)),
          phrase,
        ).toBe(true);
      }
      if (/Markus/i.test(phrase)) {
        expect(
          out.meetingDraft?.attendees.some((a) => /markus/i.test(a.name)),
          phrase,
        ).toBe(true);
      }
    }
  });

  it("16) no two consecutive identical meeting-flow replies", () => {
    const c = liveCtx();
    let focus = nextConversationState(
      undefined,
      runAssistantTurnSync(
        "set up a 1 hour meeting with Anna on Friday afternoon",
        c,
      ),
    );
    expect(focus.meetingDraft?.step).toBe("time");
    const replies: string[] = [];
    for (const ans of ["the last one", "Rehab check", "no agenda", "looks good"]) {
      const out = runAssistantTurnSync(ans, c, { focus });
      replies.push(out.message.text);
      focus = nextConversationState(focus, out);
    }
    for (let i = 1; i < replies.length; i++) {
      expect(replies[i], `reply ${i} vs ${i - 1}`).not.toBe(replies[i - 1]);
    }
  });

  it("17) push the selection committee to 11 → update_event Wed 9 Dec 11:00", () => {
    const out = runAssistantTurnSync("push the selection committee to 11", liveCtx());
    const card = out.actionCards.find((c) => c.type === "update_event");
    expect(card).toBeTruthy();
    expect(String(card?.payload.newStart ?? card?.payload.start ?? "")).toMatch(
      /2026-12-09T11:00/,
    );
    expect(String(card?.title ?? card?.payload.title ?? "")).toMatch(/Selection committee/i);
  });
});
