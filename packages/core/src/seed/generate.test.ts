import { describe, expect, it } from "vitest";
import { parseNormalizedEvent, parseNormalizedMessage } from "../validate.ts";
import { generateSeed } from "./generate.ts";

describe("generateSeed", () => {
  const seed = generateSeed({ anchor: new Date("2026-12-02T12:00:00.000Z"), fresh: true });

  it("hits volume targets", () => {
    expect(seed.googleMessages.length).toBeGreaterThanOrEqual(60);
    expect(seed.googleMessages.length).toBeLessThanOrEqual(100);
    expect(seed.microsoftMessages.length).toBeGreaterThanOrEqual(30);
    expect(seed.microsoftMessages.length).toBeLessThanOrEqual(50);
    expect(seed.googleEvents.length).toBeGreaterThanOrEqual(40);
    expect(seed.microsoftEvents.length).toBeGreaterThanOrEqual(40);
  });

  it("validates every normalized message/event", () => {
    for (const m of [...seed.googleMessages, ...seed.microsoftMessages]) {
      expect(() => parseNormalizedMessage(m)).not.toThrow();
    }
    for (const e of [...seed.googleEvents, ...seed.microsoftEvents]) {
      expect(() => parseNormalizedEvent(e)).not.toThrow();
    }
  });

  it("includes jury edge-case tags", () => {
    const flat = Object.values(seed.tagsByMessageId).flat();
    const eventTags = Object.values(seed.tagsByEventId).flat();
    for (const tag of [
      "deadline-hidden",
      "no-action-polite",
      "spam-lookalike",
      "followup-thread",
      "dedupe-manual-copy",
      "reschedule",
      "cancel",
      "conflict",
    ]) {
      expect(flat.includes(tag) || eventTags.includes(tag)).toBe(true);
    }
  });

  it("shares iCalUID for manual Google copy + MS camp (dedupe)", () => {
    const g = seed.googleEvents.find((e) => e.sourceEventId === "g_evt_manual_camp");
    const m = seed.microsoftEvents.find((e) => e.sourceEventId === "ms_evt_camp");
    expect(g?.iCalUID).toBe(m?.iCalUID);
    expect(g?.iCalUID).toBeTruthy();
  });

  it("emits .ics for microsoft events", () => {
    expect(seed.icsByEventId["ms_evt_camp"]).toContain("BEGIN:VEVENT");
    expect(seed.icsByEventId["ms_evt_ado"]).toContain("METHOD:CANCEL");
  });

  it("anchors dates relative to today with --fresh semantics", () => {
    const a = generateSeed({ anchor: new Date("2026-01-01T12:00:00.000Z") });
    const b = generateSeed({ anchor: new Date("2026-06-01T12:00:00.000Z") });
    expect(a.googleMessages[0].receivedAt).not.toBe(b.googleMessages[0].receivedAt);
  });
});
