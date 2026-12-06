/**
 * Unit tests for resolvePerson — held-out phrasings from
 * cursor_improve_from_testing_v3.md §4.
 */
import { describe, expect, it } from "vitest";
import { generateSeed } from "../../seed/generate.ts";
import type { AssistantContext } from "../assistantTypes.ts";
import { DEMO_PEOPLE } from "../demoPeople.ts";
import { resolveComposeRecipient } from "../composeEmail.ts";
import {
  resolvePerson,
  resolvePersonBest,
  stripPossessive,
} from "./resolvePerson.ts";

const ANCHOR = new Date("2026-12-07T06:45:00.000Z");

function seedCtx(): AssistantContext {
  const seed = generateSeed({ anchor: ANCHOR, fresh: true });
  return {
    messages: [...seed.googleMessages, ...seed.microsoftMessages],
    bodies: seed.bodies,
    events: [...seed.googleEvents, ...seed.microsoftEvents],
    conflicts: [],
    people: DEMO_PEOPLE,
    now: ANCHOR,
    timeZone: "Europe/Berlin",
  };
}

describe("stripPossessive", () => {
  it("strips EN/DE possessives", () => {
    expect(stripPossessive("Pia's")).toBe("Pia");
    expect(stripPossessive("Pias")).toBe("Pia");
    expect(stripPossessive("Markus")).toBe("Markus");
  });
});

describe("resolvePerson", () => {
  it("matches Tom / Tom Berger / T. Berger → ApexWear contact", () => {
    const ctx = seedCtx();
    for (const q of ["Tom", "Tom Berger", "T. Berger"]) {
      const r = resolvePerson(q, ctx);
      expect(r, q).not.toBeNull();
      expect(r && !("candidates" in r) ? r.email : null, q).toMatch(/berger@apexwear/i);
    }
  });

  it("matches Anna / Markus from DEMO_PEOPLE", () => {
    const ctx = seedCtx();
    const anna = resolvePerson("Anna", ctx);
    expect(anna && !("candidates" in anna) ? anna.email : null).toMatch(/anna@clinic/i);

    const markus = resolvePerson("Markus", ctx);
    expect(markus && !("candidates" in markus) ? markus.email : null).toBeTruthy();
  });

  it("matches J. Seidel from mail senders", () => {
    const ctx = seedCtx();
    const r = resolvePerson("J. Seidel", ctx);
    expect(r && !("candidates" in r) ? r.email : null).toMatch(/j\.seidel@/i);

    const best = resolvePersonBest("Seidel", ctx);
    expect(best?.email).toMatch(/seidel@/i);
  });

  it("matches Pia from event attendees / mail", () => {
    const ctx = seedCtx();
    const r = resolvePerson("Pia", ctx);
    expect(r && !("candidates" in r) ? r.email : null).toMatch(/pia/i);

    const poss = resolvePerson("Pia's", ctx);
    expect(poss && !("candidates" in poss) ? poss.email : null).toMatch(/pia/i);
  });

  it("compose recipient resolution uses shared resolver", () => {
    const ctx = seedCtx();
    expect(resolveComposeRecipient("Tom Berger", ctx)?.email).toMatch(/berger@apexwear/i);
    expect(resolveComposeRecipient("T. Berger", ctx)?.email).toMatch(/berger@apexwear/i);
    expect(resolveComposeRecipient("Tom", ctx)?.email).toMatch(/berger@apexwear/i);
  });

  it("returns null for unknown names", () => {
    expect(resolvePerson("Zzxxyy Nobody", seedCtx())).toBeNull();
  });
});
