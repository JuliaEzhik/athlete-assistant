/**
 * Regression tests for cursor_improve_from_testing_v3.md §1
 * Calendar write targeting, pronoun focus, daypart chips, Berlin clocks.
 */
import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState } from "./conversationState.ts";
import { formatClock24 } from "./formatSections.ts";

const NOON = new Date("2026-12-07T11:30:00.000Z"); // Mon 7 Dec 12:30 Berlin

function seedCtx(now = NOON) {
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

function cardTitle(out: ReturnType<typeof runAssistantTurnSync>): string {
  return String(out.actionCards[0]?.title ?? "");
}

function cardPayload(out: ReturnType<typeof runAssistantTurnSync>): Record<string, unknown> {
  return (out.actionCards[0]?.payload ?? {}) as Record<string, unknown>;
}

describe("v3 §1 calendar write targeting", () => {
  it("1 edit cards never target end < now unless last/yesterday", () => {
    const ctx = seedCtx();
    const phrases = [
      "cancel friday's squad logistics",
      "cancel the Friday squad logistics",
      "streich die Squad logistics am Freitag",
      "cancel the squad meeting on Thursday",
      "rename the medical check to Sports medical",
      "move the ApexWear call to Thursday at 11",
    ];
    for (const text of phrases) {
      const out = runAssistantTurnSync(text, ctx);
      for (const card of out.actionCards) {
        if (card.type !== "update_event") continue;
        const id = String((card.payload as { eventId?: string }).eventId ?? "");
        const ev = ctx.events.find((e) => e.sourceEventId === id);
        expect(ev, text).toBeTruthy();
        expect(new Date(ev!.end).getTime(), text).toBeGreaterThanOrEqual(NOON.getTime());
      }
    }
  });

  it("2 friday's / Freitags / the Friday squad logistics → Fri 11 Dec", () => {
    const ctx = seedCtx();
    for (const text of [
      "cancel friday's squad logistics",
      "streich die Squad logistics am Freitag",
      "cancel the Friday squad logistics",
    ]) {
      const out = runAssistantTurnSync(text, ctx);
      expect(out.actionCards.length, text).toBe(1);
      expect(cardTitle(out) + JSON.stringify(cardPayload(out)), text).toMatch(/Squad logistics 16/i);
      expect(cardTitle(out), text).toMatch(/11\.?\s*Dez|11 Dec|Fr/i);
      expect(cardTitle(out), text).not.toMatch(/Nov|11\.?\s*Nov/i);
    }
  });

  it("3 rename then move it to 16:30 → update_event same event, never send_email", () => {
    const ctx = seedCtx();
    const rename = runAssistantTurnSync("rename the medical check to Sports medical", ctx);
    expect(rename.actionCards.some((c) => c.type === "update_event")).toBe(true);
    expect(rename.focusedEventId).toBeTruthy();
    let focus = nextConversationState(undefined, rename);
    // Sticky mail focus must not steal the pronoun move
    const sticky = ctx.messages.find((m) => /Squad meeting moved/i.test(m.subject ?? ""));
    focus = { ...focus, focusedMessageId: sticky?.sourceMessageId };

    for (const text of ["move it to 16:30", "verschieb es auf 16:30"]) {
      const move = runAssistantTurnSync(text, ctx, { focus });
      expect(move.actionCards.some((c) => c.type === "send_email"), text).toBe(false);
      expect(move.toolUsed, text).not.toBe("draft_reply");
      expect(move.toolUsed, text).not.toBe("compose_email");
      const card = move.actionCards.find((c) => c.type === "update_event");
      expect(card, text).toBeTruthy();
      const payload = (card!.payload ?? {}) as { eventId?: string; newStart?: string };
      expect(payload.eventId, text).toBe(rename.focusedEventId);
      expect(String(payload.newStart ?? ""), text).toMatch(/^\d{4}-\d{2}-\d{2}T16:30/);
    }
  });

  it("4 newStart always ISO; daypart → chips", () => {
    const ctx = seedCtx();
    const out = runAssistantTurnSync(
      "move my training tomorrow to the afternoon and tell Markus",
      ctx,
    );
    expect(out.specialists?.includes("scheduler") || out.toolUsed === "ask_clarification").toBe(
      true,
    );
    expect(out.message.text).toMatch(/No training tomorrow|Kein Training morgen/i);
    expect(out.message.text).toMatch(/Training block 15/i);
    const chips = out.message.clarifyOptions ?? [];
    expect(chips.length).toBeGreaterThanOrEqual(2);
    for (const c of chips) {
      expect(c.label).not.toMatch(/\d{4}-\d{2}-\d{2}/);
      expect(c.value).not.toMatch(/^\d{4}-\d{2}-\d{2}/);
    }
    // Compose to Markus should also appear (multi-intent)
    expect(
      out.specialists?.includes("mail") ||
        out.actionCards.some((c) => c.type === "send_email") ||
        /Markus/i.test(out.message.text),
    ).toBe(true);

    // Explicit clock moves must put ISO in newStart
    const clockMove = runAssistantTurnSync("move the ApexWear call to Thursday at 11", ctx);
    const ns = String(cardPayload(clockMove).newStart ?? "");
    expect(ns).toMatch(/^\d{4}-\d{2}-\d{2}T11:00/);
  });

  it("5 card-title clock equals Berlin local for seeded events", () => {
    const ctx = seedCtx();
    const cases: Array<{ text: string; id: string }> = [
      { text: "cancel the squad meeting on Thursday", id: "ms_evt_squad" },
      { text: "cancel friday's squad logistics", id: "ms_evt_16" },
      { text: "cancel the medical check", id: "ms_evt_medical" },
      { text: "sag das Training am Freitag ab", id: "g_evt_train_17" },
    ];
    for (const { text, id } of cases) {
      const ev = ctx.events.find((e) => e.sourceEventId === id);
      expect(ev, id).toBeTruthy();
      const berlin = formatClock24(ev!.start, "Europe/Berlin");
      const out = runAssistantTurnSync(text, ctx);
      const title = cardTitle(out);
      expect(title, text).toContain(berlin);
      // Must not show the raw UTC hour when it differs
      const utcHour = ev!.start.match(/T(\d{2}:\d{2})/)?.[1];
      if (utcHour && utcHour !== berlin) {
        expect(title, text).not.toContain(`· ${utcHour}`);
      }
    }
  });
});
