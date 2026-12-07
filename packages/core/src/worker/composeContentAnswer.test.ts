import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateSeed } from "../seed/generate.ts";
import { detectConflicts } from "../calendarSync.ts";
import { runAssistantTurn, nextConversationState } from "./index.ts";
import { DEMO_PEOPLE } from "./demoPeople.ts";
import type { IntentLlm } from "./tools/intentRouter.ts";

const NOW = new Date("2026-12-07T09:30:00.000Z");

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

const llms: Record<string, IntentLlm | undefined> = {
  offline: undefined,
  recap: {
    route: async () => ({ kind: "tool_calls", calls: [{ name: "recap", args: { from: "yesterday" } }] }),
  },
  chat: {
    route: async () => ({ kind: "tool_calls", calls: [{ name: "general_chat", args: {} }] }),
  },
};

async function chat(script: string[], llm?: IntentLlm) {
  let focus: ReturnType<typeof nextConversationState> | undefined;
  let out: Awaited<ReturnType<typeof runAssistantTurn>> | undefined;
  for (const t of script) {
    out = await runAssistantTurn(t, ctx(), { intentLlm: llm, focus, people: DEMO_PEOPLE });
    focus = nextConversationState(focus, out);
  }
  return out!;
}

const ASK = ["Write an email", "to my manager"];

describe.each(["0", "1"])("compose: answer to “What should the email to X say?” (understand_v2=%s)", (flag) => {
  let prevFlag: string | undefined;
  beforeEach(() => {
    prevFlag = process.env.ISELLE_UNDERSTAND_V2;
    process.env.ISELLE_UNDERSTAND_V2 = flag;
  });
  afterEach(() => {
    process.env.ISELLE_UNDERSTAND_V2 = prevFlag;
  });

  it.each([
    ["my manager, ask about Christmas organisation", /Christmas organisation/],
    ["to my manager, ask him about the Christmas party", /Christmas party/],
    ["Markus — are we still on for Friday?", /Quick question: are we still on for Friday\?/],
  ])("who + what in one reply to “Who should it go to…?”: %s", async (reply, body) => {
    const out = await chat(["Write an email", reply], llms.recap);
    expect(out.toolUsed).toBe("compose_email");
    const p = out.actionCards[0]?.payload as { to: string; body: string };
    expect(p.to).toBe("markus@weber-mgmt.example");
    expect(p.body).toMatch(body);
  });

  for (const [name, llm] of Object.entries(llms)) {
    it(`a question reply becomes the email content (${name})`, async () => {
      const out = await chat(
        [...ASK, "does there any open topics for Christmas organisation?"],
        llm,
      );
      expect(out.toolUsed).toBe("compose_email");
      const p = out.actionCards[0]?.payload as { to: string; subject: string; body: string };
      expect(p.to).toBe("markus@weber-mgmt.example");
      expect(p.subject).toBe("Open topics for Christmas organisation");
      expect(p.body).toMatch(/Quick question: are there any open topics for Christmas organisation\?/);
      expect(p.body).not.toMatch(/check in about does/);
    });
  }

  it.each([
    ["are we still on for Friday?", /Quick question: are we still on for Friday\?/],
    ["has he booked the sponsor slot?", /have you booked the sponsor slot\?/],
    ["can you send me the updated contract?", /Could you please send me the updated contract\?/],
    ["Christmas organisation open topics", /check in about Christmas organisation open topics/],
    ["I'll be 10 minutes late tomorrow", /let you know that I'll be 10 minutes late tomorrow/],
  ])("%s → draft", async (reply, body) => {
    const out = await chat([...ASK, reply]);
    expect(out.toolUsed).toBe("compose_email");
    expect(String(out.actionCards[0]?.payload?.body)).toMatch(body);
  });

  it("German question reply keeps Sie and the question", async () => {
    const out = await chat([
      "E-Mail schreiben",
      "an meinen Manager",
      "gibt es noch offene Punkte für die Weihnachtsorganisation?",
    ]);
    const body = String(out.actionCards[0]?.payload?.body);
    expect(body).toMatch(/Kurze Frage: Gibt es noch offene Punkte für die Weihnachtsorganisation\?/);
  });

  it("clear commands still switch topic", async () => {
    expect((await chat([...ASK, "what's urgent today?"])).toolUsed).toBe("daily_briefing");
    expect((await chat([...ASK, "What calendar conflicts do I have?"])).toolUsed).toBe(
      "list_conflicts",
    );
    const rem = await chat([...ASK, "remind me tomorrow at 9 to call him"]);
    expect(rem.actionCards[0]?.payload).toMatchObject({ when: "2026-12-08T09:00", text: "Call him" });
    expect((await chat([...ASK, "cancel"])).message.text).toMatch(/cancelled/i);
  });

  it("“ask about” after the recipient is not repeated in the body", async () => {
    const out = await chat(["Write an email", "my manager, ask about Christmas organisation"]);
    expect(String(out.actionCards[0]?.payload?.body)).toMatch(
      /check in about Christmas organisation\./,
    );
  });

  it("refining keeps the subject", async () => {
    const out = await chat([
      ...ASK,
      "does there any open topics for Christmas organisation?",
      "make it friendlier",
    ]);
    expect(out.actionCards[0]?.payload?.subject).toBe("Open topics for Christmas organisation");
  });
});
