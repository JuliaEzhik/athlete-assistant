import { describe, expect, it } from "vitest";
import type { IntentLlm } from "./tools/intentRouter.ts";
import { runAssistantTurn, runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState } from "./conversationState.ts";
import { zonedLocalToUtc } from "./time.ts";
import type { NormalizedEvent, NormalizedMessage } from "../schemas.ts";
import {
  pickLastResultEvent,
  resolveOrdinalTarget,
  wantsNextMeetingBrief,
} from "./context/lastResult.ts";

const NOW = new Date("2026-12-05T08:00:00.000Z"); // Sat 5 Dec 09:00 Berlin

function evt(
  id: string,
  title: string,
  startH: number,
  startM: number,
  endH: number,
  endM: number,
  day = 5,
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

function msg(id: string, from: string, subject: string): NormalizedMessage {
  return {
    source: "gmail",
    accountId: "g",
    sourceMessageId: id,
    threadId: `t_${id}`,
    from,
    to: ["julia@example.com"],
    cc: [],
    subject,
    snippet: subject,
    receivedAt: NOW.toISOString(),
    labels: ["INBOX", "UNREAD"],
  };
}

const sponsor = evt("sponsor", "Sponsor call", 10, 0, 10, 30);
const sprint = evt("sprint", "Sprint planning", 14, 0, 15, 0);
const mailA = msg("m1", "markus@example.com", "Contract review");
const mailB = msg("m2", "legal@example.com", "NDA follow-up");

function briefCtx(now = NOW) {
  return {
    messages: [mailA, mailB],
    events: [sponsor, sprint],
    conflicts: [],
    now,
    timeZone: "Europe/Berlin" as const,
  };
}

describe("event ordinals + next-meeting brief (#26–35)", () => {
  it("#26 second meeting after briefing → Sprint planning, not email", () => {
    let focus = nextConversationState(undefined, {
      message: { role: "assistant", text: "plan" },
      toolUsed: "daily_briefing",
      briefingDate: "2026-12-05",
      lastResult: {
        kind: "briefing",
        date: "2026-12-05",
        emails: [
          { ordinal: 1, id: "m1", from: mailA.from, subject: mailA.subject },
          { ordinal: 2, id: "m2", from: mailB.from, subject: mailB.subject },
        ],
        events: [
          {
            ordinal: 1,
            id: "sponsor",
            title: "Sponsor call",
            start: "10:00",
            end: "10:30",
          },
          {
            ordinal: 2,
            id: "sprint",
            title: "Sprint planning",
            start: "14:00",
            end: "15:00",
          },
        ],
      },
    });
    for (const text of ["the second one", "der zweite Termin", "the second meeting"]) {
      const out = runAssistantTurnSync(text, briefCtx(), { focus });
      expect(out.toolUsed, text).not.toBe("prioritize_emails");
      expect(
        out.message.text.toLowerCase().includes("sprint") ||
          out.focusedEventId === "sprint" ||
          out.lastResult?.events[0]?.id === "sprint",
        text,
      ).toBe(true);
    }
  });

  it("#27 which email is most important still ranks emails", () => {
    const focus = nextConversationState(undefined, {
      message: { role: "assistant", text: "plan" },
      toolUsed: "daily_briefing",
      lastResult: {
        kind: "briefing",
        date: "2026-12-05",
        emails: [
          { ordinal: 1, id: "m1", from: mailA.from, subject: mailA.subject, bucket: "needs_you" },
          { ordinal: 2, id: "m2", from: mailB.from, subject: mailB.subject },
        ],
        events: [
          { ordinal: 1, id: "sponsor", title: "Sponsor call", start: "10:00" },
          { ordinal: 2, id: "sprint", title: "Sprint planning", start: "14:00" },
        ],
      },
    });
    const out = runAssistantTurnSync("which email is most important", briefCtx(), { focus });
    expect(out.toolUsed).toBe("prioritize_emails");
    expect(out.message.text.toLowerCase()).toMatch(/email|mail|contract|markus|legal/);
  });

  it("#28 move the second one → Sprint planning event id", () => {
    const focus = nextConversationState(undefined, {
      message: { role: "assistant", text: "plan" },
      toolUsed: "daily_briefing",
      lastResult: {
        kind: "briefing",
        date: "2026-12-05",
        emails: [
          { ordinal: 1, id: "m1", from: mailA.from, subject: mailA.subject },
          { ordinal: 2, id: "m2", from: mailB.from, subject: mailB.subject },
        ],
        events: [
          { ordinal: 1, id: "sponsor", title: "Sponsor call", start: "10:00" },
          { ordinal: 2, id: "sprint", title: "Sprint planning", start: "14:00" },
        ],
      },
    });
    for (const text of [
      "move the second one to 16:00",
      "verschieb den zweiten auf 16 Uhr",
    ]) {
      const out = runAssistantTurnSync(text, briefCtx(), { focus });
      expect(out.toolUsed, text).toBe("move_meeting");
      const card = out.actionCards.find((c) => c.type === "update_event");
      expect(card?.payload.eventId, text).toBe("sprint");
      expect(String(card?.payload.eventId), text).not.toBe("m2");
    }
  });

  it("#29 recap lastResult replaces briefing list", () => {
    const briefFocus = nextConversationState(undefined, {
      message: { role: "assistant", text: "old briefing" },
      toolUsed: "daily_briefing",
      lastResult: {
        kind: "briefing",
        date: "2026-12-05",
        emails: [],
        events: [{ ordinal: 1, id: "sponsor", title: "Sponsor call", start: "10:00" }],
      },
    });
    const recap = runAssistantTurnSync("what happened yesterday", briefCtx(), {
      focus: briefFocus,
    });
    expect(recap.toolUsed).toBe("recap");
    expect(recap.lastResult?.kind).toBe("recap");
    const focus = nextConversationState(briefFocus, recap);
    expect(focus.lastResult?.kind).toBe("recap");
  });

  it("#30 Brief me for my next meeting → Sponsor call", () => {
    expect(wantsNextMeetingBrief("Brief me for my next meeting")).toBe(true);
    const out = runAssistantTurnSync("Brief me for my next meeting", briefCtx());
    expect(out.toolUsed).toBe("prep_next_meeting");
    expect(out.message.text).toMatch(/Sponsor call/i);
    expect(out.message.text.toLowerCase()).not.toMatch(/what would you like to do/);
    expect(out.focusedEventId).toBe("sponsor");
  });

  it("#30 DE brief me für mein nächstes Meeting", () => {
    const out = runAssistantTurnSync("brief me für mein nächstes Meeting", briefCtx());
    expect(out.toolUsed).toBe("prep_next_meeting");
    expect(out.message.text).toMatch(/Sponsor call/i);
    expect(out.message.text).toMatch(/\*\*Wer\*\*|\*\*Worum/i);
  });

  it("#31 in-progress → mention current, brief next (Sprint)", () => {
    const mid = new Date("2026-12-05T09:15:00.000Z"); // 10:15 Berlin
    const out = runAssistantTurnSync("Brief me for my next meeting", briefCtx(mid));
    expect(out.toolUsed).toBe("prep_next_meeting");
    expect(out.message.text).toMatch(/Sponsor call/i);
    expect(out.message.text.toLowerCase()).toMatch(/until|bis|you're in|du bist/);
    expect(out.message.text).toMatch(/Sprint planning/i);
    expect(out.focusedEventId).toBe("sprint");
  });

  it("#32 brief me for the second one → Sprint + focusedEventId", () => {
    const focus = nextConversationState(undefined, {
      message: { role: "assistant", text: "plan" },
      toolUsed: "daily_briefing",
      lastResult: {
        kind: "briefing",
        date: "2026-12-05",
        emails: [
          { ordinal: 1, id: "m1", from: mailA.from, subject: mailA.subject },
          { ordinal: 2, id: "m2", from: mailB.from, subject: mailB.subject },
        ],
        events: [
          { ordinal: 1, id: "sponsor", title: "Sponsor call", start: "10:00" },
          { ordinal: 2, id: "sprint", title: "Sprint planning", start: "14:00" },
        ],
      },
    });
    const out = runAssistantTurnSync("brief me for the second one", briefCtx(), { focus });
    expect(out.toolUsed).toBe("prep_next_meeting");
    expect(out.message.text).toMatch(/Sprint planning/i);
    expect(out.focusedEventId).toBe("sprint");
  });

  it("#33 free slots ordinal → second start", () => {
    const focus = nextConversationState(undefined, {
      message: { role: "assistant", text: "slots" },
      toolUsed: "find_free_slots",
      lastResult: {
        kind: "calendar",
        date: "2026-12-05",
        emails: [],
        events: [
          { ordinal: 1, id: "slot_1100", title: "Free slot", start: "11:00" },
          { ordinal: 2, id: "slot_1130", title: "Free slot", start: "11:30" },
          { ordinal: 3, id: "slot_1300", title: "Free slot", start: "13:00" },
        ],
      },
    });
    const out = runAssistantTurnSync("the second one", briefCtx(), { focus });
    expect(out.message.text).toMatch(/11:30/);
    expect(out.message.text).not.toMatch(/m2|legal|NDA/i);
  });

  it("#34 German canned find_free_slots / set_reminder — no raw ISO", () => {
    const slots = runAssistantTurnSync("freie Termine heute", briefCtx());
    expect(slots.message.text).not.toMatch(/2026-12-05/);
    expect(slots.message.text.toLowerCase()).toMatch(/frei|zeiten|slot/);

    const rem = runAssistantTurnSync("erinner mich morgen ans Training", briefCtx());
    expect(rem.message.text).toMatch(/Erinnerung|Freigeben/i);
    expect(rem.message.text).not.toMatch(/2026-12-/);
  });

  it("resolveOrdinalTarget prefers Termin over email", () => {
    const last = {
      kind: "briefing" as const,
      emails: [
        { ordinal: 1, id: "m1", from: "a", subject: "A" },
        { ordinal: 2, id: "m2", from: "b", subject: "B" },
      ],
      events: [
        { ordinal: 1, id: "sponsor", title: "Sponsor call", start: "10:00" },
        { ordinal: 2, id: "sprint", title: "Sprint planning", start: "14:00" },
      ],
    };
    const hit = resolveOrdinalTarget("der zweite Termin", last);
    expect(hit.kind).toBe("event");
    if (hit.kind === "event") expect(hit.event.id).toBe("sprint");
    expect(pickLastResultEvent(last, 2)?.title).toBe("Sprint planning");
  });

  it("stub LLM general_chat → prep_next_meeting swap", async () => {
    const llm: IntentLlm = {
      async route() {
        return { kind: "tools", calls: [{ name: "general_chat", args: { replyHint: "hmm" } }] };
      },
    };
    const out = await runAssistantTurn("Brief me for my next meeting", briefCtx(), {
      intentLlm: llm,
    });
    expect(out.toolUsed).toBe("prep_next_meeting");
    expect(out.message.text).toMatch(/Sponsor call/i);
  });
});

describe("v9 next-meeting brief (#38–42)", () => {
  const evening = new Date("2026-12-05T19:41:00.000Z"); // Sat 5 Dec 20:41 Berlin
  const standup = evt("standup", "Standup", 9, 0, 10, 30);
  const holiday: NormalizedEvent = {
    ...evt("hol", "Public holiday", 0, 0, 23, 59, 6),
    isAllDay: true,
  };
  const sponsorTomorrow: NormalizedEvent = {
    ...evt("sponsor_tmr", "Sponsor call", 11, 0, 12, 0, 6),
    attendees: ["anna@example.com"],
    description: "Q1 campaign review",
  };
  const annaMail = msg("anna1", "anna@example.com", "Agenda for Q1 campaign");
  annaMail.snippet = "Please review the deck";

  function nextCtx(
    events: NormalizedEvent[],
    messages: NormalizedMessage[] = [annaMail],
    now = evening,
  ) {
    return {
      messages,
      events,
      conflicts: [],
      now,
      timeZone: "Europe/Berlin" as const,
      inbox: messages.map((m) => ({
        messageId: m.sourceMessageId,
        bucket: "needs_you" as const,
        summary: m.snippet,
        deadlines: [] as string[],
        subject: m.subject,
        from: m.from,
        receivedAt: m.receivedAt,
      })),
    };
  }

  it("#38 what should i know about next meeting?", () => {
    expect(wantsNextMeetingBrief("what should i know about next meeting?")).toBe(true);
    const out = runAssistantTurnSync(
      "what should i know about next meeting?",
      nextCtx([standup, holiday, sponsorTomorrow]),
    );
    expect(out.toolUsed).toBe("prep_next_meeting");
    expect(out.message.text).toMatch(/No more meetings today/i);
    expect(out.message.text).toMatch(/Sponsor call/i);
    expect(out.message.text).toMatch(/about Q1 campaign review/i);
    expect(out.message.text).toMatch(/Please review the deck/i);
    expect(out.message.text).not.toMatch(/What would you like to do/i);
    expect(out.focusedEventId).toBe("sponsor_tmr");
    expect(out.lastResult?.emails.some((e) => e.summary)).toBe(true);
  });

  it("#38b description + location + Meet link", () => {
    const withLoc: NormalizedEvent = {
      ...sponsorTomorrow,
      location: "Studio A",
      onlineMeetingUrl: "https://meet.google.com/abc-defg",
    };
    const out = runAssistantTurnSync(
      "what should i know about next meeting?",
      nextCtx([standup, withLoc]),
    );
    expect(out.message.text).toMatch(/about Q1 campaign review/i);
    expect(out.message.text).toMatch(/Studio A/);
    expect(out.message.text).toMatch(/meet\.google\.com/);
    expect(out.message.text).not.toMatch(/No notes saved/i);
  });

  it("#38c empty description + matching briefing → title only, no invented about", () => {
    const bare: NormalizedEvent = {
      ...sponsorTomorrow,
      description: undefined,
    };
    const out = runAssistantTurnSync(
      "what should i know about next meeting?",
      nextCtx([standup, bare]),
    );
    expect(out.message.text).not.toMatch(/about Q1/i);
    expect(out.message.text).not.toMatch(/No notes saved/i);
    expect(out.message.text).toMatch(/Please review the deck/i);
    expect(out.message.text).toMatch(/Sponsor call/);
  });

  it("#38d empty description + no briefing → No notes saved", () => {
    const bare: NormalizedEvent = {
      ...sponsorTomorrow,
      description: undefined,
      attendees: ["nobody@example.com"],
    };
    const invoice = msg("inv", "billing@example.com", "Invoice #99");
    invoice.snippet = "Pay by Friday";
    const out = runAssistantTurnSync(
      "what should i know about next meeting?",
      nextCtx([standup, bare], [invoice]),
    );
    expect(out.message.text).toMatch(/No notes saved in the event/i);
    expect(out.message.text).toMatch(/No matching stored email briefings found/i);
  });

  it("#39 was steht als nächstes an? / what's next?", () => {
    for (const text of ["was steht als nächstes an?", "nächster Termin", "what's next?"]) {
      const out = runAssistantTurnSync(text, nextCtx([standup, holiday, sponsorTomorrow]));
      expect(out.toolUsed, text).toBe("prep_next_meeting");
      expect(out.message.text, text).toMatch(/Sponsor call/i);
      expect(out.toolUsed, text).not.toBe("daily_briefing");
    }
  });

  it("#40 standup in progress → mention then next", () => {
    const mid = new Date("2026-12-05T09:15:00.000Z");
    const out = runAssistantTurnSync(
      "Brief me for my next meeting",
      nextCtx([standup, sponsorTomorrow], [annaMail], mid),
    );
    expect(out.message.text).toMatch(/Standup/i);
    expect(out.message.text).toMatch(/Sponsor call/i);
    expect(out.focusedEventId).toBe("sponsor_tmr");
  });

  it("#41 nothing in 7 days", () => {
    const far = evt("far", "Far away", 11, 0, 12, 0, 20);
    const out = runAssistantTurnSync(
      "what should i know about next meeting?",
      nextCtx([standup, far]),
    );
    expect(out.message.text).toMatch(/no meetings in the next 7 days/i);
  });

  it("#42 Gemini What would you like to do?. → still briefs / chips", async () => {
    const llm: IntentLlm = {
      async route() {
        return { kind: "text", text: "What would you like to do?." };
      },
    };
    const out = await runAssistantTurn(
      "what should i know about next meeting?",
      nextCtx([standup, holiday, sponsorTomorrow]),
      { intentLlm: llm },
    );
    expect(out.toolUsed).toBe("prep_next_meeting");
    expect(out.message.text).toMatch(/Sponsor call/i);
    expect(out.message.text).not.toMatch(/What would you like to do\?\./);

    const cold = await runAssistantTurn("hmm", nextCtx([sponsorTomorrow]), {
      intentLlm: {
        async route() {
          return { kind: "text", text: "What would you like to do?." };
        },
      },
    });
    expect(cold.message.text).not.toMatch(/^What would you like to do\?\.\s*$/);
    expect(cold.message.clarifyOptions?.length).toBeGreaterThanOrEqual(2);
  });
});

describe("nextMeetingBrief unit", () => {
  it("wantsNextMeetingBrief table", async () => {
    const { wantsNextMeetingBrief: w } = await import("./nextMeetingBrief.ts");
    expect(w("what should i know about next meeting?")).toBe(true);
    expect(w("was steht als nächstes an?")).toBe(true);
    expect(w("what's next?")).toBe(true);
    expect(w("nächster Termin")).toBe(true);
    expect(w("hello")).toBe(false);
  });
});

