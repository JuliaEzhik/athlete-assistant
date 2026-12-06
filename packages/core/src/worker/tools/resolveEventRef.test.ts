/**
 * Unit tests for resolveEventRef — v4 §1.2.
 */
import { describe, expect, it } from "vitest";
import { generateSeed } from "../../seed/generate.ts";
import type { AssistantContext } from "../assistantTypes.ts";
import { DEMO_PEOPLE } from "../demoPeople.ts";
import {
  resolveEventRef,
  sourceDayIsoFromText,
} from "./resolveEventRef.ts";

const ANCHOR = new Date("2026-12-07T06:45:00.000Z"); // Mon 7 Dec 2026 Berlin morning
const TZ = "Europe/Berlin";

function seedCtx(focus?: AssistantContext["focus"]): AssistantContext {
  const seed = generateSeed({ anchor: ANCHOR, fresh: true });
  return {
    messages: [...seed.googleMessages, ...seed.microsoftMessages],
    bodies: seed.bodies,
    events: [...seed.googleEvents, ...seed.microsoftEvents],
    conflicts: [],
    people: DEMO_PEOPLE,
    now: ANCHOR,
    timeZone: TZ,
    focus,
  };
}

describe("resolveEventRef", () => {
  it("future-only by default — past training does not win over upcoming", () => {
    const ctx = seedCtx();
    const pastTrain = ctx.events.find(
      (e) =>
        /training/i.test(e.title) &&
        new Date(e.end).getTime() < ANCHOR.getTime() - 15 * 60_000,
    );
    expect(pastTrain).toBeTruthy();

    const r = resolveEventRef({ text: "cancel the training", titleHint: "training", ctx });
    expect(r.kind).toBe("exact");
    if (r.kind === "exact") {
      // Soft past penalty → nearest upcoming / in-progress wins
      expect(new Date(r.event.end).getTime()).toBeGreaterThanOrEqual(
        ANCHOR.getTime() - 15 * 60_000,
      );
      expect(r.event.sourceEventId).not.toBe(pastTrain!.sourceEventId);
    }
  });

  it("Fri Training ≠ Wed — weekday hard filter", () => {
    const ctx = seedCtx();
    // Fri 11 Dec = dayOffset 4 from Mon 7; train i with -30+i*2=4 → i=17
    const fri = ctx.events.find((e) => e.sourceEventId === "g_evt_train_17");
    const wed = ctx.events.find((e) => e.sourceEventId === "g_evt_train_16");
    expect(fri?.title).toMatch(/Training/i);
    expect(wed?.title).toMatch(/Training/i);

    const dayIso = sourceDayIsoFromText("sag das Training am Freitag ab", ANCHOR, TZ);
    expect(dayIso).toBe("2026-12-11");

    const r = resolveEventRef({
      text: "sag das Training am Freitag ab",
      titleHint: "Training",
      ctx,
    });
    expect(r.kind).toBe("exact");
    if (r.kind === "exact") {
      expect(r.event.sourceEventId).toBe("g_evt_train_17");
      expect(r.event.sourceEventId).not.toBe("g_evt_train_16");
    }
  });

  it("pronoun after focusedEventId resolves that event", () => {
    const ctx = seedCtx({ focusedEventId: "ms_evt_medical" });
    const r = resolveEventRef({ text: "move it to 16:30", ctx });
    expect(r.kind).toBe("exact");
    if (r.kind === "exact") {
      expect(r.event.sourceEventId).toBe("ms_evt_medical");
    }
  });

  it("DE↔EN aliases: Medizincheck ↔ medical check", () => {
    const ctx = seedCtx();
    const medical = ctx.events.find((e) => e.sourceEventId === "ms_evt_medical");
    expect(medical?.title).toMatch(/medical check/i);

    const de = resolveEventRef({
      text: "Leg den Medizincheck auf Freitag 14 Uhr",
      titleHint: "Medizincheck",
      ctx,
    });
    expect(de.kind).toBe("exact");
    if (de.kind === "exact") {
      expect(de.event.sourceEventId).toBe("ms_evt_medical");
    }

    const en = resolveEventRef({
      text: "cancel the medical check",
      titleHint: "medical check",
      ctx,
    });
    expect(en.kind).toBe("exact");
    if (en.kind === "exact") {
      expect(en.event.sourceEventId).toBe("ms_evt_medical");
    }
  });
});
