import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { detectConflicts } from "../calendarSync.ts";
import { generateSeed } from "../seed/generate.ts";
import { runAssistantTurn, runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState } from "./conversationState.ts";
import { detectMultiDelegate } from "./orchestrator.ts";
import type { IntentLlm } from "./tools/intentRouter.ts";
import { regexRouteIntent } from "./tools/regexFallback.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const UI_ROOT = join(HERE, "../../../ui/src");
const NOW = new Date("2026-12-05T19:00:00.000Z");

describe("chip swap + conflicts (#compose / compact / local)", () => {
  it("Write an email chip; Slot+invite and What's on today gone from STARTERS", () => {
    const chatSrc = readFileSync(join(UI_ROOT, "components/AssistantChat.tsx"), "utf8");
    expect(chatSrc).not.toMatch(/Slot \+ invite/);
    expect(chatSrc).not.toMatch(/Find a free slot tomorrow afternoon and draft an invite/);
    expect(chatSrc).not.toMatch(/What's on today\?/);
    expect(chatSrc).not.toMatch(/What's on my calendar today\?/);
    expect(chatSrc).toMatch(/Write an email/);
    expect(chatSrc).toMatch(/Compose a new email/);

    expect(regexRouteIntent("Write an email").tool).toBe("compose_email");
    expect(regexRouteIntent("E-Mail schreiben").tool).toBe("compose_email");

    const multi = detectMultiDelegate(
      "Find a free slot tomorrow afternoon and draft an invite",
    );
    // Invite drafts stay on Scheduler (slots → create_event), not Mail draft_reply.
    expect(multi?.map((m) => m.tool)).toEqual(["find_free_slots"]);

    const meeting = regexRouteIntent("Set a meeting with my manager Tuesday afternoon");
    expect(["create_meeting", "find_free_slots", "ask_clarification"]).toContain(meeting.tool);

    expect(regexRouteIntent("Write a draft reply to this email").tool).toBe("draft_reply");
  });

  it("one-shot manager compose → Markus / Ava / send_email card; refine stays compose", () => {
    const ctx = {
      messages: [] as never[],
      events: [] as never[],
      conflicts: [] as never[],
      now: NOW,
      timeZone: "Europe/Berlin" as const,
    };
    const out = runAssistantTurnSync(
      "send email to my manager, ask if he arranged an appointment with the sponsor",
      ctx,
    );
    expect(out.toolUsed).toBe("compose_email");
    expect(out.actionCards.some((c) => c.type === "send_email")).toBe(true);
    const card = out.actionCards.find((c) => c.type === "send_email")!;
    expect(String(card.payload.to)).toMatch(/markus@weber-mgmt\.example/i);
    expect(String(card.payload.body)).toMatch(/Dear Markus/i);
    expect(String(card.payload.body)).toMatch(/Kind regards,\nAva/);
    expect(String(card.payload.body)).not.toMatch(/\bask if he arranged\b/i);
    expect(String(card.payload.subject).toLowerCase()).toMatch(/appointment|sponsor/);
    expect(String(card.payload.subject)).not.toBe("Appointment with the sponsor");

    const focus = nextConversationState(undefined, out);
    const refined = runAssistantTurnSync("make it shorter", ctx, { focus });
    expect(refined.toolUsed).toBe("compose_email");
    expect(refined.actionCards.some((c) => c.type === "send_email")).toBe(true);
    expect(refined.message.text).not.toMatch(/Which email do you mean/i);
  });

  it("bare Write an email asks who + what; DE equivalent", () => {
    const ask = runAssistantTurnSync("Write an email", {
      messages: [],
      events: [],
      conflicts: [],
      now: NOW,
      timeZone: "Europe/Berlin",
    });
    expect(ask.toolUsed).toBe("compose_email");
    expect(ask.actionCards.length).toBe(0);
    expect(ask.message.text).toMatch(/Who should it go to|what should it say/i);

    const de = runAssistantTurnSync("E-Mail schreiben", {
      messages: [],
      events: [],
      conflicts: [],
      now: NOW,
      timeZone: "Europe/Berlin",
    });
    expect(de.toolUsed).toBe("compose_email");
    expect(de.message.text).toMatch(/An wen|drinstehen/i);
  });

  it("after a sent composeDraft, bare Write an email starts fresh", () => {
    const ctx = {
      messages: [] as never[],
      events: [] as never[],
      conflicts: [] as never[],
      now: NOW,
      timeZone: "Europe/Berlin" as const,
    };
    const first = runAssistantTurnSync(
      "send email to my manager, ask if he arranged an appointment with the sponsor",
      ctx,
    );
    expect(first.actionCards.some((c) => c.type === "send_email")).toBe(true);
    // Simulate Approve/Send leaving the finished draft on focus (pre-fix bug).
    const afterSend = nextConversationState(undefined, first);
    expect(afterSend.composeDraft?.body).toBeTruthy();
    // UI clears on approve; also cover stale leftover draft still on focus.
    const staleFocus = {
      ...afterSend,
      composeDraft: {
        ...afterSend.composeDraft!,
        body: String(first.actionCards[0]?.payload.body ?? afterSend.composeDraft?.body),
      },
    };

    for (const prompt of ["Write an email", "send an email", "E-Mail schreiben"]) {
      const again = runAssistantTurnSync(prompt, ctx, { focus: staleFocus });
      expect(again.toolUsed, prompt).toBe("compose_email");
      expect(again.actionCards.length, prompt).toBe(0);
      expect(again.message.text, prompt).toMatch(
        /Who should it go to|what should it say|An wen|drinstehen/i,
      );
      expect(again.message.text, prompt).not.toMatch(/Dear Markus|Kind regards|Updated/i);
      expect(String(again.composeDraft?.body ?? ""), prompt).toBe("");
      expect(again.composeDraft?.to, prompt).toBeUndefined();
    }

    // One-shot still works after a previous send.
    const againShot = runAssistantTurnSync(
      "send email to my manager, ask if he arranged an appointment with the sponsor",
      ctx,
      { focus: { composeDraft: undefined } },
    );
    expect(againShot.actionCards.some((c) => c.type === "send_email")).toBe(true);
    expect(String(againShot.actionCards[0]?.payload.body)).toMatch(/Dear Markus/);

    // Unsent draft still refines; after clear, bare ask does not refine.
    const open = nextConversationState(undefined, againShot);
    const refined = runAssistantTurnSync("make it shorter", ctx, { focus: open });
    expect(refined.toolUsed).toBe("compose_email");
    expect(refined.actionCards.some((c) => c.type === "send_email")).toBe(true);

    const afterReject = { ...nextConversationState(open, refined), composeDraft: undefined };
    const fresh = runAssistantTurnSync("Write an email", ctx, { focus: afterReject });
    expect(fresh.actionCards.length).toBe(0);
    expect(fresh.message.text).toMatch(/Who should it go to/i);
  });

  it("compact one-line conflicts; balanced bold; no newline inside an item", () => {
    const seed = generateSeed({ anchor: NOW });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const conflicts = detectConflicts(events);
    expect(conflicts.length).toBeGreaterThan(0);

    const out = runAssistantTurnSync("What calendar conflicts do I have?", {
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      events,
      conflicts,
      now: NOW,
      timeZone: "Europe/Berlin",
    });
    expect(out.toolUsed).toBe("list_conflicts");
    expect(out.viaAgent).toBe("scheduler");
    const itemLines = out.message.text
      .split("\n")
      .filter((l) => /^\d+\.\s/.test(l));
    expect(itemLines.length).toBeGreaterThan(0);
    for (const line of itemLines) {
      expect(line).toMatch(/^\d+\. \*\*[^*]+\*\* — .+ ↔ .+$/);
      expect(line).not.toContain("\n");
    }
    expect((out.message.text.match(/\*\*/g)?.length ?? 0) % 2).toBe(0);

    const de = runAssistantTurnSync("Gibt es Konflikte?", {
      messages: seed.googleMessages,
      events: seed.googleEvents,
      conflicts: detectConflicts(seed.googleEvents),
      now: NOW,
      timeZone: "Europe/Berlin",
    });
    expect(de.toolUsed).toBe("list_conflicts");
    for (const line of de.message.text.split("\n").filter((l) => /^\d+\.\s/.test(l))) {
      expect(line).toMatch(/^\d+\. \*\*[^*]+\*\* — .+ ↔ .+$/);
    }

    const today = regexRouteIntent("conflicts today");
    expect(today.tool).toBe("list_conflicts");
    expect(today.args).toMatchObject({ range: "today" });
    const week = regexRouteIntent("Konflikte diese Woche");
    expect(week.tool).toBe("list_conflicts");
    expect(week.args).toMatchObject({ range: "week" });
  });

  it("conflict questions never call intentLlm.route or writeReply", async () => {
    const seed = generateSeed({ anchor: NOW });
    const route = vi.fn(async () => {
      throw new Error("intentLlm.route must not be called for conflicts");
    });
    const writeReply = vi.fn(async () => {
      throw new Error("writeReply must not be called for conflicts");
    });
    const llm: IntentLlm = { route, writeReply };

    for (const text of [
      "What calendar conflicts do I have?",
      "Gibt es Konflikte?",
      "Gibt es Überschneidungen?",
      "Bin ich doppelt gebucht?",
    ]) {
      const out = await runAssistantTurn(text, {
        messages: seed.googleMessages,
        events: [...seed.googleEvents, ...seed.microsoftEvents],
        conflicts: detectConflicts([...seed.googleEvents, ...seed.microsoftEvents]),
        now: NOW,
        timeZone: "Europe/Berlin",
      }, { intentLlm: llm });
      expect(out.toolUsed, text).toBe("list_conflicts");
      expect(out.viaAgent, text).toBe("scheduler");
      expect(out.message.text, text).toMatch(/conflict|Konflikt|No calendar|Keine Kalender/i);
    }
    expect(route).not.toHaveBeenCalled();
    expect(writeReply).not.toHaveBeenCalled();
  });

  it("AssistantChat has no hard-coded LOCAL / model-badge under bubbles", () => {
    const chatSrc = readFileSync(join(UI_ROOT, "components/AssistantChat.tsx"), "utf8");
    expect(chatSrc).not.toMatch(/data-model="local">\s*LOCAL/);
    expect(chatSrc).not.toMatch(/className="model-badge"/);
    expect(chatSrc).toMatch(/showRoutingTrace/);
  });
});
