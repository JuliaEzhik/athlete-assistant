import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateSeed } from "../seed/generate.ts";
import { detectConflicts } from "../calendarSync.ts";
import { runAssistantTurn, nextConversationState } from "./index.ts";
import { DEMO_PEOPLE } from "./demoPeople.ts";
import type { IntentLlm } from "./tools/intentRouter.ts";

const NOW = new Date("2026-12-07T10:00:00.000Z");

function ctx() {
  const seed = generateSeed({ anchor: NOW, fresh: true });
  const events = [...seed.googleEvents, ...seed.microsoftEvents];
  return {
    messages: [...seed.googleMessages, ...seed.microsoftMessages],
    bodies: seed.bodies,
    events,
    conflicts: detectConflicts(events),
    inbox: [],
    now: NOW,
    timeZone: "Europe/Berlin" as const,
    people: DEMO_PEOPLE,
  };
}

const unclearLlm: IntentLlm = {
  route: async () => ({
    kind: "tool_calls",
    calls: [{ name: "ask_clarification", args: { question: "What did you mean?" } }],
  }),
};

async function chat(script: string[], llm?: IntentLlm) {
  let focus: ReturnType<typeof nextConversationState> | undefined;
  let out: Awaited<ReturnType<typeof runAssistantTurn>> | undefined;
  for (const t of script) {
    out = await runAssistantTurn(t, ctx(), { intentLlm: llm, focus, people: DEMO_PEOPLE });
    focus = nextConversationState(focus, out);
  }
  return { out: out!, draft: focus?.meetingDraft };
}

const TO_SUMMARY = ["Set a meeting", "Friday", "11:15", "call with Sibell", "partner training"];

describe.each(["0", "1"])("meeting plan edits before confirming (understand_v2=%s)", (flag) => {
  let prev: string | undefined;
  beforeEach(() => {
    prev = process.env.ISELLE_UNDERSTAND_V2;
    process.env.ISELLE_UNDERSTAND_V2 = flag;
  });
  afterEach(() => {
    process.env.ISELLE_UNDERSTAND_V2 = prev;
  });

  it("reaches the plan", async () => {
    const { out, draft } = await chat(TO_SUMMARY);
    expect(out.message.text).toMatch(/Here's the plan/);
    expect(draft).toMatchObject({ status: "summary", start: "11:15", durationMinutes: 30 });
  });

  for (const llm of [undefined, unclearLlm]) {
    const tag = llm ? "LLM unclear" : "offline";
    it.each([
      ["make a duration for 1 hour", { start: "11:15", durationMinutes: 60 }, /11:15–12:15/],
      ["make it 1 hour", { start: "11:15", durationMinutes: 60 }, /11:15–12:15/],
      ["can we make it 1 hour?", { start: "11:15", durationMinutes: 60 }, /11:15–12:15/],
      ["change the duration to 45 minutes", { durationMinutes: 45 }, /11:15–12:00/],
      ["move it to 11:00", { start: "11:00", durationMinutes: 30 }, /11:00–11:30/],
      ["change the title to partner training sync", { title: "partner training sync" }, /partner training sync/],
    ])(`%s (${tag})`, async (edit, want, text) => {
      const { out, draft } = await chat([...TO_SUMMARY, edit], llm);
      expect(draft).toMatchObject({ status: "summary", step: "summary", ...want });
      expect(out.message.text).toMatch(text);
      expect(out.message.text).not.toMatch(/What did you mean/);
      expect(out.actionCards).toHaveLength(0);
    });
  }

  it("an edit typed on the Change menu is applied", async () => {
    const { draft } = await chat([...TO_SUMMARY, "Change", "make a duration for 1 hour"]);
    expect(draft).toMatchObject({ step: "summary", start: "11:15", durationMinutes: 60 });
  });

  it("edit then confirm proposes the edited invite", async () => {
    const { out } = await chat([...TO_SUMMARY, "make a duration for 1 hour", "confirm"]);
    const card = out.actionCards.find((c) => c.type === "create_event");
    expect(card?.status).toBe("proposed");
    expect(card?.payload.durationMinutes).toBe(60);
  });

  it("a long title answer is kept as typed, and the agenda doesn't replace it", async () => {
    const { draft } = await chat([
      "Set a meeting",
      "Friday",
      "11:15",
      "call with Sibell and discuss goals for next season",
      "partner training and goals for the season",
    ]);
    expect(draft?.title).toBe("call with Sibell and discuss goals for next season");
    expect(draft?.agenda).toBe("partner training and goals for the season");
  });

  it("a clear new request still leaves the plan", async () => {
    const { out } = await chat([...TO_SUMMARY, "what's urgent today?"]);
    expect(out.toolUsed).toBe("daily_briefing");
  });
});
