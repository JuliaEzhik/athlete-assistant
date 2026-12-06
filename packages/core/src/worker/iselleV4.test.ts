/**
 * Hotfix regressions for cursor_improve_from_testing_v4.md §3 (1,2,3,4,5,7,8,9).
 */
import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { runAssistantTurnSync } from "./assistant.ts";
import { runComposeEmail } from "./composeEmail.ts";
import { nextConversationState } from "./conversationState.ts";
import {
  isMeetingConfirmSkip,
  extractFromUtterance,
} from "./meetingFlow.ts";
import {
  briefingDateFromText,
  resolveRecapArgs,
  wantsDailyBriefing,
} from "./tools/regexFallback.ts";
import {
  isFullNewRequest,
  isTopicChange,
  resolvePendingClarification,
} from "./tools/resolvePendingClarification.ts";
import { resolvePerson } from "./tools/resolvePerson.ts";

const ANCHOR = new Date("2026-12-07T06:45:00.000Z"); // Mon 7 Dec 07:45 Berlin
const EVENING = new Date("2026-12-07T18:00:00.000Z"); // Mon 7 Dec 19:00 Berlin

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

describe("v4 §3 hotfixes", () => {
  it("1 compose subject keeps Wednesday, no trailing on?", () => {
    const out = runComposeEmail(
      "ask if he can join the ApexWear call on Wednesday",
      seedCtx(),
      { to: "Markus Weber", intent: "ask if he can join the ApexWear call on Wednesday" },
    );
    const card = out.actionCards.find((c) => c.type === "send_email");
    const subject = String((card?.payload as { subject?: string } | undefined)?.subject ?? "");
    expect(subject).toMatch(/Wednesday|Mittwoch/i);
    expect(subject).not.toMatch(/on\?$/i);
    expect(subject).not.toMatch(/Join the ApexWear call on\?/i);
  });

  it("1b statement subject has no forced ?", () => {
    const out = runComposeEmail(
      "Schreib Markus, dass ich den Vertrag gelesen habe",
      seedCtx(),
      {},
    );
    const card = out.actionCards.find((c) => c.type === "send_email");
    const subject = String((card?.payload as { subject?: string } | undefined)?.subject ?? "");
    expect(subject).toMatch(/Vertrag/i);
    expect(subject).not.toMatch(/\?$/);
  });

  it("2 meeting with Anna → anna@clinic, never Ava", () => {
    const ctx = seedCtx();
    const anna = resolvePerson("Anna", ctx);
    expect(anna && !("candidates" in anna) ? anna.email : "").toMatch(/anna@clinic/i);

    for (const text of [
      "meeting with Anna on Friday",
      "Mach mir einen Termin mit Anna am Freitag, eine Stunde",
    ]) {
      const slots = extractFromUtterance(text, ANCHOR, "Europe/Berlin", ctx);
      const emails = (slots.attendees ?? []).map((a) => (a.email ?? "").toLowerCase());
      expect(emails.some((e) => e.includes("anna@clinic")), text).toBe(true);
      expect(emails.some((e) => /ava@|lindgren/i.test(e)), text).toBe(false);
      expect((slots.attendees ?? []).map((a) => a.name).join(" "), text).not.toMatch(/^ava$/i);
    }
  });

  it("3 full cancel while pending is new_request, not fuzzy Wed pick", () => {
    expect(isFullNewRequest("sag das Training am Freitag ab")).toBe(true);
    const pending = {
      question: "Which event?",
      options: [
        { label: "Training block 16 · Wed 9 Dec · 07:00", value: "evt_wed" },
        { label: "Training block 17 · Fri 11 Dec · 07:00", value: "evt_fri" },
      ],
      bestGuess: "evt_wed",
      forTool: "edit_event" as const,
      missingSlot: "event" as const,
      utterance: "move training",
      partialArgs: {},
    };
    expect(isTopicChange("sag das Training am Freitag ab", pending)).toBe(true);
    const resolved = resolvePendingClarification("sag das Training am Freitag ab", pending);
    expect(resolved?.kind).toBe("clear");

    const out = runAssistantTurnSync("sag das Training am Freitag ab", seedCtx());
    const blob = `${out.message.text} ${JSON.stringify(out.actionCards)}`;
    expect(blob).toMatch(/Training/i);
    expect(blob).toMatch(/Fr|Freitag|11\.?\s*Dez|11 Dec/i);
    expect(blob).not.toMatch(/Wed 9|Mi 9\.?\s*Dez|9\.?\s*Dez.*Training/i);
  });

  it("4 rename then move it keeps focused event (never send_email)", () => {
    const ctx = seedCtx();
    const rename = runAssistantTurnSync("rename the medical check to Sports medical", ctx);
    expect(rename.focusedEventId).toBeTruthy();
    const focus = nextConversationState(undefined, rename);
    const move = runAssistantTurnSync("move it to 16:30", ctx, { focus });
    expect(move.actionCards.some((c) => c.type === "send_email")).toBe(false);
    const card = move.actionCards.find((c) => c.type === "update_event");
    expect(card).toBeTruthy();
    expect((card!.payload as { eventId?: string }).eventId).toBe(rename.focusedEventId);
  });

  it("5 sticky compose yields to next-meeting question", () => {
    const ctx = seedCtx();
    const compose = runAssistantTurnSync("Schreib eine E-Mail an Markus", ctx);
    const focus = nextConversationState(undefined, compose);
    expect(focus.composeDraft?.to).toBeTruthy();
    const next = runAssistantTurnSync("wann ist mein nächstes Meeting?", ctx, { focus });
    expect(next.toolUsed, next.message.text.slice(0, 160)).not.toBe("compose_email");
    expect(next.toolUsed === "prep_next_meeting" || /meeting|termin|nächst/i.test(next.message.text)).toBe(
      true,
    );
    expect(next.message.text).not.toMatch(/keine Adresse für|no address for|Move/i);
  });

  it("5b sticky compose + next-meeting parks draft when ISELLE_UNDERSTAND_V2=1", () => {
    const prev = process.env.ISELLE_UNDERSTAND_V2;
    process.env.ISELLE_UNDERSTAND_V2 = "1";
    try {
      const ctx = seedCtx();
      const compose = runAssistantTurnSync("Schreib eine E-Mail an Markus", ctx);
      const focus = nextConversationState(undefined, compose);
      expect(focus.composeDraft?.to).toBeTruthy();
      const next = runAssistantTurnSync("wann ist mein nächstes Meeting?", ctx, { focus });
      expect(next.toolUsed, next.message.text.slice(0, 160)).not.toBe("compose_email");
      expect(next.toolUsed).toBe("prep_next_meeting");
      expect(next.composeDraft).toBeNull();
      expect(next.parkedComposeDraft?.to).toBeTruthy();
      expect(next.message.clarifyOptions?.some((c) => /back_to_draft|Back to the draft|Zurück zum Entwurf/i.test(c.value + c.label))).toBe(
        true,
      );
    } finally {
      if (prev === undefined) delete process.env.ISELLE_UNDERSTAND_V2;
      else process.env.ISELLE_UNDERSTAND_V2 = prev;
    }
  });

  it("5c open pending + cancel Training is new cancel (not Wed pick)", () => {
    const pending = {
      question: "Which event?",
      options: [
        { label: "Training block 16 · Wed 9 Dec · 07:00", value: "evt_wed" },
        { label: "Training block 17 · Fri 11 Dec · 07:00", value: "evt_fri" },
      ],
      bestGuess: "evt_wed",
      forTool: "edit_event" as const,
      missingSlot: "event" as const,
      utterance: "move training",
      partialArgs: {},
    };
    const focus = { pendingClarification: pending };
    const out = runAssistantTurnSync("sag das Training am Freitag ab", seedCtx(), { focus });
    const blob = `${out.message.text} ${JSON.stringify(out.actionCards)}`;
    expect(out.toolUsed, blob.slice(0, 200)).not.toBe("ask_clarification");
    expect(blob).toMatch(/Training/i);
    expect(blob).toMatch(/Fr|Freitag|11\.?\s*Dez|11 Dec/i);
  });

  it("5d open meeting draft + availability is not meeting hijack", () => {
    const ctx = seedCtx();
    const start = runAssistantTurnSync("meeting with Markus on Friday", ctx);
    const focus = nextConversationState(undefined, start);
    expect(focus.meetingDraft?.status === "collecting" || focus.meetingDraft?.status === "summary").toBe(
      true,
    );
    const ask = runAssistantTurnSync("is Thursday at 4pm open?", ctx, { focus });
    expect(ask.toolUsed, ask.message.text.slice(0, 200)).toBe("check_attendee_availability");
    expect(ask.message.text).toMatch(/^(Yes|No)\b|frei|busy|open/i);
    expect(ask.message.text).not.toMatch(/Nothing left in that window/i);
  });

  it("5e open meeting draft + availability parks when ISELLE_UNDERSTAND_V2=1", () => {
    const prev = process.env.ISELLE_UNDERSTAND_V2;
    try {
      const ctx = seedCtx();
      // Start draft on legacy ladder, then switch flag for the sticky ask.
      const start = runAssistantTurnSync("meeting with Markus on Friday", ctx);
      const focus = nextConversationState(undefined, start);
      expect(focus.meetingDraft).toBeTruthy();
      process.env.ISELLE_UNDERSTAND_V2 = "1";
      const ask = runAssistantTurnSync("is Thursday at 4pm open?", ctx, { focus });
      expect(ask.toolUsed, ask.message.text.slice(0, 160)).toBe("check_attendee_availability");
      expect(ask.meetingDraft).toBeNull();
      expect(ask.parkedMeetingDraft).toBeTruthy();
    } finally {
      if (prev === undefined) delete process.env.ISELLE_UNDERSTAND_V2;
      else process.env.ISELLE_UNDERSTAND_V2 = prev;
    }
  });

  it("7 briefingDateFromText uses frozen now for tonight", () => {
    expect(wantsDailyBriefing("anything left tonight?", EVENING)).toBe(true);
    const date = briefingDateFromText("anything left tonight?", EVENING);
    expect(date).toMatch(/today|tonight|2026-12-07/i);
  });

  it("7b tonight briefing turn uses frozen evening now, not wall clock", () => {
    const ctx = seedCtx(EVENING);
    for (const text of ["tonight", "anything left tonight?"]) {
      const out = runAssistantTurnSync(text, ctx);
      expect(wantsDailyBriefing(text, EVENING), text).toBe(true);
      expect(out.toolUsed, `${text}: ${out.message.text.slice(0, 120)}`).toBe("daily_briefing");
      expect(out.briefingDate ?? out.message.text).toMatch(/2026-12-07|Today|Heute|Mon|Montag|7\.?\s*Dez/i);
    }
  });

  it("8 missed today → recap from today not yesterday", () => {
    const args = resolveRecapArgs("anything I missed today?", ANCHOR);
    expect(args.from).toBe("2026-12-07");
  });

  it("9 meeting confirm lexicon", () => {
    for (const t of [
      "looks good",
      "sounds good",
      "ja, so passt das",
      "yes, book it",
      "perfekt, so",
    ]) {
      expect(isMeetingConfirmSkip(t), t).toBe(true);
    }
  });
});
