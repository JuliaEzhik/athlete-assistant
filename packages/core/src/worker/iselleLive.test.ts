/**
 * Conversation-level checks for cursor_improve_from_testing.md (§§1–6, 8, 11).
 */
import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState } from "./conversationState.ts";
import { parseBriefingDateArg } from "./tools/briefingFollowUp.ts";

const ANCHOR = new Date("2026-12-07T06:45:00.000Z"); // Mon 7 Dec 07:45 Berlin
const NOON = new Date("2026-12-07T11:30:00.000Z"); // 12:30 Berlin

function seedCtx(now = ANCHOR) {
  const seed = generateSeed({ anchor: now, fresh: true });
  const events = [...seed.googleEvents, ...seed.microsoftEvents];
  return {
    messages: [...seed.googleMessages, ...seed.microsoftMessages],
    bodies: seed.bodies,
    events,
    conflicts: detectConflicts(events),
    now,
    timeZone: "Europe/Berlin" as const,
  };
}

describe("iselle live testing (§1 vague / help)", () => {
  it("1 briefing → hmm/help/asdf/tomorrow never draft_reply", () => {
    const ctx = seedCtx();
    const brief = runAssistantTurnSync("What's urgent today?", ctx);
    let focus = nextConversationState(undefined, brief);
    for (const text of ["hmm", "help", "asdfgh", "tomorrow"]) {
      const out = runAssistantTurnSync(text, ctx, { focus });
      expect(out.actionCards.length, text).toBe(0);
      expect(out.toolUsed, text).not.toBe("draft_reply");
      if (text === "hmm" || text === "asdfgh") {
        expect(out.message.text, text).toMatch(/not sure|nicht sicher|plan|Posteingang|inbox/i);
      }
      if (text === "help") {
        expect(out.message.text, text).toMatch(/chief of staff|Assistentin|triage|brief/i);
      }
    }
  });

  it("2 inbox summarize is read-only with senders", () => {
    const ctx = seedCtx();
    const need = runAssistantTurnSync("what needs me in my inbox?", ctx);
    expect(need.actionCards.length).toBe(0);
    let focus = nextConversationState(undefined, need);
    for (const text of ["summarize my inbox", "Fass meine Mails zusammen"]) {
      const out = runAssistantTurnSync(text, ctx, { focus });
      expect(out.actionCards.length, text).toBe(0);
      expect(out.toolUsed, text).not.toBe("draft_reply");
      expect(out.message.text, text).toMatch(/need you|brauchen|Inbox|Posteingang|@|\w+ —/i);
    }
  });
});

describe("iselle live testing (§2 pending / §6 DE)", () => {
  it("4–5 clarify → help / small talk, not briefing", () => {
    const ctx = seedCtx();
    const hmm = runAssistantTurnSync("hmm", ctx);
    let focus = nextConversationState(undefined, hmm);
    const help = runAssistantTurnSync("what can you do?", ctx, { focus });
    expect(help.message.text).toMatch(/chief of staff|triage|brief/i);
    expect(help.message.text).not.toMatch(/Protect:|Squad logistics|Most important/i);

    focus = nextConversationState(focus, help);
    const deHelp = runAssistantTurnSync("Was kannst du?", ctx, { focus });
    expect(deHelp.message.text).toMatch(/Assistentin|Mails|Termine|freigeben/i);

    const thanks = runAssistantTurnSync("Danke dir", ctx);
    focus = nextConversationState(undefined, thanks);
    const small = runAssistantTurnSync("Wie geht's?", ctx, { focus });
    expect(small.message.text).toMatch(/Gut|danke|helfen|Tagesplan|Posteingang/i);
    expect(small.message.text).not.toMatch(/Protect:|Squad logistics/i);
  });

  it("24 greetings and thanks match language", () => {
    const ctx = seedCtx();
    const hallo = runAssistantTurnSync("Hallo", ctx);
    expect(hallo.actionCards.length).toBe(0);
    expect(hallo.message.text).toMatch(/Assistentin|triagiere|freigeben/i);

    const gm = runAssistantTurnSync("Guten Morgen", ctx);
    expect(gm.message.text).toMatch(/Assistentin|Ich bin/i);

    const danke = runAssistantTurnSync("Danke dir", ctx);
    expect(danke.message.text).toMatch(/Gern|melde/i);
  });

  it("25 Welche Mails brauchen mich?", () => {
    const out = runAssistantTurnSync("Welche Mails brauchen mich?", seedCtx());
    expect(out.actionCards.length).toBe(0);
    expect(out.message.text).toMatch(/warten|Mails|needs_you|@/i);
  });
});

describe("iselle live testing (§3 free / week / day)", () => {
  it("7–8 am I free Thursday / Wednesday", () => {
    const free = runAssistantTurnSync("am I free Thursday 3pm?", seedCtx());
    expect(free.toolUsed).toBe("check_attendee_availability");
    expect(free.message.text).toMatch(/Yes|free|Ja|frei|15:00|Thursday|Do/i);

    const busy = runAssistantTurnSync("am I free Wednesday at 15:30?", seedCtx());
    expect(busy.message.text).toMatch(/No|Nein|overlap|überschneid|Physio|ApexWear|medical/i);
  });

  it("9 week overview", () => {
    for (const text of ["what does my week look like?", "Wann habe ich diese Woche Zeit?"]) {
      const out = runAssistantTurnSync(text, seedCtx());
      expect(out.toolUsed, text).not.toBe("prioritize_emails");
      expect(out.toolUsed, text).not.toBe("draft_reply");
      // Week briefing (or availability) — never a ranked “Most important” steal
      expect(out.message.text, text).not.toMatch(/^Most important:/i);
    }
  });

  it("11 when am I free today at noon", () => {
    const out = runAssistantTurnSync("when am I free today?", seedCtx(NOON));
    expect(out.toolUsed).toBe("check_attendee_availability");
    expect(out.message.text).toMatch(/free|frei/i);
  });
});

describe("iselle live testing (§8 dates)", () => {
  it("30–33 parseBriefingDateArg", () => {
    expect(parseBriefingDateArg("last Wednesday", ANCHOR)).toBe("2026-12-02");
    expect(parseBriefingDateArg("24. Dezember", ANCHOR)).toBe("2026-12-24");
    expect(parseBriefingDateArg("on December 24", ANCHOR)).toBe("2026-12-24");
    expect(parseBriefingDateArg("übermorgen", ANCHOR)).toBe("2026-12-09");
    expect(parseBriefingDateArg("day after tomorrow", ANCHOR)).toBe("2026-12-09");
    expect(parseBriefingDateArg("what's on next Friday?", ANCHOR)).toBe("2026-12-11");
  });

  it("6 übermorgen after clarify stays DE day plan", () => {
    const ctx = seedCtx();
    const first = runAssistantTurnSync("Bin ich am Donnerstag um 15 Uhr frei?", ctx);
    let focus = nextConversationState(undefined, first);
    const out = runAssistantTurnSync("Was habe ich übermorgen?", ctx, { focus });
    expect(out.message.text).toMatch(/9\.?\s*Dez|Mittwoch|Wed|9 Dec|übermorgen|2026-12-09/i);
    expect(out.message.text).not.toMatch(/assumed you meant yesterday/i);
  });
});

describe("iselle live testing (§11 topic switch)", () => {
  it("42 pending track → next meeting brief", () => {
    const ctx = seedCtx();
    const track = runAssistantTurnSync("Track reply on the sponsor email", ctx);
    let focus = nextConversationState(undefined, track);
    expect(focus.pendingTrackReply || track.pendingTrackReply).toBeTruthy();
    const brief = runAssistantTurnSync("Brief me for my next meeting", ctx, { focus });
    expect(brief.toolUsed).toBe("prep_next_meeting");
    focus = nextConversationState(focus, brief);
    expect(focus.pendingTrackReply).toBeFalsy();
  });
});
