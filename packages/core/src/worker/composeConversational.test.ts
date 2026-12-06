import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState } from "./conversationState.ts";

const NOW = new Date("2026-12-05T19:00:00.000Z");

function emptyCtx() {
  return {
    messages: [] as never[],
    events: [] as never[],
    conflicts: [] as never[],
    now: NOW,
    timeZone: "Europe/Berlin" as const,
  };
}

function normalize(s: string): string {
  return s.replace(/\s+/g, " ").replace(/[?.!]+$/g, "").trim().toLowerCase();
}

describe("compose conversational fallback", () => {
  it("#1 Write an email → something → recovery, not the same ask", () => {
    const ctx = emptyCtx();
    const first = runAssistantTurnSync("Write an email", ctx);
    expect(first.message.text).toMatch(/Who should it go to, and what should it say/i);
    const focus = nextConversationState(undefined, first);

    const second = runAssistantTurnSync("something", ctx, { focus });
    expect(second.toolUsed).toBe("compose_email");
    expect(second.actionCards.length).toBe(0);
    expect(normalize(second.message.text)).not.toBe(normalize(first.message.text));
    expect(second.message.text).toMatch(/didn'?t quite get that|didn'?t understand/i);
    expect(second.message.text).toMatch(/write an email|who it'?s for/i);
    expect(second.message.text).toMatch(/manager|sponsor/i);
    expect(second.message.text).toMatch(/cancel/i);
    expect(second.composeDraft).toBeTruthy();
    expect(second.composeDraft?.body).toBeUndefined();
  });

  it("#2 asdf / irgendwas after DE ask → recovery, not identical", () => {
    const ctx = emptyCtx();
    const first = runAssistantTurnSync("E-Mail schreiben", ctx);
    expect(first.message.text).toMatch(/An wen|drinstehen/i);
    let focus = nextConversationState(undefined, first);

    const second = runAssistantTurnSync("irgendwas", ctx, { focus });
    expect(normalize(second.message.text)).not.toBe(normalize(first.message.text));
    expect(second.message.text).toMatch(/nicht verstanden|Möchtest du eine E-Mail/i);
    expect(second.message.text).toMatch(/Manager|Sponsor|abbrechen/i);

    focus = nextConversationState(focus, second);
    const third = runAssistantTurnSync("asdf qwerty", ctx, { focus });
    expect(normalize(third.message.text)).not.toBe(normalize(second.message.text));
  });

  it("#3 topic switch to conflicts clears compose", () => {
    const seed = generateSeed({ anchor: NOW });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const ctx = {
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      events,
      conflicts: detectConflicts(events),
      now: NOW,
      timeZone: "Europe/Berlin" as const,
    };
    const first = runAssistantTurnSync("Write an email", emptyCtx());
    const focus = nextConversationState(undefined, first);
    expect(focus.composeDraft).toBeDefined();

    const out = runAssistantTurnSync("What calendar conflicts do I have?", ctx, { focus });
    expect(out.toolUsed).toBe("list_conflicts");
    expect(out.message.text).not.toMatch(/Who should it go to|write an email\?/i);
    const next = nextConversationState(focus, out);
    expect(next.composeDraft).toBeUndefined();
  });

  it("#4 cancel clears compose; later Write an email is fresh", () => {
    const ctx = emptyCtx();
    for (const cancel of ["cancel", "never mind", "abbrechen"]) {
      const first = runAssistantTurnSync("Write an email", ctx);
      const focus = nextConversationState(undefined, first);
      const out = runAssistantTurnSync(cancel, ctx, { focus });
      expect(out.toolUsed, cancel).toBe("compose_email");
      expect(out.actionCards.length, cancel).toBe(0);
      expect(out.message.text, cancel).toMatch(/cancelled|abgebrochen/i);
      expect(out.composeDraft, cancel).toBeNull();
      const cleared = nextConversationState(focus, out);
      expect(cleared.composeDraft, cancel).toBeUndefined();
    }

    const again = runAssistantTurnSync("Write an email", ctx);
    expect(again.message.text).toMatch(/Who should it go to/i);
    expect(again.actionCards.length).toBe(0);
  });

  it("#5 partial recipient then intent → Markus card", () => {
    const ctx = emptyCtx();
    const first = runAssistantTurnSync("Write an email", ctx);
    let focus = nextConversationState(undefined, first);

    const who = runAssistantTurnSync("to my manager", ctx, { focus });
    expect(who.actionCards.length).toBe(0);
    expect(who.message.text).toMatch(/What should the email say|Was soll in der Mail/i);
    expect(who.message.text).not.toMatch(/Who should it go to, and what should it say/i);
    expect(who.composeDraft?.to).toMatch(/markus@weber-mgmt\.example/i);
    focus = nextConversationState(focus, who);

    const draft = runAssistantTurnSync("ask if he booked the sponsor slot", ctx, { focus });
    expect(draft.actionCards.some((c) => c.type === "send_email")).toBe(true);
    expect(String(draft.actionCards[0]?.payload.body)).toMatch(/Dear Markus/);
    expect(String(draft.actionCards[0]?.payload.body)).toMatch(/Kind regards,\nAva/);
  });

  it("#5b partial intent then recipient → Markus card", () => {
    const ctx = emptyCtx();
    const first = runAssistantTurnSync("Write an email", ctx);
    let focus = nextConversationState(undefined, first);

    const what = runAssistantTurnSync("ask if he booked the sponsor slot", ctx, { focus });
    expect(what.actionCards.length).toBe(0);
    expect(what.message.text).toMatch(/Who should it go to\?|An wen soll die Mail gehen/i);
    expect(what.composeDraft?.intent).toMatch(/booked the sponsor/i);
    focus = nextConversationState(focus, what);

    const draft = runAssistantTurnSync("my manager", ctx, { focus });
    expect(draft.actionCards.some((c) => c.type === "send_email")).toBe(true);
    expect(String(draft.actionCards[0]?.payload.body)).toMatch(/Dear Markus/);
  });
});
