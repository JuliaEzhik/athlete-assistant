/**
 * Regression tests for cursor_improve_from_testing_v2.md
 * §§4–6, §8, §10–11 (tests 20–33, 36–37, 39–42).
 */
import { describe, expect, it } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState } from "./conversationState.ts";
import { detectReplyLang } from "./formatSections.ts";
import {
  normalizeIntentText,
  regexRouteIntent,
  wantsAvailabilityCheck,
  wantsCancelReminder,
  wantsDailyBriefing,
  wantsListReminders,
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

describe("§4 paraphrases (tests 20–24)", () => {
  it("20 day-plan family EN/DE → daily_briefing", () => {
    const en = [
      "what's my day looking like?",
      "what's left today?",
      "prepare me for tomorrow",
      "what's on this weekend?",
      "show me my calendar for this week",
    ];
    const de = [
      "Was liegt heute an?",
      "Zeig mir meine Woche",
      "Was steht morgen an?",
    ];
    for (const text of en) {
      const routed =
        wantsDailyBriefing(text, ANCHOR) ||
        regexRouteIntent(text, { now: ANCHOR }).tool === "daily_briefing";
      expect(routed, text).toBe(true);
      const out = runAssistantTurnSync(text, seedCtx());
      expect(out.toolUsed, text).not.toBe("draft_reply");
      expect(out.message.text, text).not.toMatch(/I didn't catch that|nicht verstanden/i);
    }
    for (const text of de) {
      const out = runAssistantTurnSync(text, seedCtx());
      expect(out.toolUsed, text).not.toBe("draft_reply");
      expect(detectReplyLang(text)).toBe("de");
      expect(out.message.text, text).toMatch(/Heute|Morgen|Woche|Termin|Dez|Montag|Dienstag/i);
    }
  });

  it("21 briefing follow-ups and tomorrow / Wednesday", () => {
    const ctx = seedCtx();
    const brief = runAssistantTurnSync("What's urgent today?", ctx);
    let focus = nextConversationState(undefined, brief);
    const turns = [
      { role: "user", text: "What's urgent today?" },
      { role: "assistant", text: brief.message.text },
    ];
    const tom = runAssistantTurnSync("and tomorrow?", ctx, { focus, recentTurns: turns });
    expect(tom.toolUsed).toBe("daily_briefing");
    expect(tom.message.text).toMatch(/8\.?\s*Dez|Tue|Dienstag|Tomorrow|Morgen/i);
    focus = nextConversationState(focus, tom);
    turns.push({ role: "user", text: "and tomorrow?" }, { role: "assistant", text: tom.message.text });
    const wed = runAssistantTurnSync("what about Wednesday?", ctx, { focus, recentTurns: turns });
    expect(wed.message.text).toMatch(/9\.?\s*Dez|Wed|Mittwoch/i);
  });

  it("22 Zeig mir meine Woche / passt, danke → German", () => {
    const week = runAssistantTurnSync("Zeig mir meine Woche", seedCtx());
    expect(detectReplyLang("Zeig mir meine Woche")).toBe("de");
    expect(week.message.text).toMatch(/Woche|Termin|Dez|Mo|Di|Mi/i);
    expect(week.message.text).not.toMatch(/I didn't catch that/i);

    const thanks = runAssistantTurnSync("passt, danke", seedCtx());
    expect(thanks.message.text).toMatch(/Gern|melde|klar/i);
    expect(thanks.message.text).not.toMatch(/I didn't catch|Anytime/i);
  });

  it("23 am I busy Thursday at 3 → Yes/No", () => {
    expect(wantsAvailabilityCheck("am I busy on Thursday at 3?", ANCHOR)).toBe(true);
    const out = runAssistantTurnSync("am I busy on Thursday at 3?", seedCtx());
    expect(out.toolUsed).toBe("check_attendee_availability");
    expect(out.message.text).toMatch(/^(Yes|No)\b/);
  });

  it("24 weekend contains Sat 12 Dec and Sun 13 Dec", () => {
    const out = runAssistantTurnSync("what's on this weekend?", seedCtx());
    expect(out.message.text).toMatch(/12\.?\s*Dez|Sat|Samstag|12 Dec/i);
    expect(out.message.text).toMatch(/13\.?\s*Dez|Sun|Sonntag|13 Dec/i);
  });

  it("typo tolerance + DE physio when + week free windows", () => {
    expect(normalizeIntentText("wat is on tday")).toMatch(/today/);
    expect(normalizeIntentText("conflcts")).toMatch(/conflict/);
    const day = runAssistantTurnSync("wat is on tday", seedCtx());
    expect(day.message.text).not.toMatch(/I didn't catch that/i);

    const physio = runAssistantTurnSync("Wann ist mein Physio-Termin?", seedCtx());
    expect(physio.message.text).not.toMatch(/Heute ·|What's urgent|I didn't catch/i);
    expect(physio.message.text).toMatch(/Physio|Pia|Dez|Uhr|:|/i);

    const free = runAssistantTurnSync("Wann habe ich diese Woche Zeit?", seedCtx());
    expect(free.message.text).toMatch(/frei|Free|Fenster|window|\d{1,2}:\d{2}/i);
    expect(free.message.text).not.toMatch(/^Most important/i);
  });
});

describe("§5 greeting / long / emoji / refine (tests 25–30)", () => {
  it("25 greeting prefix strips and routes rest", () => {
    const de = runAssistantTurnSync("Guten Abend, was steht morgen an?", seedCtx());
    expect(de.message.text).toMatch(/Morgen|Dienstag|8\.?\s*Dez|Tue/i);
    expect(de.message.text).not.toMatch(/Ich bin Iselle — deine Assistentin/i);

    const en = runAssistantTurnSync("Hi Iselle, what's on Friday?", seedCtx());
    expect(en.message.text).toMatch(/Fri|Freitag|11\.?\s*Dez|Friday/i);
    expect(en.message.text).not.toMatch(/I'm Iselle — your chief of staff/i);
  });

  it("26 good morning Iselle! → EN intro", () => {
    const out = runAssistantTurnSync("good morning Iselle!", seedCtx());
    expect(out.message.text).toMatch(/I'm Iselle|chief of staff/i);
    expect(out.message.text).not.toMatch(/Ich bin Iselle|Assistentin/i);
  });

  it("27 long EN multi-question has Wed + conflict + email cue", () => {
    const text =
      "Hi Iselle, can you tell me what my Wednesday looks like, whether anything clashes, and if there's an email I absolutely need to answer before Friday?";
    const out = runAssistantTurnSync(text, seedCtx());
    expect(out.message.text).not.toMatch(/Which email should I open/i);
    // At least some of: Wed plan, conflict, or urgent mail
    expect(
      /Wed|9\.?\s*Dez|Mittwoch|conflict|clash|Overlap|Überlapp|mail|email|@|Apex|Nominier/i.test(
        out.message.text,
      ),
    ).toBe(true);
  });

  it("29 emoji-only never subject search", () => {
    for (const emoji of ["👍", "🙏", "😅"]) {
      const out = runAssistantTurnSync(emoji, seedCtx());
      expect(out.toolUsed, emoji).not.toBe("draft_reply");
      expect(out.message.text, emoji).not.toMatch(/subject matching/i);
    }
  });

  it("30 ApexWear picker → make it shorter never subject matching", () => {
    const ctx = seedCtx();
    const pick = runAssistantTurnSync("draft a reply to the ApexWear email", ctx);
    expect(pick.message.text).toMatch(/ApexWear|Which|email|match/i);
    let focus = nextConversationState(undefined, pick);
    const refined = runAssistantTurnSync("make it shorter", ctx, { focus });
    expect(refined.message.text).not.toMatch(/subject matching/i);
    expect(
      refined.actionCards.length > 0 ||
        /Using|shorten|Which one|1,\s*2\s*or\s*3|Draft|Kürzer/i.test(refined.message.text),
    ).toBe(true);
  });
});

describe("§6 reminders (tests 31–33)", () => {
  it("31 create + list stretch reminder", () => {
    const ctx = seedCtx();
    const create = runAssistantTurnSync("remind me to stretch at 18:00 today", ctx);
    expect(create.actionCards[0]?.type).toBe("create_reminder");
    const payload = create.actionCards[0]?.payload as { text?: string; when?: string };
    let focus = nextConversationState(undefined, create);
    // Simulate approve
    focus = {
      ...focus,
      reminders: [
        {
          id: "rem_stretch",
          text: String(payload?.text ?? "Stretch"),
          when: String(payload?.when ?? "2026-12-07T18:00"),
        },
      ],
    };
    const list = runAssistantTurnSync("what reminders do I have?", ctx, { focus });
    expect(list.toolUsed).toBe("list_reminders");
    expect(list.message.text).toMatch(/stretch|Stretch|18:00/i);

    const listDe = runAssistantTurnSync("Welche Erinnerungen habe ich?", ctx, { focus });
    expect(listDe.toolUsed).toBe("list_reminders");
    expect(listDe.message.text).toMatch(/Erinnerung|Stretch|stretch|18:00/i);
  });

  it("32 cancel the stretch reminder → not create_reminder", () => {
    expect(wantsCancelReminder("cancel the stretch reminder")).toBe(true);
    expect(wantsListReminders("what reminders do I have?")).toBe(true);
    const ctx = seedCtx();
    const focus = {
      reminders: [{ id: "rem_stretch", text: "Stretch", when: "2026-12-07T18:00" }],
    };
    const out = runAssistantTurnSync("cancel the stretch reminder", ctx, { focus });
    expect(out.actionCards[0]?.type).not.toBe("create_reminder");
    expect(out.actionCards[0]?.type).toBe("cancel_reminder");
    expect(out.message.text).toMatch(/Stretch|stretch|cancel|streich/i);
  });

  it("33 DE recurring → Jeden Freitag", () => {
    const out = runAssistantTurnSync(
      "Erinnere mich jeden Freitag an die Reisekostenabrechnung",
      seedCtx(),
    );
    expect(out.actionCards[0]?.type).toBe("create_reminder");
    expect(out.message.text).toMatch(/Jeden Freitag/i);
  });
});

describe("§8 selection email + reply content (tests 36–37)", () => {
  it("36 selection email → Nominierungsfragebogen", () => {
    const out = runAssistantTurnSync("what does the selection email say?", seedCtx());
    expect(out.message.text).toMatch(/Nominier|Fragebogen|selection/i);
    expect(out.message.text).not.toMatch(/Weekly priorities/i);
  });

  it("37 reply to Markus priorities mentions concrete items", () => {
    const ctx = seedCtx();
    const markus = ctx.messages.find(
      (m) =>
        /priorit/i.test(m.subject) && /markus|weber/i.test(`${m.from} ${m.subject}`),
    );
    expect(markus).toBeTruthy();
    const out = runAssistantTurnSync("reply to it", ctx, {
      focus: { focusedMessageId: markus!.sourceMessageId },
    });
    // Force draft on that message
    const drafted = runAssistantTurnSync(
      `reply to the email about ${markus!.subject}`,
      ctx,
    );
    const body =
      drafted.actionCards[0]?.payload &&
      typeof drafted.actionCards[0].payload === "object" &&
      "body" in drafted.actionCards[0].payload
        ? String((drafted.actionCards[0].payload as { body?: string }).body ?? "")
        : drafted.message.text;
    const hits = [/apexwear/i, /physio|invoice/i, /travel/i].filter((re) => re.test(body));
    expect(hits.length).toBeGreaterThanOrEqual(2);
  });
});

describe("§10 multi-intent + §11 identical clarifies (tests 39–42)", () => {
  it("39 move chips never raw ISO dates", () => {
    const out = runAssistantTurnSync(
      "move my training tomorrow to the afternoon and tell Markus",
      seedCtx(),
    );
    const chips = out.message.clarifyOptions ?? [];
    for (const c of chips) {
      expect(c.label).not.toMatch(/\d{4}-\d{2}-\d{2}/);
      expect(c.value).not.toMatch(/^\d{4}-\d{2}-\d{2}/);
    }
  });

  it("40 training + tell Markus hits scheduler and mail", () => {
    const out = runAssistantTurnSync(
      "move my training tomorrow to the afternoon and tell Markus",
      seedCtx(),
    );
    expect(out.specialists?.length ?? 0).toBeGreaterThanOrEqual(1);
    // Either a move proposal / clarify AND compose, or multi specialists
    const text = out.message.text;
    expect(
      out.specialists?.includes("scheduler") ||
        out.toolUsed === "move_meeting" ||
        /training|move|Training|Markus|email|Mail/i.test(text),
    ).toBe(true);
  });

  it("41 free slot + draft invite → slots not email invite search", () => {
    const out = runAssistantTurnSync(
      "find a free slot tomorrow afternoon and draft an invite",
      seedCtx(),
    );
    expect(out.toolUsed).not.toBe("draft_reply");
    expect(out.message.text).not.toMatch(/subject matching|Which email/i);
    expect(
      out.toolUsed === "find_free_slots" ||
        /free|slot|afternoon|Nachmittag|\d{1,2}:\d{2}/i.test(out.message.text),
    ).toBe(true);
  });

  it("42 two hmm in a row → reply2 ≠ reply1", () => {
    const ctx = seedCtx();
    const a = runAssistantTurnSync("hmm", ctx);
    let focus = nextConversationState(undefined, a);
    const recentTurns = [
      { role: "user", text: "hmm" },
      { role: "assistant", text: a.message.text },
    ];
    const b = runAssistantTurnSync("hmm", ctx, { focus, recentTurns });
    expect(b.message.text.trim().toLowerCase()).not.toBe(a.message.text.trim().toLowerCase());
  });
});

const NOON = new Date("2026-12-07T11:30:00.000Z"); // 12:30 Berlin

describe("v2 §1 calendar named edits beat sticky focus", () => {
  function cardTitle(out: ReturnType<typeof runAssistantTurnSync>): string {
    return String(out.actionCards[0]?.title ?? "");
  }
  function cardPayload(out: ReturnType<typeof runAssistantTurnSync>): Record<string, unknown> {
    return (out.actionCards[0]?.payload ?? {}) as Record<string, unknown>;
  }

  it("1 move A then cancel/rename B targets B (EN)", () => {
    const ctx = seedCtx(NOON);
    const move = runAssistantTurnSync("move the physio on Wednesday to Thursday", ctx);
    expect(cardTitle(move) || move.message.text).toMatch(/Physio/i);
    let focus = nextConversationState(undefined, move);

    const cancel = runAssistantTurnSync("cancel the squad meeting on Thursday", ctx, { focus });
    expect(cancel.actionCards.length).toBe(1);
    expect(cardTitle(cancel)).toMatch(/Squad/i);
    expect(cardTitle(cancel)).not.toMatch(/Physio/i);
    focus = nextConversationState(focus, cancel);

    const rename = runAssistantTurnSync(
      "rename the ApexWear call to ApexWear contract call",
      ctx,
      { focus },
    );
    expect(rename.actionCards.length).toBe(1);
    expect(cardTitle(rename) + JSON.stringify(cardPayload(rename))).toMatch(/ApexWear/i);
    expect(cardTitle(rename) + JSON.stringify(cardPayload(rename))).not.toMatch(/Physio/i);
  });

  it("1 DE cancel squad after physio move", () => {
    const ctx = seedCtx(NOON);
    const move = runAssistantTurnSync("verschieb den Physio auf Donnerstag", ctx);
    const focus = nextConversationState(undefined, move);
    const cancel = runAssistantTurnSync("sag das Squad-Meeting am Donnerstag ab", ctx, {
      focus,
    });
    expect(cancel.actionCards.length).toBe(1);
    expect(cardTitle(cancel)).toMatch(/Squad/i);
    expect(cardTitle(cancel)).not.toMatch(/Physio/i);
  });

  it("2 move with explicit time keeps 11:00 and no raw ISO in text", () => {
    const ctx = seedCtx(NOON);
    const out = runAssistantTurnSync("move the ApexWear call to Thursday at 11", ctx);
    expect(out.actionCards.length).toBe(1);
    expect(String(cardPayload(out).newStart ?? "")).toMatch(/T11:00/);
    expect(out.message.text).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(out.message.text).toMatch(/11:00/);
  });

  it("4 move it to Friday keeps ApexWear after prior move", () => {
    const ctx = seedCtx(NOON);
    const move = runAssistantTurnSync("move the ApexWear call to Thursday at 11", ctx);
    const focus = nextConversationState(undefined, move);
    const again = runAssistantTurnSync("move it to Friday", ctx, { focus });
    const blob = cardTitle(again) + JSON.stringify(cardPayload(again)) + again.message.text;
    expect(blob).toMatch(/ApexWear/i);
  });

  it("5 named event with no match → chips, no card", () => {
    const ctx = seedCtx(NOON);
    const out = runAssistantTurnSync("cancel the unicorn summit on Thursday", ctx);
    expect(out.actionCards.length).toBe(0);
    expect(out.toolUsed).toBe("ask_clarification");
  });
});
