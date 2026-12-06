/**
 * Unit tests for resolveEmailRef — v4 §1.2.
 */
import { describe, expect, it } from "vitest";
import { generateSeed } from "../../seed/generate.ts";
import type { AssistantContext } from "../assistantTypes.ts";
import { DEMO_PEOPLE } from "../demoPeople.ts";
import { resolveEmailRef, searchEmails } from "./resolveEmailRef.ts";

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

describe("resolveEmailRef", () => {
  it("Nominierung ↔ selection synonym finds selection mail", () => {
    const ctx = seedCtx();
    const r = resolveEmailRef({
      text: "Antworte auf die Nominierungs-Mail",
      topicHint: "Nominierung",
      ctx,
    });
    expect(r.kind).toBe("exact");
    if (r.kind === "exact") {
      expect(r.item.subject).toMatch(/Nominier|selection/i);
      expect(r.item.messageId).toMatch(/selection/i);
    }
  });

  it("searchEmails prefers needs_you for selection topic", () => {
    const ctx = seedCtx();
    const hits = searchEmails(ctx, "Nominierung", 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]!.subject).toMatch(/Nominier/i);
  });
});
