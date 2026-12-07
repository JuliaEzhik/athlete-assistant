import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateSeed } from "../seed/generate.ts";
import { detectConflicts } from "../calendarSync.ts";
import { runAssistantTurn, nextConversationState } from "./index.ts";
import { DEMO_PEOPLE } from "./demoPeople.ts";
import { EMAIL_STARTER_PROMPTS, STARTER_PROMPTS, matchStarterPrompt } from "./starterPrompts.ts";
import type { IntentLlm } from "./tools/intentRouter.ts";

const NOW = new Date("2026-12-07T09:10:00.000Z");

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
  failing: { route: async () => ({ kind: "failed", error: "boom" }) },
  clarify: {
    route: async () => ({
      kind: "tool_calls",
      calls: [{ name: "ask_clarification", args: { question: "Which?" } }],
    }),
  },
  chat: {
    route: async () => ({ kind: "tool_calls", calls: [{ name: "general_chat", args: {} }] }),
  },
};

const MAIN_EXPECTED: Record<string, RegExp> = {
  "What's urgent today?": /daily_briefing/,
  "What calendar conflicts do I have?": /list_conflicts/,
  "Write an email": /compose_email/,
  "Set a meeting": /create_meeting|ask_clarification/,
  "Track reply on the sponsor email": /track_reply/,
  "Brief me for my next meeting": /prep_next_meeting/,
};

const CONFUSED = /didn't catch|What did you mean|assumed you meant/i;

describe.each(["0", "1"])("starter prompts (understand_v2=%s)", (flag) => {
  let prevFlag: string | undefined;
  beforeEach(() => {
    prevFlag = process.env.ISELLE_UNDERSTAND_V2;
    process.env.ISELLE_UNDERSTAND_V2 = flag;
  });
  afterEach(() => {
    process.env.ISELLE_UNDERSTAND_V2 = prevFlag;
  });

  it("matches chip text loosely", () => {
    expect(matchStarterPrompt("write an email.")).toBe("main");
    expect(matchStarterPrompt("What’s urgent today")).toBe("main");
    expect(matchStarterPrompt("Track reply on this email thread")).toBe("email");
    expect(matchStarterPrompt("write an email to Tom about Friday")).toBeNull();
  });

  for (const [llmName, llm] of Object.entries(llms)) {
    it(`routes every main chip (${llmName}, fresh and after another chip)`, async () => {
      for (const prefix of [null, ...STARTER_PROMPTS.map((s) => s.prompt), "asdf qwer"]) {
        const focus = prefix
          ? nextConversationState(
              undefined,
              await runAssistantTurn(prefix, ctx(), { intentLlm: llm, people: DEMO_PEOPLE }),
            )
          : undefined;
        for (const { prompt } of STARTER_PROMPTS) {
          const out = await runAssistantTurn(prompt, ctx(), {
            intentLlm: llm,
            focus,
            people: DEMO_PEOPLE,
          });
          const tag = `${prompt} after ${prefix ?? "-"}`;
          expect(String(out.toolUsed), tag).toMatch(MAIN_EXPECTED[prompt]!);
          expect(out.message.text, tag).not.toMatch(CONFUSED);
        }
      }
    });
  }

  describe("email chips", () => {
    const c0 = ctx();
    const msg = c0.messages.find((m) => /apexwear/i.test(m.from))!;
    const emailCtx = () => ({
      ...ctx(),
      contextRef: msg.sourceMessageId,
      activeEmail: {
        messageId: msg.sourceMessageId,
        subject: msg.subject,
        from: msg.from,
        summary: msg.snippet,
      },
    });
    const staleFocus = {
      focusedMessageId: msg.sourceMessageId,
      meetingDraft: { status: "collecting", step: "date", attendees: [], askedSteps: [] } as never,
    };
    const run = (prompt: string, llm?: IntentLlm) =>
      runAssistantTurn(prompt, emailCtx(), {
        intentLlm: llm,
        people: DEMO_PEOPLE,
        focus: staleFocus,
      });
    const [draftP, laterP, customP, originalP, managerP, trackP] = EMAIL_STARTER_PROMPTS.map(
      (s) => s.prompt,
    );
    const ids: Record<string, string> = {
      draft: draftP!,
      "remind-later": laterP!,
      "remind-custom": customP!,
      original: originalP!,
      manager: managerP!,
      track: trackP!,
    };
    const prompt = (id: string) => ids[id]!;

    for (const [llmName, llm] of Object.entries(llms)) {
      it(`routes each email chip to its tool (${llmName})`, async () => {
        const draft = await run(prompt("draft"), llm);
        expect(draft.toolUsed).toBe("draft_reply");
        expect(draft.actionCards[0]?.type).toBe("send_email");

        const later = await run(prompt("remind-later"), llm);
        expect(later.actionCards[0]?.payload).toMatchObject({
          when: "2026-12-08T15:00",
          text: `Answer “${msg.subject}”`,
        });

        const custom = await run(prompt("remind-custom"), llm);
        expect(custom.actionCards).toHaveLength(0);
        expect(custom.message.text).toMatch(/When should I remind you/);
        expect(custom.message.clarifyOptions?.length).toBe(3);

        const original = await run(prompt("original"), llm);
        expect(original.toolUsed).toBe("read_email");
        expect(original.message.text).toContain(msg.subject);

        const manager = await run(prompt("manager"), llm);
        expect(manager.message.text).toMatch(/For your manager/);
        expect(manager.message.text).toMatch(/^- /m);
        expect(manager.message.text).not.toMatch(/^- (Best|Thanks|Cheers)\b/m);

        const track = await run(prompt("track"), llm);
        expect(track.toolUsed).toBe("track_reply");
      });
    }

    it("custom reminder time chips create the reminder", async () => {
      const ask = await run(prompt("remind-custom"));
      const focus = nextConversationState({ focusedMessageId: msg.sourceMessageId }, ask);
      for (const opt of ask.message.clarifyOptions ?? []) {
        const out = await runAssistantTurn(opt.value, emailCtx(), {
          intentLlm: llms.chat,
          people: DEMO_PEOPLE,
          focus,
        });
        expect(out.toolUsed, opt.label).toBe("set_reminder");
        expect(out.actionCards[0]?.type).toBe("create_reminder");
        expect(String(out.actionCards[0]?.payload?.text)).toContain(msg.subject);
      }
    });
  });
});
