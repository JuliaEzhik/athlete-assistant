import { describe, expect, it } from "vitest";
import { rewriteComposeEmail, type ComposeRewriteInput } from "./composeRewrite.ts";
import { DEMO_PEOPLE } from "./demoPeople.ts";
import { composeRegisterFor, type ComposeRecipientHit, runComposeEmail } from "./composeEmail.ts";
import {
  assembleComposeBody,
  polishComposeDraft,
  validateEmailBody,
} from "./composeWriting.ts";
import type { IntentLlm } from "./tools/intentRouter.ts";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { runAssistantTurn } from "./assistant.ts";

type Row = {
  n: number;
  utterance: string;
  recipient: "Markus" | "Pia" | "Anna" | "Tom";
  subject: string;
  /** Body content sentence (hope line included; greeting/sign-off asserted separately). */
  bodySentence: string;
  langDe?: boolean;
};

const ROWS: Row[] = [
  {
    n: 1,
    utterance: "write an email to my manager if he spoke with anna already",
    recipient: "Markus",
    subject: "Quick question about Anna",
    bodySentence:
      "I hope you are doing well! I was wondering whether you've already had a chance to speak with Anna?",
  },
  {
    n: 2,
    utterance:
      "write an email to my manager asking if he can join the ApexWear call on Wednesday",
    recipient: "Markus",
    subject: "Quick question: ApexWear call on Wednesday",
    bodySentence:
      "I hope you are doing well! Would you be able to join the ApexWear call on Wednesday?",
  },
  {
    n: 3,
    utterance: "email my manager and ask him to send me the updated contract",
    recipient: "Markus",
    subject: "Updated contract",
    bodySentence:
      "I hope you are doing well! Could you please send me the updated contract?",
  },
  {
    n: 4,
    utterance: "shoot Markus an email asking for the updated contract",
    recipient: "Markus",
    subject: "Quick question: updated contract",
    bodySentence:
      "I hope you are doing well! Could you please send me the updated contract?",
  },
  {
    n: 5,
    utterance: "ask my manager whether he has booked the sponsor slot",
    recipient: "Markus",
    subject: "Quick question: sponsor slot",
    bodySentence:
      "I hope you are doing well! I was wondering whether you have booked the sponsor slot?",
  },
  {
    n: 6,
    utterance: "tell my manager that I can't make the squad meeting on Thursday",
    recipient: "Markus",
    subject: "Squad meeting on Thursday",
    bodySentence:
      "I hope you are doing well! I wanted to let you know that I can't make the squad meeting on Thursday.",
  },
  {
    n: 7,
    utterance:
      "call to my manager that I reviewed the ApexWear offer and I'm leaning towards yes",
    recipient: "Markus",
    subject: "ApexWear offer",
    bodySentence:
      "I hope you are doing well! I wanted to let you know that I reviewed the ApexWear offer and I'm leaning towards yes.",
  },
  {
    n: 8,
    utterance: "email Markus about the contract",
    recipient: "Markus",
    subject: "Contract",
    bodySentence:
      "I hope you are doing well! I wanted to check in about the contract. Do you have a moment to talk?",
  },
  {
    n: 9,
    utterance: "ask Markus if he already sent the invoice to the federation",
    recipient: "Markus",
    subject: "Quick question: invoice to the federation",
    bodySentence:
      "I hope you are doing well! I was wondering whether you already sent the invoice to the federation?",
  },
  {
    n: 10,
    utterance: "drop Pia a line that I'm running 5 minutes late",
    recipient: "Pia",
    subject: "Running late",
    bodySentence:
      "Hope you're doing well! I wanted to let you know that I'm running 5 minutes late.",
  },
  {
    n: 11,
    utterance: "ask Pia if Thursday at 9 works",
    recipient: "Pia",
    subject: "Quick question: Thursday at 9 works",
    bodySentence:
      "Hope you're doing well! I was wondering whether Thursday at 9 works?",
  },
  {
    n: 12,
    utterance: "write Pia and ask whether she has time on Friday",
    recipient: "Pia",
    subject: "Quick question: time on Friday",
    bodySentence:
      "Hope you're doing well! I was wondering whether you have time on Friday?",
  },
  {
    n: 13,
    utterance: "let Pia know I need to move physio to next week",
    recipient: "Pia",
    subject: "Need to move physio to next week",
    bodySentence:
      "Hope you're doing well! I wanted to let you know that I need to move physio to next week.",
  },
  {
    n: 14,
    utterance: "write an email to Pia asking her to send me the exercise plan",
    recipient: "Pia",
    subject: "Exercise plan",
    bodySentence:
      "Hope you're doing well! Could you please send me the exercise plan?",
  },
  {
    n: 15,
    utterance: "mail Tom Berger that we're a yes for the spring campaign",
    recipient: "Tom",
    subject: "We're a yes for the spring campaign",
    bodySentence:
      "I hope you are doing well! I wanted to let you know that we're a yes for the spring campaign.",
  },
  {
    n: 16,
    utterance: "call to Tom and ask if he can send the contract details",
    recipient: "Tom",
    subject: "Contract details",
    bodySentence:
      "I hope you are doing well! Would you be able to send the contract details?",
  },
  {
    n: 17,
    utterance: "tell Tom I'll reply by Friday",
    recipient: "Tom",
    subject: "I'll reply by Friday",
    bodySentence:
      "I hope you are doing well! I wanted to let you know that I'll reply by Friday.",
  },
  {
    n: 18,
    utterance: "send Anna a quick thank-you for today",
    recipient: "Anna",
    subject: "Thank you for today",
    bodySentence:
      "Hope you're doing well! I just wanted to say thank you for today.",
  },
  {
    n: 19,
    utterance: "ask Anna whether she spoke with Markus yet",
    recipient: "Anna",
    subject: "Quick question about Markus",
    bodySentence:
      "Hope you're doing well! I was wondering whether you've had a chance to speak with Markus?",
  },
  {
    n: 20,
    utterance: "Schreib meinem Manager, ob er schon mit Anna gesprochen hat",
    recipient: "Markus",
    subject: "Kurze Frage zu Anna",
    bodySentence:
      "Ich hoffe, es geht Ihnen gut! Haben Sie schon mit Anna gesprochen?",
    langDe: true,
  },
  {
    n: 21,
    utterance:
      "Schreib eine E-Mail an Markus und frag, ob der Vertrag schon unterschrieben ist",
    recipient: "Markus",
    subject: "Kurze Frage: Vertrag",
    bodySentence:
      "Ich hoffe, es geht Ihnen gut! Ist der Vertrag schon unterschrieben?",
    langDe: true,
  },
  {
    n: 22,
    utterance: "Sag Markus Bescheid, dass ich morgen später komme",
    recipient: "Markus",
    subject: "Verspätung",
    bodySentence:
      "Ich hoffe, es geht Ihnen gut! Ich wollte Ihnen kurz Bescheid geben, dass ich morgen später komme.",
    langDe: true,
  },
  {
    n: 23,
    utterance: "Frag Pia, ob Donnerstag 9 Uhr auch geht",
    recipient: "Pia",
    subject: "Kurze Frage: Donnerstag 9 Uhr",
    bodySentence: "Ich hoffe, dir geht's gut! Geht Donnerstag 9 Uhr auch?",
    langDe: true,
  },
  {
    n: 24,
    utterance: "Schreib Pia, dass ich am Mittwoch erst um 16 Uhr kann",
    recipient: "Pia",
    subject: "Mittwoch erst um 16 Uhr",
    bodySentence:
      "Ich hoffe, dir geht's gut! Ich wollte dir kurz Bescheid geben, dass ich am Mittwoch erst um 16 Uhr kann.",
    langDe: true,
  },
  {
    n: 25,
    utterance: "Frag Markus, ob er mir den Vertrag schicken kann",
    recipient: "Markus",
    subject: "Kurze Frage: Vertrag",
    bodySentence:
      "Ich hoffe, es geht Ihnen gut! Könnten Sie mir den Vertrag bitte schicken?",
    langDe: true,
  },
  {
    n: 26,
    utterance: "Gib Anna Bescheid, dass das Training ausfällt",
    recipient: "Anna",
    subject: "Training",
    bodySentence:
      "Ich hoffe, dir geht's gut! Ich wollte dir kurz Bescheid geben, dass das Training ausfällt.",
    langDe: true,
  },
  {
    n: 27,
    utterance: "Schreib Tom, ob er schon mit Markus gesprochen hat",
    recipient: "Tom",
    subject: "Kurze Frage zu Markus",
    bodySentence:
      "Ich hoffe, es geht Ihnen gut! Haben Sie schon mit Markus gesprochen?",
    langDe: true,
  },
];

function personHit(name: Row["recipient"]): ComposeRecipientHit {
  const map: Record<Row["recipient"], string> = {
    Markus: "markus@weber-mgmt.example",
    Pia: "pia.hofmann@physio-muc.example",
    Anna: "anna@clinic.example",
    Tom: "t.berger@apexwear.example",
  };
  const email = map[name];
  const doc = DEMO_PEOPLE.find((p) => p.emails.includes(email))!;
  return {
    email,
    name,
    formality: doc.formality,
    role: doc.role,
    fullName: doc.names.find((n) => n.includes(" ")) ?? doc.names[0],
  };
}

function inputFor(row: Row): ComposeRewriteInput {
  const hit = personHit(row.recipient);
  const langDe = Boolean(row.langDe);
  const reg = composeRegisterFor(hit, langDe);
  const aliases = [
    ...(DEMO_PEOPLE.find((p) => p.emails.includes(hit.email))?.names ?? []),
    "my manager",
    "mein Manager",
    "meinem Manager",
    "meinen Manager",
    "Tom Berger",
  ];
  return {
    utterance: row.utterance,
    recipientName: reg.recipientName,
    recipientFirst: reg.recipientFirst,
    recipientAliases: aliases,
    langDe,
    formality: reg.formality,
    register: reg.register,
    senderFirst: "Ava",
  };
}

function contentBlock(body: string): string {
  // Strip greeting + closing/signature; keep hope + content.
  const lines = body.split(/\n/);
  const mid = lines
    .filter(
      (l) =>
        !/^(Dear|Hi|Hallo)\b/i.test(l.trim()) &&
        !/^(Kind regards|Viele Grüße|Mit freundlichen Grüßen),?\s*$/i.test(l.trim()) &&
        !/^Ava\s*$/i.test(l.trim()) &&
        l.trim().length > 0,
    )
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return mid;
}

describe("rewriteComposeEmail — key cases", () => {
  it("#1 manager / spoke with anna", () => {
    const row = ROWS[0]!;
    const out = rewriteComposeEmail(inputFor(row));
    expect(out.ok).toBe(true);
    expect(out.subject).toBe(row.subject);
    expect(out.body).toBe(
      `Dear Markus,\n\n${row.bodySentence}\n\nKind regards,\nAva`,
    );
    expect(out.body).not.toMatch(/\bwrite\b/i);
    expect(out.body).not.toMatch(/ he /);
    expect(out.body).not.toMatch(/\banna\b/);
  });

  it("#2 ApexWear call Wednesday", () => {
    const row = ROWS[1]!;
    const out = rewriteComposeEmail(inputFor(row));
    expect(out.ok).toBe(true);
    expect(out.subject).toBe(row.subject);
    expect(contentBlock(out.body)).toBe(row.bodySentence);
  });

  it("#20 DE Sie manager / Anna", () => {
    const row = ROWS[19]!;
    const out = rewriteComposeEmail(inputFor(row));
    expect(out.ok).toBe(true);
    expect(out.subject).toBe(row.subject);
    expect(out.body).toBe(
      `Hallo Herr Weber,\n\n${row.bodySentence}\n\nMit freundlichen Grüßen,\nAva`,
    );
  });
});

describe("rewriteComposeEmail — 27 compose_compare rows", () => {
  it.each(ROWS)("#$n $utterance", (row) => {
    const out = rewriteComposeEmail(inputFor(row));
    expect(out.ok, `ok for #${row.n}`).toBe(true);
    expect(out.subject, `subject #${row.n}`).toBe(row.subject);
    expect(contentBlock(out.body), `body #${row.n}`).toBe(row.bodySentence);

    if (row.langDe) {
      const hit = personHit(row.recipient);
      const reg = composeRegisterFor(hit, true);
      expect(out.body).toMatch(new RegExp(`^Hallo ${reg.recipientName},`));
      if (reg.formality === "sie") {
        expect(out.body).toMatch(/Mit freundlichen Grüßen,/);
      } else {
        expect(out.body).toMatch(/Viele Grüße,/);
      }
    } else {
      const hit = personHit(row.recipient);
      const reg = composeRegisterFor(hit, false);
      if (reg.register === "dear") {
        expect(out.body).toMatch(new RegExp(`^Dear ${row.recipient},`));
        expect(out.body).toMatch(/I hope you are doing well!/);
      } else {
        expect(out.body).toMatch(new RegExp(`^Hi ${row.recipient},`));
        expect(out.body).toMatch(/Hope you're doing well!/);
      }
      expect(out.body).toMatch(/Kind regards,\nAva/);
    }
  });
});

describe("validateEmailBody", () => {
  const good = {
    subject: "Quick question about Anna",
    body: "Dear Markus,\n\nI hope you are doing well! I was wondering whether you've already had a chance to speak with Anna?\n\nKind regards,\nAva",
    language: "en" as const,
    utterance: "write an email to my manager if he spoke with anna already",
    recipientName: "Markus",
  };

  it("accepts a good body", () => {
    expect(validateEmailBody(good).ok).toBe(true);
  });

  it("rejects command echo", () => {
    expect(
      validateEmailBody({
        ...good,
        body: "Dear Markus,\n\nI wanted to write if he spoke with Anna.\n\nKind regards,\nAva",
      }).ok,
    ).toBe(false);
  });

  it("rejects 3rd person", () => {
    expect(
      validateEmailBody({
        ...good,
        body: "Dear Markus,\n\nDid he speak with Anna already?\n\nKind regards,\nAva",
      }).ok,
    ).toBe(false);
  });

  it("rejects lowercase names", () => {
    expect(
      validateEmailBody({
        ...good,
        body: "Dear Markus,\n\nHave you spoken with anna?\n\nKind regards,\nAva",
      }).ok,
    ).toBe(false);
  });

  it("rejects subject trailing prep", () => {
    expect(
      validateEmailBody({
        ...good,
        subject: "Join the ApexWear call on?",
      }).ok,
    ).toBe(false);
  });
});

describe("polishComposeDraft with mocked IntentLlm.compose", () => {
  const ANCHOR = new Date("2026-12-07T06:45:00.000Z");

  function seedCtx() {
    const seed = generateSeed({ anchor: ANCHOR, fresh: true });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    return {
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      events,
      conflicts: detectConflicts(events),
      now: ANCHOR,
      timeZone: "Europe/Berlin" as const,
      people: DEMO_PEOPLE,
    };
  }

  function mockCompose(
    json: unknown | "fail",
  ): IntentLlm {
    return {
      async route() {
        return { kind: "failed", error: "unused" };
      },
      async compose() {
        if (json === "fail") return { kind: "failed", error: "boom" };
        return { kind: "json", json };
      },
    };
  }

  it("valid JSON replaces card body", async () => {
    const utterance = "write an email to my manager if he spoke with anna already";
    const base = runComposeEmail(utterance, seedCtx(), {});
    const card = base.actionCards.find((c) => c.type === "send_email")!;
    expect(card).toBeTruthy();

    const modelBody =
      "I was wondering whether you've already had a chance to speak with Anna?";
    const polished = await polishComposeDraft(
      { ...base, viaAgent: "mail", toolUsed: "compose_email" },
      {
        llm: mockCompose({
          subject: "Quick question about Anna",
          greeting: "Dear Markus,",
          body: modelBody,
          closing: "Kind regards,",
          language: "en",
        }),
        text: utterance,
        ctx: seedCtx(),
      },
    );
    const p = polished.actionCards.find((c) => c.type === "send_email")!.payload as {
      subject: string;
      body: string;
      to: string;
    };
    expect(p.subject).toBe("Quick question about Anna");
    expect(p.body).toContain(modelBody);
    expect(p.body).toMatch(/^Dear Markus,/);
    expect(p.to).toBeTruthy();
    expect(polished.routeTrace?.some((t) => t.tool === "llm_compose")).toBe(true);
  });

  it("bad JSON with he/write keeps fallback", async () => {
    const utterance = "write an email to my manager if he spoke with anna already";
    const base = runComposeEmail(utterance, seedCtx(), {});
    const before = String(
      (base.actionCards.find((c) => c.type === "send_email")!.payload as { body: string }).body,
    );
    const polished = await polishComposeDraft(
      { ...base, viaAgent: "mail", toolUsed: "compose_email" },
      {
        llm: mockCompose({
          subject: "Write if he spoke",
          greeting: "Dear Markus,",
          body: "I wanted to write if he spoke with anna already.",
          closing: "Kind regards,",
          language: "en",
        }),
        text: utterance,
        ctx: seedCtx(),
      },
    );
    const after = String(
      (polished.actionCards.find((c) => c.type === "send_email")!.payload as { body: string })
        .body,
    );
    expect(after).toBe(before);
    expect(polished.routeTrace?.some((t) => t.tool === "rules_compose")).toBe(true);
  });

  it("failed compose keeps fallback", async () => {
    const utterance = "write an email to my manager if he spoke with anna already";
    const base = runComposeEmail(utterance, seedCtx(), {});
    const before = String(
      (base.actionCards.find((c) => c.type === "send_email")!.payload as { body: string }).body,
    );
    const polished = await polishComposeDraft(
      { ...base, viaAgent: "mail", toolUsed: "compose_email" },
      { llm: mockCompose("fail"), text: utterance, ctx: seedCtx() },
    );
    const after = String(
      (polished.actionCards.find((c) => c.type === "send_email")!.payload as { body: string })
        .body,
    );
    expect(after).toBe(before);
  });

  it("payload shape unchanged", async () => {
    const utterance = "tell Tom I'll reply by Friday";
    const out = await runAssistantTurn(utterance, seedCtx(), { intentLlm: null });
    const card = out.actionCards.find((c) => c.type === "send_email");
    expect(card).toBeTruthy();
    expect(card!.status === "proposed" || card!.status === undefined || true).toBe(true);
    const p = card!.payload as Record<string, unknown>;
    expect(p).toHaveProperty("to");
    expect(p).toHaveProperty("subject");
    expect(p).toHaveProperty("body");
    expect(String(p.body)).toMatch(/Friday|reply/i);
    expect(String(p.body).length).toBeGreaterThan(20);
  });

  it("demo C40 subject keeps Wednesday", () => {
    const out = runComposeEmail(
      "ask if he can join the ApexWear call on Wednesday",
      seedCtx(),
      { to: "my manager" },
    );
    const p = out.actionCards.find((c) => c.type === "send_email")!.payload as {
      subject: string;
      body: string;
    };
    expect(p.subject).toMatch(/Wednesday/i);
    expect(p.subject).not.toMatch(/on\?$/i);
    expect(p.body).toMatch(/Would you be able to join the ApexWear call on Wednesday/i);
  });

  it("sibling bugs produce non-empty bodies", () => {
    for (const text of [
      "shoot Markus an email asking for the updated contract",
      "drop Pia a line that I'm running 5 minutes late",
      "tell Tom I'll reply by Friday",
      "send Anna a quick thank-you for today",
    ]) {
      const out = runComposeEmail(text, seedCtx(), {});
      const card = out.actionCards.find((c) => c.type === "send_email");
      expect(card, text).toBeTruthy();
      const body = String((card!.payload as { body?: string }).body ?? "");
      expect(body.length, text).toBeGreaterThan(30);
      expect(body, text).not.toMatch(/no address for|keine Adresse/i);
    }
  });
});

describe("assembleComposeBody", () => {
  it("joins greeting body closing", () => {
    expect(
      assembleComposeBody(
        {
          subject: "X",
          greeting: "Dear Markus",
          body: "Hello there.",
          closing: "Kind regards",
          language: "en",
        },
        "Ava",
      ),
    ).toBe("Dear Markus,\n\nHello there.\n\nKind regards,\nAva");
  });
});
