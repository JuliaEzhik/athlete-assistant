import { describe, expect, it, vi } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { runAssistantTurn, runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState } from "./conversationState.ts";
import type { IntentLlm } from "./tools/intentRouter.ts";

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
    expect(who.message.text).toMatch(/What should the email(?: to \w+)? say|Was soll in der Mail/i);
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

describe("compose always new (never reuse unless asked)", () => {
  it("#1 send → chip → write to manager about Friday sync is a new draft", () => {
    const ctx = emptyCtx();
    const first = runAssistantTurnSync(
      "send email to my manager, ask if he arranged an appointment with the sponsor",
      ctx,
    );
    expect(first.actionCards.some((c) => c.type === "send_email")).toBe(true);
    const oldBody = String(first.actionCards[0]?.payload.body);
    const oldSubject = String(first.actionCards[0]?.payload.subject);
    // Simulate Approve like the UI.
    const afterSend = {
      ...nextConversationState(undefined, first),
      composeDraft: undefined,
      lastSentEmail: {
        to: String(first.actionCards[0]?.payload.to),
        subject: oldSubject,
        body: oldBody,
      },
    };

    const chip = runAssistantTurnSync("Write an email", ctx, { focus: afterSend });
    expect(chip.actionCards.length).toBe(0);
    expect(chip.message.text).toMatch(/Who should it go to|what should it say/i);
    expect(chip.message.text).not.toMatch(/Dear Markus|sponsor/i);
    const focus = nextConversationState(afterSend, chip);

    const next = runAssistantTurnSync(
      "write to my manager asking if he can move our Friday sync",
      ctx,
      { focus },
    );
    expect(next.toolUsed).toBe("compose_email");
    expect(next.viaAgent).toBe("mail");
    expect(next.actionCards.some((c) => c.type === "send_email")).toBe(true);
    const body = String(next.actionCards[0]?.payload.body);
    const subject = String(next.actionCards[0]?.payload.subject);
    expect(body).toMatch(/Friday sync/i);
    expect(body).not.toMatch(/sponsor/i);
    expect(body).not.toMatch(/appointment with the sponsor/i);
    expect(subject).not.toBe("Appointment with the sponsor");
    expect(subject.toLowerCase()).not.toMatch(/^appointment with the sponsor$/);
    expect(body).not.toBe(oldBody);
  });

  it("#2 partial to my manager → budget review only", () => {
    const ctx = emptyCtx();
    let focus = nextConversationState(
      undefined,
      runAssistantTurnSync("Write an email", ctx),
    );
    const who = runAssistantTurnSync("to my manager", ctx, { focus });
    expect(who.message.text).toMatch(/What should the email(?: to \w+)? say/i);
    for (const c of who.message.clarifyOptions ?? []) {
      expect(c.value.toLowerCase()).not.toMatch(/sponsor/);
    }
    focus = nextConversationState(focus, who);
    const draft = runAssistantTurnSync("ask about the budget review", ctx, { focus });
    const body = String(draft.actionCards[0]?.payload.body);
    expect(body).toMatch(/budget review/i);
    expect(body).not.toMatch(/sponsor/i);
  });

  it("#3 clarify chip values are partial or cancel only", () => {
    const ask = runAssistantTurnSync("Write an email", emptyCtx());
    const values = (ask.message.clarifyOptions ?? []).map((o) => o.value.toLowerCase());
    expect(values.some((v) => v.includes("manager"))).toBe(true);
    expect(values.some((v) => /cancel|abbrechen/.test(v))).toBe(true);
    for (const v of values) {
      expect(v).not.toMatch(/sponsor|appointment|arranged/);
      // Tapping the chip alone must not produce a full draft.
      if (!/cancel|abbrechen/.test(v)) {
        const out = runAssistantTurnSync(v, emptyCtx(), {
          focus: nextConversationState(undefined, ask),
        });
        expect(out.actionCards.length, v).toBe(0);
      }
    }
  });

  it("#4 phrasing → compose_email even with sticky manager thread + draftBody", () => {
    const seed = generateSeed({ anchor: NOW });
    const managerMsg = seed.googleMessages.find((m) =>
      /markus|manager|weber/i.test(`${m.from} ${m.subject}`),
    );
    const messageId = managerMsg?.sourceMessageId ?? seed.googleMessages[0]!.sourceMessageId;
    const ctx = {
      ...emptyCtx(),
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      contextRef: messageId,
      activeEmail: {
        messageId,
        subject: managerMsg?.subject ?? "Contract",
        from: managerMsg?.from ?? "markus@weber-mgmt.example",
        draftBody: "OLD SENT BODY about the sponsor appointment",
      },
    };
    const focus = { focusedMessageId: messageId };

    for (const text of [
      "email my manager asking about the travel budget",
      "write to my manager asking about the travel budget",
      "mail Markus: travel budget update",
      "schreib an meinen Manager und frag nach dem Reisebudget",
    ]) {
      const out = runAssistantTurnSync(text, ctx, { focus });
      expect(out.toolUsed, text).toBe("compose_email");
      expect(out.viaAgent, text).toBe("mail");
      expect(out.actionCards.some((c) => c.type === "send_email"), text).toBe(true);
      const body = String(out.actionCards[0]?.payload.body);
      expect(body, text).not.toMatch(/OLD SENT BODY/);
      expect(body, text).toMatch(/Dear Markus|Hallo Markus|Hallo Herr Weber/i);
      expect(body, text).toMatch(/travel budget|Reisebudget|budget/i);
    }
  });

  it("#5 explicit reuse returns old card; none → ask who/what", () => {
    const ctx = emptyCtx();
    const first = runAssistantTurnSync(
      "send email to my manager, ask if he arranged an appointment with the sponsor",
      ctx,
    );
    const card = first.actionCards[0]!;
    const focus = {
      composeDraft: undefined,
      lastSentEmail: {
        to: String(card.payload.to),
        toName: "Markus",
        subject: String(card.payload.subject),
        body: String(card.payload.body),
      },
    };
    for (const text of [
      "reuse my last email",
      "send the same email again",
      "letzte E-Mail nochmal",
      "dieselbe Mail nochmal",
    ]) {
      const out = runAssistantTurnSync(text, ctx, { focus });
      expect(out.toolUsed, text).toBe("compose_email");
      expect(out.actionCards.some((c) => c.type === "send_email"), text).toBe(true);
      expect(out.actionCards[0]?.status, text).toBe("proposed");
      expect(String(out.actionCards[0]?.payload.body), text).toBe(String(card.payload.body));
      expect(out.message.text, text).toMatch(/Reusing|wiederverwendet/i);
    }

    const cold = runAssistantTurnSync("reuse my last email", ctx);
    expect(cold.actionCards.length).toBe(0);
    expect(cold.message.text).toMatch(/don.t have a previous|keine vorherige/i);
  });

  it("#6 stale composeDraft after send does not leak into next Write an email", () => {
    // Mimic reload: approved card left a finished composeDraft on focus.
    const focus = {
      composeDraft: {
        to: "markus@weber-mgmt.example",
        subject: "Appointment with the sponsor",
        body: "Dear Markus,\n\nOLD BODY\n\nKind regards,\nAva",
        intent: "sponsor appointment",
      },
      lastSentEmail: {
        to: "markus@weber-mgmt.example",
        subject: "Appointment with the sponsor",
        body: "Dear Markus,\n\nOLD BODY\n\nKind regards,\nAva",
      },
    };
    const chip = runAssistantTurnSync("Write an email", emptyCtx(), { focus });
    expect(chip.actionCards.length).toBe(0);
    expect(chip.message.text).not.toMatch(/OLD BODY/);
    const again = runAssistantTurnSync(
      "write to my manager asking about Friday sync",
      emptyCtx(),
      { focus: { ...focus, composeDraft: undefined } },
    );
    expect(String(again.actionCards[0]?.payload.body)).toMatch(/Friday sync/i);
    expect(String(again.actionCards[0]?.payload.body)).not.toMatch(/OLD BODY/);
  });

  it("#7 router body/subject ignored; compose preempts LLM with empty history", async () => {
    const { runComposeEmail } = await import("./composeEmail.ts");
    const forced = runComposeEmail(
      "write to my manager asking if he can move our Friday sync",
      emptyCtx(),
      {
        to: "my manager",
        intent: "ignored",
        body: "OLD SPONSOR BODY FROM ROUTER",
        subject: "Appointment with the sponsor",
      },
    );
    expect(String(forced.actionCards[0]?.payload.body)).toMatch(/Friday sync/i);
    expect(String(forced.actionCards[0]?.payload.body)).not.toMatch(/OLD SPONSOR/);
    expect(String(forced.actionCards[0]?.payload.subject)).not.toBe(
      "Appointment with the sponsor",
    );

    const route = vi.fn(async () => ({
      kind: "tool_calls" as const,
      calls: [
        {
          name: "draft_reply",
          args: { intent: "write to my manager asking if he can move our Friday sync" },
        },
      ],
    }));
    const llm: IntentLlm = { route };
    const out = await runAssistantTurn(
      "write to my manager asking if he can move our Friday sync",
      emptyCtx(),
      {
        intentLlm: llm,
        recentTurns: [
          { role: "user", text: "send email about sponsor" },
          { role: "assistant", text: "Dear Markus,\n\nOLD SPONSOR BODY\n\nKind regards,\nAva" },
        ],
      },
    );
    expect(out.toolUsed).toBe("compose_email");
    expect(String(out.actionCards[0]?.payload.body)).toMatch(/Friday sync/i);
    expect(String(out.actionCards[0]?.payload.body)).not.toMatch(/OLD SPONSOR/);
    // Local preempt preferred; if LLM ran for another phrasing, history must stay empty.
    if (route.mock.calls.length) {
      expect(route.mock.calls[0]?.[0]?.history ?? []).toEqual([]);
    }
  });

  it("#8 reject/cancel/topic-switch clear; open refine still works", () => {
    const ctx = emptyCtx();
    const open = runAssistantTurnSync(
      "send email to my manager, ask if he arranged an appointment with the sponsor",
      ctx,
    );
    let focus = nextConversationState(undefined, open);
    const refined = runAssistantTurnSync("make it shorter", ctx, { focus });
    expect(refined.toolUsed).toBe("compose_email");
    expect(refined.actionCards.some((c) => c.type === "send_email")).toBe(true);
    focus = nextConversationState(focus, refined);

    const cancelled = runAssistantTurnSync("cancel", ctx, { focus });
    expect(cancelled.composeDraft).toBeNull();
    focus = nextConversationState(focus, cancelled);
    expect(focus.composeDraft).toBeUndefined();

    const again = runAssistantTurnSync("Write an email", ctx, { focus });
    expect(again.actionCards.length).toBe(0);

    const mid = runAssistantTurnSync("Write an email", ctx);
    focus = nextConversationState(undefined, mid);
    const seed = generateSeed({ anchor: NOW });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const switched = runAssistantTurnSync("What calendar conflicts do I have?", {
      ...emptyCtx(),
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      events,
      conflicts: detectConflicts(events),
    }, { focus });
    expect(switched.toolUsed).toBe("list_conflicts");
    focus = nextConversationState(focus, switched);
    expect(focus.composeDraft).toBeUndefined();

    // After approve-style clear, “make it shorter” must not revive the sent body.
    const sent = runAssistantTurnSync(
      "send email to my manager, ask if he arranged an appointment with the sponsor",
      ctx,
    );
    focus = {
      composeDraft: undefined,
      lastSentEmail: {
        to: String(sent.actionCards[0]?.payload.to),
        subject: String(sent.actionCards[0]?.payload.subject),
        body: String(sent.actionCards[0]?.payload.body),
      },
    };
    const orphan = runAssistantTurnSync("make it shorter", ctx, { focus });
    expect(orphan.actionCards.some((c) => c.type === "send_email")).toBe(false);
  });

  it("#9 draft reply to this email still draft_reply", () => {
    const seed = generateSeed({ anchor: NOW });
    const msg = seed.googleMessages[0]!;
    const out = runAssistantTurnSync("Write a draft reply to this email", {
      ...emptyCtx(),
      messages: [...seed.googleMessages],
      bodies: seed.bodies,
      contextRef: msg.sourceMessageId,
      activeEmail: {
        messageId: msg.sourceMessageId,
        subject: msg.subject,
        from: msg.from,
      },
    });
    expect(out.toolUsed).toBe("draft_reply");
  });
});

describe("compose improve-from-testing §2 (tests 6–12)", () => {
  function seedCtx() {
    const seed = generateSeed({ anchor: NOW });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    return {
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      events,
      conflicts: detectConflicts(events),
      now: NOW,
      timeZone: "Europe/Berlin" as const,
    };
  }

  it("#6 write to Markus that … / Schreib Markus, dass … → card at once", async () => {
    const { parseComposeSlots } = await import("./composeEmail.ts");
    const enSlots = parseComposeSlots(
      "write to Markus that I can't make the squad meeting on Thursday",
    );
    expect(enSlots.recipientHint).toMatch(/Markus/i);
    expect(enSlots.intent).toMatch(/can't make the squad meeting on Thursday/i);

    const en = runAssistantTurnSync(
      "write to Markus that I can't make the squad meeting on Thursday",
      emptyCtx(),
    );
    expect(en.toolUsed).toBe("compose_email");
    expect(en.actionCards.some((c) => c.type === "send_email")).toBe(true);
    expect(String(en.actionCards[0]?.payload.to)).toMatch(/markus@weber-mgmt\.example/i);
    expect(String(en.actionCards[0]?.payload.body)).toMatch(/can't make the squad meeting on Thursday/i);
    expect(String(en.actionCards[0]?.payload.subject)).toMatch(/Squad meeting on Thursday/i);

    const deSlots = parseComposeSlots(
      "Schreib Markus, dass ich am Donnerstag nicht zum Squad-Meeting kann",
    );
    expect(deSlots.recipientHint).toMatch(/Markus/i);
    expect(deSlots.intent).toMatch(/Squad-Meeting|Donnerstag/i);

    const de = runAssistantTurnSync(
      "Schreib Markus, dass ich am Donnerstag nicht zum Squad-Meeting kann",
      emptyCtx(),
    );
    expect(de.toolUsed).toBe("compose_email");
    expect(de.actionCards.some((c) => c.type === "send_email")).toBe(true);
    expect(String(de.actionCards[0]?.payload.body)).toMatch(/Squad-Meeting|Donnerstag/i);
  });

  it("#7 refine friendlier / add that / freundlicher / füg hinzu", () => {
    const open = runAssistantTurnSync(
      "write to Markus that I can't make the squad meeting on Thursday",
      emptyCtx(),
    );
    const to = String(open.actionCards[0]?.payload.to);
    const body0 = String(open.actionCards[0]?.payload.body);
    let focus = nextConversationState(undefined, open);

    for (const refine of [
      "make it friendlier",
      "add that I'll call him tomorrow",
      "freundlicher",
      "füg hinzu, dass ich dich morgen anrufe",
    ]) {
      const out = runAssistantTurnSync(refine, emptyCtx(), { focus });
      expect(out.toolUsed, refine).toBe("compose_email");
      expect(out.actionCards.length, refine).toBe(1);
      expect(out.actionCards[0]?.type, refine).toBe("send_email");
      expect(String(out.actionCards[0]?.payload.to), refine).toBe(to);
      expect(String(out.actionCards[0]?.payload.body), refine).not.toBe(body0);
      if (/add that|füg/i.test(refine)) {
        expect(String(out.actionCards[0]?.payload.body), refine).toMatch(/call you|dich morgen/i);
      }
      focus = nextConversationState(focus, out);
    }
  });

  it("#8 to Anna → ask her to send invoice → never Send", () => {
    const ctx = emptyCtx();
    let focus = nextConversationState(undefined, runAssistantTurnSync("Write an email", ctx));
    const who = runAssistantTurnSync("to Anna", ctx, { focus });
    expect(who.composeDraft?.to).toMatch(/anna@clinic\.example/i);
    expect(who.message.text).toMatch(/What should the email(?: to \w+)? say/i);
    focus = nextConversationState(focus, who);

    const draft = runAssistantTurnSync("ask her to send me the physio invoice", ctx, { focus });
    expect(draft.actionCards.some((c) => c.type === "send_email")).toBe(true);
    expect(String(draft.actionCards[0]?.payload.to)).toMatch(/anna@clinic\.example/i);
    expect(draft.message.text).not.toMatch(/contact called\s+Send|address for\s+Send|namens\s+Send/i);
    expect(String(draft.actionCards[0]?.payload.to).toLowerCase()).not.toMatch(/send/);
    expect(String(draft.actionCards[0]?.payload.body)).toMatch(/physio invoice/i);
  });

  it("#9 email to Ben → ask address; never called Email; neutral pronoun", () => {
    const out = runAssistantTurnSync("send an email to Ben asking about dinner", emptyCtx());
    expect(out.actionCards.length).toBe(0);
    expect(out.message.text).toMatch(/don't have an address for Ben/i);
    expect(out.message.text).toMatch(/their email/i);
    expect(out.message.text).not.toMatch(/called Email|contact called Email/i);
    expect(out.message.text).not.toMatch(/\bhis email\b/i);
    expect(out.composeDraft?.intent).toMatch(/dinner/i);
  });

  it("#10 email Pia about moving the physio → pia.hofmann", () => {
    const out = runAssistantTurnSync("email Pia about moving the physio", seedCtx());
    expect(out.toolUsed).toBe("compose_email");
    expect(out.actionCards[0]?.type).toBe("send_email");
    expect(String(out.actionCards[0]?.payload.to)).toBe("pia.hofmann@physio-muc.example");
    expect(String(out.actionCards[0]?.payload.body)).toMatch(/physio|moving/i);
  });

  it("#11 DE frag ob er … hat → Sie form; subject not Er", () => {
    const ctx = emptyCtx();
    let focus = nextConversationState(undefined, runAssistantTurnSync("E-Mail schreiben", ctx));
    const who = runAssistantTurnSync("an meinen Manager", ctx, { focus });
    focus = nextConversationState(focus, who);
    const draft = runAssistantTurnSync("frag, ob er die Reiseunterlagen hat", ctx, { focus });
    expect(draft.actionCards.some((c) => c.type === "send_email")).toBe(true);
    const body = String(draft.actionCards[0]?.payload.body);
    const subject = String(draft.actionCards[0]?.payload.subject);
    expect(body).toMatch(/Haben Sie die Reiseunterlagen/i);
    expect(body).not.toMatch(/\ber\b.*\bhat\b/i);
    expect(subject).not.toMatch(/^Er\s/i);
    expect(subject).toMatch(/Reiseunterlagen/i);
  });

  it("#12 no manager chip once composeDraft.to set", () => {
    const ctx = emptyCtx();
    let focus = nextConversationState(undefined, runAssistantTurnSync("Write an email", ctx));
    const who = runAssistantTurnSync("to my manager", ctx, { focus });
    expect(who.composeDraft?.to).toBeTruthy();
    const labels = (who.message.clarifyOptions ?? []).map((c) => c.label);
    expect(labels.some((l) => /manager/i.test(l))).toBe(false);
    expect(who.message.text).toMatch(/What should the email(?: to \w+)? say/i);
  });
});

describe("compose v3 §2 (tests 6–8)", () => {
  const DE_SHAPES: Array<{ text: string; to: RegExp; bodyNo: RegExp; subjectNo: RegExp }> = [
    {
      text: "Schreib eine E-Mail an Markus und frag, ob der Vertrag schon unterschrieben ist",
      to: /markus@weber-mgmt\.example/i,
      bodyNo: /\bkannst\b|\bhast\b/i,
      subjectNo: /^(Ich|Er|Sie)\b/,
    },
    {
      text: "Schreib Pia, dass ich am Mittwoch erst um 16 Uhr kann",
      to: /pia\.hofmann@physio-muc\.example/i,
      bodyNo: /\bkannst\b/,
      subjectNo: /^(Ich|Er|Sie)\b/,
    },
    {
      text: "Hallo! Schreib Markus, dass ich den Vertrag gelesen habe",
      to: /markus@weber-mgmt\.example/i,
      bodyNo: /\bhast\b|\bkannst\b/,
      subjectNo: /^(Ich|Er|Sie)\b/,
    },
    {
      text: "Schreib an meinen Manager und frag, ob er den Sponsor-Termin schon gebucht hat",
      to: /markus@weber-mgmt\.example/i,
      bodyNo: /\ber\b.*\bhat\b/i,
      subjectNo: /^(Ich|Er|Sie)\b/,
    },
    {
      text: "Mail an Markus wegen dem Vertrag",
      to: /markus@weber-mgmt\.example/i,
      bodyNo: /\bkannst\b/,
      subjectNo: /^(Ich|Er|Sie)\b/,
    },
    {
      text: "Schreib Anna, dass ich den Physio-Termin verschieben muss",
      to: /anna@clinic\.example/i,
      bodyNo: /\bkannst\b|\bmusst\b/,
      subjectNo: /^(Ich|Er|Sie)\b/,
    },
    {
      text: "E-Mail an Pia und frag ob der Termin noch frei ist",
      to: /pia\.hofmann@physio-muc\.example/i,
      bodyNo: /^Dear T\./,
      subjectNo: /^(Ich|Er|Sie)\b/,
    },
    {
      text: "Schreib Markus: ich habe den Vertrag gelesen",
      to: /markus@weber-mgmt\.example/i,
      bodyNo: /\bhast\b/,
      subjectNo: /^(Ich|Er|Sie)\b/,
    },
    {
      text: "Schreib an meinen Manager: ob der Vertrag unterschrieben ist",
      to: /markus@weber-mgmt\.example/i,
      bodyNo: /\bkannst\b/,
      subjectNo: /^(Ich|Er|Sie)\b/,
    },
    {
      text: "Schreib eine Mail an Anna und frag, ob sie am Freitag Zeit hat",
      to: /anna@clinic\.example/i,
      bodyNo: /\bsie\b.*\bhat\b/i,
      subjectNo: /^(Ich|Er|Sie)\b/,
    },
    {
      text: "Mail an Pia wegen Mittwoch 16 Uhr",
      to: /pia\.hofmann@physio-muc\.example/i,
      bodyNo: /\bkannst\b/,
      subjectNo: /^(Ich|Er|Sie)\b/,
    },
    {
      text: "Schreib Markus, dass ich am Freitag nicht kann",
      to: /markus@weber-mgmt\.example/i,
      bodyNo: /\bkannst\b/,
      subjectNo: /^(Ich|Er|Sie)\b/,
    },
  ];

  function seedCtx() {
    const seed = generateSeed({ anchor: NOW });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    return {
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      events,
      conflicts: detectConflicts(events),
      now: NOW,
      timeZone: "Europe/Berlin" as const,
    };
  }

  it("6) DE compose shapes → correct to; no kannst/hast for ich; subject not Ich/Er/Sie", () => {
    const ctx = seedCtx();
    for (const row of DE_SHAPES) {
      const out = runAssistantTurnSync(row.text, ctx);
      expect(out.toolUsed, row.text).toBe("compose_email");
      expect(out.actionCards.some((c) => c.type === "send_email"), row.text).toBe(true);
      const card = out.actionCards.find((c) => c.type === "send_email")!;
      expect(String(card.payload.to), row.text).toMatch(row.to);
      const body = String(card.payload.body);
      const subject = String(card.payload.subject);
      // ich-clauses must not be rewritten to 2nd person
      if (/\bdass ich\b|\bich habe\b|\bich am\b/i.test(row.text)) {
        expect(body, row.text).not.toMatch(/\bkannst\b|\bhast\b|\bmusst\b/i);
        expect(body, row.text).toMatch(/\bich\b/i);
      }
      expect(subject, row.text).not.toMatch(row.subjectNo);
    }
  });

  it("7) write to T. Berger / mail an Pia → no card; asks for content", () => {
    for (const text of ["write to T. Berger", "mail an Pia"]) {
      const out = runAssistantTurnSync(text, seedCtx());
      expect(out.toolUsed, text).toBe("compose_email");
      expect(out.actionCards.length, text).toBe(0);
      expect(out.message.text, text).toMatch(
        /What should the email to |Was soll in der Mail an /i,
      );
      expect(out.message.text, text).not.toMatch(/Draft ready|Entwurf an/i);
      expect(out.message.text, text).not.toMatch(/T\.\./);
    }
  });

  it("8) every send_email body has a capitalised finite-verb sentence after the greeting", async () => {
    const { buildComposeBody } = await import("./composeEmail.ts");
    const samples = [
      "Schreib Markus, dass ich den Vertrag gelesen habe",
      "Schreib Pia, dass ich am Mittwoch erst um 16 Uhr kann",
      "Schreib eine E-Mail an Markus und frag, ob der Vertrag schon unterschrieben ist",
      "write to Markus that I can't make the squad meeting on Thursday",
    ];
    for (const text of samples) {
      const out = runAssistantTurnSync(text, seedCtx());
      const body = String(out.actionCards[0]?.payload.body ?? "");
      expect(body, text).toBeTruthy();
      // After greeting line, find a sentence that starts with a capital and contains a finite verb
      const afterGreet = body.replace(/^Hallo[^\n]*\n+|Dear[^\n]*\n+/i, "").trim();
      const sentences = afterGreet
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 8 && !/^(Ich hoffe|I hope|Viele Grüße|Kind regards|Liebe Grüße)/i.test(s));
      expect(sentences.length, text).toBeGreaterThan(0);
      const hit = sentences.find(
        (s) =>
          /^[A-ZÄÖÜ]/.test(s) &&
          /\b(habe|hast|hat|kann|kannst|ist|bist|muss|will|wollte|wanted|can't|cannot|check|fragen|frage)\b/i.test(
            s,
          ),
      );
      expect(hit, `${text} → ${afterGreet}`).toBeTruthy();
    }
    // Property: buildComposeBody keeps first-person ich; no 2nd-person rewrite
    const built = buildComposeBody({
      toName: "Pia",
      intent: "ich am Mittwoch erst um 16 Uhr kann",
      langDe: true,
      signOff: "Ava",
    });
    expect(built.body).toMatch(/ich am Mittwoch erst um 16 Uhr kann/i);
    expect(built.body).not.toMatch(/\bkannst\b/i);
    expect(built.subject).not.toMatch(/^Ich\b/i);
  });
});

