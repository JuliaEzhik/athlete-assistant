import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState } from "./conversationState.ts";
import { draftReply } from "./draftReply.ts";
import { parseComposeSlots, wantsComposeEmail } from "./composeEmail.ts";
import { parseReminderSlots } from "./tools/regexFallback.ts";

const ANCHOR = new Date("2026-12-07T06:45:00Z");

function ctx() {
  const seed = generateSeed({ anchor: ANCHOR, fresh: true });
  const events = [...seed.googleEvents, ...seed.microsoftEvents];
  return {
    messages: [...seed.googleMessages, ...seed.microsoftMessages],
    bodies: seed.bodies,
    events,
    conflicts: detectConflicts(events),
    now: ANCHOR,
    timeZone: "Europe/Berlin" as const,
  };
}

describe("improve from testing §§7,9,10,11", () => {
  it("26 when is ApexWear call", () => {
    const out = runAssistantTurnSync("when is the ApexWear call?", ctx());
    expect(out.message.text).toMatch(/Wed|9 Dec|15:30/i);
    expect(out.message.text).toMatch(/Physio|medical/i);
    expect(out.actionCards.length).toBe(0);
  });

  it("27 move physio Wed to Thu", () => {
    const out = runAssistantTurnSync("move the physio on Wednesday to Thursday", ctx());
    const card = out.actionCards.find((c) => c.type === "update_event");
    if (card) {
      expect(String(card.title ?? "") + String((card.payload as { title?: string })?.title ?? "")).toMatch(
        /Physio/i,
      );
      expect(JSON.stringify(card.payload)).toMatch(/2026-12-10/);
    } else {
      expect(out.message.text + JSON.stringify(out.message.clarifyOptions)).toMatch(/Physio|Thursday|10/i);
    }
  });

  it("28 cancel squad Thursday", () => {
    const out = runAssistantTurnSync("cancel the squad meeting on Thursday", ctx());
    const card = out.actionCards.find((c) => c.type === "update_event");
    expect(card).toBeTruthy();
    expect(JSON.stringify(card)).toMatch(/Squad/i);
  });

  it("29 rename ApexWear", () => {
    const out = runAssistantTurnSync("rename the ApexWear call to ApexWear contract call", ctx());
    const card = out.actionCards.find((c) => c.type === "update_event");
    expect(card).toBeTruthy();
    expect(JSON.stringify(card!.payload)).toMatch(/contract call/i);
  });

  it("34 selection email", () => {
    const out = runAssistantTurnSync("what does the selection email say?", ctx());
    expect(out.toolUsed).toBe("read_email");
    expect(out.message.text).toMatch(/Nominierungsfragebogen/i);
  });

  it("35 ApexWear reply greeting Tom", () => {
    const c = ctx();
    const msg = c.messages.find((m) => /apexwear spring/i.test(m.subject))!;
    const d = draftReply({
      message: msg,
      body: c.bodies?.[msg.sourceMessageId],
      intent: "accept",
    });
    expect(d.body).toMatch(/Hi Tom,/);
    expect(d.body).not.toMatch(/send the final details/i);
  });

  it("36 compose he→you", () => {
    expect(wantsComposeEmail("email my manager asking if he can join the ApexWear call on Wednesday")).toBe(
      true,
    );
    const out2 = runAssistantTurnSync(
      "email my manager asking if he can join the ApexWear call on Wednesday",
      ctx(),
    );
    expect(out2.toolUsed).toBe("compose_email");
    const body = String((out2.actionCards[0]?.payload as { body?: string })?.body ?? "");
    expect(body).toMatch(/whether you can join|Would you be able to join/i);
    expect(body).not.toMatch(/whether he can join|if he can join/i);
  });

  it("39 email Markus about HydroFuel", () => {
    const slots = parseComposeSlots("email Markus about the HydroFuel rider agreement");
    expect(slots.recipientHint).toMatch(/Markus/i);
    expect(slots.intent).toMatch(/HydroFuel/i);
    const out = runAssistantTurnSync("email Markus about the HydroFuel rider agreement", ctx());
    expect(out.toolUsed).toBe("compose_email");
    expect(out.actionCards[0]?.type).toBe("send_email");
    expect(JSON.stringify(out.actionCards[0]?.payload)).toMatch(/HydroFuel|rider/i);
  });

  it("40 unknown Ben then email", () => {
    const c = ctx();
    const first = runAssistantTurnSync("email Ben about dinner on Friday", c);
    expect(first.message.text).toMatch(
      /don't have an address for Ben|keine Adresse für Ben|don't have a contact|keinen Kontakt/i,
    );
    expect(first.message.text).toMatch(/their email|die E-Mail/i);
    expect(first.actionCards.length).toBe(0);
    const focus = nextConversationState(undefined, first, "email Ben about dinner on Friday");
    const second = runAssistantTurnSync("ben@example.com", c, { focus });
    expect(second.actionCards[0]?.type).toBe("send_email");
    expect((second.actionCards[0]?.payload as { to?: string })?.to).toBe("ben@example.com");
  });

  it("41 reminders", () => {
    const a = parseReminderSlots("remind me to call Pia tomorrow at 10", ANCHOR);
    expect(a.text).toMatch(/^Call Pia$/i);
    expect(a.when).toMatch(/2026-12-08T10:00/);
    const b = parseReminderSlots("remind me every Monday to send Markus my training plan", ANCHOR);
    expect(b.text).toMatch(/Send Markus my training plan/i);
    // Canonical recurrence (label localised at card time)
    expect(b.when).toMatch(/Every Monday|RRULE:FREQ=WEEKLY;BYDAY=MO/i);
    const c = parseReminderSlots("Erinnere mich morgen um 9 an den Fragebogen", ANCHOR);
    expect(c.text).toMatch(/Fragebogen/i);
    expect(c.when).toMatch(/2026-12-08T09:00/);
  });

  it("42 track → brief next meeting", () => {
    const c = ctx();
    const track = runAssistantTurnSync("Track reply on the sponsor email", c);
    const focus = nextConversationState(undefined, track, "Track reply on the sponsor email");
    const next = runAssistantTurnSync("Brief me for my next meeting", c, { focus });
    expect(next.toolUsed).toBe("prep_next_meeting");
  });

  it("44 Wednesday overlaps", () => {
    const out = runAssistantTurnSync("any overlaps on Wednesday?", ctx());
    expect(out.toolUsed).toBe("list_conflicts");
    expect(out.message.text).not.toMatch(/Found 7/i);
    expect(out.message.text).toMatch(/Physio|ApexWear|medical/i);
  });

  it("45 fix Wednesday clash", () => {
    const out = runAssistantTurnSync("how do I fix the Wednesday clash?", ctx());
    expect(out.toolUsed).toBe("list_conflicts");
    expect(out.message.clarifyOptions?.length).toBeGreaterThan(0);
    expect(out.message.text).toMatch(/fix|lösen|option/i);
  });
});
