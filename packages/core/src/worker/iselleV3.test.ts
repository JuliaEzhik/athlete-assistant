/**
 * Regression tests for cursor_improve_from_testing_v3.md §§6–9
 * (reply targeting, reminders, filler/long, leftovers).
 */
import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState } from "./conversationState.ts";
import { detectReplyLang } from "./formatSections.ts";
import {
  isFillerOnlyMessage,
  parseReminderSlots,
  regexRouteIntent,
  wantsSetReminder,
} from "./tools/regexFallback.ts";

const ANCHOR = new Date("2026-12-07T06:45:00.000Z"); // Mon 7 Dec 07:45 Berlin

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

function cardBody(out: ReturnType<typeof runAssistantTurnSync>): string {
  const p = out.actionCards[0]?.payload as { body?: string } | undefined;
  return String(p?.body ?? "");
}

function cardPayload(out: ReturnType<typeof runAssistantTurnSync>): Record<string, unknown> {
  return (out.actionCards[0]?.payload ?? {}) as Record<string, unknown>;
}

describe("§6 reply targeting + refine (tests 18–20)", () => {
  it("18 Antworte/reply/selection → Nominierungsfragebogen not fan mail", () => {
    for (const text of [
      "Antworte auf die Nominierungs-Mail",
      "reply to the selection email",
      "what does the selection email say?",
    ]) {
      const out = runAssistantTurnSync(text, seedCtx());
      const blob = `${out.message.text} ${JSON.stringify(out.actionCards)}`;
      expect(blob, text).toMatch(/Nominier|Fragebogen|selection/i);
      expect(blob, text).not.toMatch(/Danke für die Inspiration|mira\.s@fanmail/i);
    }
  });

  it("18b answer Pia's email routes to draft_reply", () => {
    const route = regexRouteIntent("answer Pia's email", { now: ANCHOR });
    expect(route.tool).toBe("draft_reply");
    const out = runAssistantTurnSync("answer Pia's email", seedCtx());
    expect(out.toolUsed).toBe("draft_reply");
    expect(out.message.text).not.toMatch(/I didn't catch that|nicht verstanden/i);
  });

  it("19 refine warmer/kürzer changes body or notes already one line", () => {
    const ctx = seedCtx();
    const draft = runAssistantTurnSync("reply to the selection email", ctx);
    expect(draft.actionCards[0]?.type).toBe("send_email");
    let focus = nextConversationState(undefined, draft);
    expect(focus.openReplyDraft?.body).toBeTruthy();

    const warmer = runAssistantTurnSync("make it a bit warmer", ctx, { focus });
    expect(warmer.message.text).not.toMatch(/Which email should I refine|subject matching/i);
    expect(
      warmer.actionCards.length > 0 || /one line|eine Zeile|Warmly|wärm/i.test(warmer.message.text),
    ).toBe(true);

    focus = nextConversationState(focus, warmer);
    const short = runAssistantTurnSync("kürzer", ctx, { focus });
    expect(short.message.text).not.toMatch(/Which email should I refine|subject matching/i);
    const before = String(focus.openReplyDraft?.body ?? cardBody(draft));
    const after = cardBody(short) || String(short.openReplyDraft?.body ?? "");
    expect(
      after.length < before.length ||
        /one line|eine Zeile|already|schon/i.test(short.message.text),
    ).toBe(true);
  });

  it("20 DE thread → DE reply body", () => {
    const out = runAssistantTurnSync("Antworte auf die Nominierungs-Mail", seedCtx());
    const body = cardBody(out);
    expect(body).toMatch(/Hallo|Danke|Viele Grüße|kümmere/i);
    expect(body).not.toMatch(/^Hi,\n\nThanks for the note/i);
  });
});

describe("§7 reminders (tests 21–22)", () => {
  it("21 holdout reminder phrasings → create_reminder with absolute when", () => {
    expect(wantsSetReminder("ping me tomorrow at 7 to pack my bag")).toBe(true);
    expect(wantsSetReminder("set a reminder for Friday 9am: call the federation")).toBe(true);

    const ping = runAssistantTurnSync("ping me tomorrow at 7 to pack my bag", seedCtx());
    expect(ping.actionCards[0]?.type).toBe("create_reminder");
    expect(String(cardPayload(ping).when)).toMatch(/^\d{4}-\d{2}-\d{2}T0?7:00/);

    const set = runAssistantTurnSync(
      "set a reminder for Friday 9am: call the federation",
      seedCtx(),
    );
    expect(set.toolUsed).toBe("set_reminder");
    expect(set.actionCards[0]?.type).toBe("create_reminder");
    expect(String(cardPayload(set).when)).toMatch(/^\d{4}-\d{2}-\d{2}T09:00/);

    const slots = parseReminderSlots("Erinnere mich in 2 Stunden ans Dehnen", ANCHOR);
    expect(slots.when).toBe("2026-12-07T09:45");
    expect(slots.text).toMatch(/Dehnen/i);
    expect(slots.text).not.toMatch(/2 Stunden/i);

    const de = runAssistantTurnSync("Erinnere mich in 2 Stunden ans Dehnen", seedCtx());
    expect(de.actionCards[0]?.type).toBe("create_reminder");
    expect(de.actionCards[0]?.title).toMatch(/Erinnerung|Create reminder/i);
    expect(String(cardPayload(de).when)).toBe("2026-12-07T09:45");
  });

  it("22 approve create → list shows it; approve cancel → empty (state)", () => {
    const ctx = seedCtx();
    const create = runAssistantTurnSync("remind me to stretch at 18:00 today", ctx);
    expect(create.actionCards[0]?.type).toBe("create_reminder");
    const payload = cardPayload(create);
    // Simulate UI onApprove create_reminder → push to conversationState.reminders
    let focus = {
      ...nextConversationState(undefined, create),
      reminders: [
        {
          id: "rem_ui_1",
          text: String(payload.text ?? "Stretch"),
          when: String(payload.when ?? "2026-12-07T18:00"),
        },
      ],
    };
    const list = runAssistantTurnSync("what reminders do I have?", ctx, { focus });
    expect(list.message.text).toMatch(/stretch|Stretch|18:00/i);

    const cancel = runAssistantTurnSync("cancel the stretch reminder", ctx, { focus });
    expect(cancel.actionCards[0]?.type).toBe("cancel_reminder");
    // Simulate UI onApprove cancel_reminder → remove
    focus = {
      ...focus,
      reminders: (focus.reminders ?? []).filter((r) => r.id !== "rem_ui_1"),
    };
    const list2 = runAssistantTurnSync("what reminders do I have?", ctx, { focus });
    expect(list2.message.text).toMatch(/don't have any|keine gespeicherten/i);
  });
});

describe("§8 filler + long messages (tests 23–26)", () => {
  it("23 filler table → thanks, no clarify", () => {
    for (const text of ["ok cool", "alles klar, danke dir", "❤️", "👍"]) {
      expect(isFillerOnlyMessage(text) || /[👍❤️]/.test(text), text).toBe(true);
      const out = runAssistantTurnSync(text, seedCtx());
      expect(out.message.text, text).not.toMatch(
        /I didn't catch|nicht verstanden|Not sure what you mean|Sag mir kurz/i,
      );
      expect(out.message.text, text).toMatch(/Anytime|Gern|melde|say the word/i);
      if (/danke|alles klar/i.test(text)) {
        expect(detectReplyLang(text)).toBe("de");
        expect(out.message.text, text).toMatch(/Gern|melde/i);
      }
    }
  });

  it("24 long EN draft-note → send_email to Markus with ApexWear", () => {
    const text =
      "Could you please draft a short note to Markus saying that I reviewed the ApexWear offer, I'm leaning towards yes, but I want to talk about the content-day dates before Friday?";
    const out = runAssistantTurnSync(text, seedCtx());
    expect(out.actionCards[0]?.type).toBe("send_email");
    const p = cardPayload(out);
    expect(String(p.to)).toMatch(/markus|weber/i);
    expect(String(p.body)).toMatch(/ApexWear/i);
    expect(String(p.body)).toMatch(/content.?day|dates|Freitag|Friday/i);
  });

  it("25 long DE free-time + meeting → availability / Anna slot signal", () => {
    const text =
      "Kannst du bitte schauen, ob ich am Donnerstag zwischen 14 und 17 Uhr Zeit habe, und falls ja, ein Treffen mit Anna für eine Stunde vorschlagen?";
    const out = runAssistantTurnSync(text, seedCtx());
    expect(out.message.text).not.toMatch(/nicht verstanden|I didn't catch/i);
    expect(out.message.text).toMatch(
      /Donnerstag|Thu|14|17|Anna|frei|Zeit|slot|Treffen|Stunde|Yes|No|verfügbar/i,
    );
  });

  it("26 no compose names Geschrieben as contact", () => {
    const text =
      "Kannst du bitte schauen was Markus geschrieben hat und ob ich Donnerstag Zeit habe?";
    const out = runAssistantTurnSync(text, seedCtx());
    expect(out.message.text).not.toMatch(/Adresse für Geschrieben|address for Geschrieben/i);
  });
});

describe("§9 leftovers (tests 27–29)", () => {
  it("27 DE next-meeting nominative das Verbandsbüro + localised similar", () => {
    const out = runAssistantTurnSync("Was ist mein nächstes Meeting?", seedCtx());
    expect(out.message.text).toMatch(/\bdas Verbandsbüro\b/);
    expect(out.message.text).not.toMatch(/^\s*- dem Verbandsbüro/m);
    if (/\+\d+/.test(out.message.text)) {
      expect(out.message.text).toMatch(/ähnliche|Updates/);
      expect(out.message.text).not.toMatch(/similar federation updates/i);
    }
  });

  it("28 first meeting tomorrow with none → Nothing tomorrow — next is Wed…", () => {
    const out = runAssistantTurnSync("morning — what's my first meeting tomorrow?", seedCtx());
    expect(out.toolUsed).toBe("prep_next_meeting");
    expect(out.message.text).toMatch(/Nothing tomorrow|Morgen nichts/i);
    expect(out.message.text).toMatch(/Wed|Mi\.|Mittwoch|9\.?\s*Dez|Dec/i);
  });

  it("29 DE recurring reminder stores RRULE; label localised", () => {
    const slots = parseReminderSlots(
      "Erinnere mich jeden Freitag an die Reisekostenabrechnung",
      ANCHOR,
    );
    expect(slots.when).toMatch(/^RRULE:FREQ=WEEKLY;BYDAY=FR/);
    const out = runAssistantTurnSync(
      "Erinnere mich jeden Freitag an die Reisekostenabrechnung",
      seedCtx(),
    );
    expect(out.actionCards[0]?.type).toBe("create_reminder");
    expect(String(cardPayload(out).when)).toMatch(/^RRULE:FREQ=WEEKLY;BYDAY=FR/);
    expect(out.message.text).toMatch(/Jeden Freitag/i);
  });
});
