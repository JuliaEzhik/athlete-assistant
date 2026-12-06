import { describe, expect, it } from "vitest";
import type { IntentLlm } from "./tools/intentRouter.ts";
import { runAssistantTurn, runAssistantTurnSync } from "./assistant.ts";
import { nextConversationState } from "./conversationState.ts";
import { generateSeed } from "../seed/generate.ts";
import { draftReply } from "./draftReply.ts";
import { wantsTrackReply } from "./trackReply.ts";

const NOW = new Date("2026-12-05T19:00:00.000Z");

function seedCtx(extra?: { contextRef?: string }) {
  const seed = generateSeed({ anchor: NOW });
  const messages = [...seed.googleMessages, ...seed.microsoftMessages];
  const bodies = seed.bodies;
  const inbox = messages
    .filter((m) => !m.labels.includes("SENT"))
    .map((m) => {
      // Approximate triage buckets from seed tags / expectedBucket if present
      const isSpam = m.sourceMessageId === "g_msg_spam_lookalike";
      const isHidden = m.sourceMessageId === "g_msg_deadline_hidden";
      return {
        messageId: m.sourceMessageId,
        bucket: (isHidden ? "needs_you" : isSpam ? "no_action" : "no_action") as
          | "needs_you"
          | "no_action"
          | "needs_manager"
          | "quick_reply",
        summary: m.snippet,
        deadlines: isHidden ? ["Friday 17:00 CET"] : ([] as string[]),
        subject: m.subject,
        from: m.from,
        receivedAt: m.receivedAt,
      };
    });
  return {
    messages,
    bodies,
    events: [...seed.googleEvents, ...seed.microsoftEvents],
    conflicts: [],
    inbox,
    now: NOW,
    timeZone: "Europe/Berlin" as const,
    contextRef: extra?.contextRef,
  };
}

describe("track reply (#43–50)", () => {
  it("#43 Track reply on the sponsor email → confirm, not draft", async () => {
    expect(wantsTrackReply("Track reply on the sponsor email")).toBe(true);
    const llm: IntentLlm = {
      async route() {
        return {
          kind: "tools",
          calls: [{ name: "draft_reply", args: { query: "sponsor" } }],
        };
      },
    };
    for (const contextRef of [undefined, "g_msg_spam_lookalike"]) {
      const out = await runAssistantTurn("Track reply on the sponsor email", seedCtx({ contextRef }), {
        intentLlm: llm,
      });
      expect(out.toolUsed, String(contextRef)).toBe("track_reply");
      expect(out.actionCards.some((c) => c.type === "send_email")).toBe(false);
      expect(out.actionCards.some((c) => c.type === "track_reply")).toBe(false);
      expect(out.message.text).toMatch(/I found one|Track this one/i);
      expect(out.message.text).toMatch(/spring campaign/i);
      expect(out.message.text).not.toMatch(/Draft ready|Approve to send|wire details/i);
      expect(out.message.clarifyOptions?.map((o) => o.value)).toEqual(
        expect.arrayContaining(["Yes", "Other subject…"]),
      );
      expect(out.lastResult?.emails[0]?.id).toBe("g_msg_deadline_hidden");
      expect(out.replyWatches?.length ?? 0).toBe(0);
      expect(out.pendingTrackReply?.step).toBe("confirm");
    }
  });

  it("#44 Yes → briefing + watch, no approve", () => {
    const ctx = seedCtx();
    const first = runAssistantTurnSync("Track reply on the sponsor email", ctx);
    const focus = nextConversationState(undefined, first);
    const out = runAssistantTurnSync("Yes", ctx, { focus });
    expect(out.toolUsed).toBe("track_reply");
    expect(out.message.text).toMatch(/T Berger|From/i);
    expect(out.message.text).toMatch(/Friday 17:00 CET|Deadline/i);
    expect(out.message.text).toMatch(/I'll tell you when|suggest a follow-up/i);
    expect(out.actionCards.length).toBe(0);
    expect(out.replyWatches?.some((w) => w.messageId === "g_msg_deadline_hidden")).toBe(true);
    expect(out.message.text).not.toMatch(/http:\/\/apexwear|IBAN|wire details/i);
  });

  it("#45 two clean + wire omitted; second one arms shoot", () => {
    const ctx = seedCtx();
    // Inject a second clean ApexWear thread
    ctx.messages.push({
      source: "google",
      accountId: "g",
      sourceMessageId: "g_msg_shoot",
      threadId: "g_thr_shoot",
      from: "lina@apexwear.example",
      to: ["ava@example.com"],
      cc: [],
      subject: "ApexWear shoot dates",
      snippet: "Can we lock Tue/Wed for the shoot?",
      receivedAt: NOW.toISOString(),
      labels: ["INBOX"],
      hasAttachments: false,
      isDeletedAtSource: false,
    });
    ctx.inbox!.push({
      messageId: "g_msg_shoot",
      bucket: "needs_you",
      summary: "Can we lock Tue/Wed for the shoot?",
      deadlines: [],
      subject: "ApexWear shoot dates",
      from: "lina@apexwear.example",
      receivedAt: NOW.toISOString(),
    });
    const first = runAssistantTurnSync("Track reply on the sponsor email", ctx);
    expect(first.message.text).toMatch(/Which email should I track/i);
    expect(first.message.clarifyOptions?.some((o) => /spring campaign/i.test(o.label))).toBe(true);
    expect(first.message.clarifyOptions?.some((o) => /shoot dates/i.test(o.label))).toBe(true);
    expect(first.message.clarifyOptions?.some((o) => /wire details/i.test(o.label))).toBe(false);
    expect(first.replyWatches?.length ?? 0).toBe(0);
    const focus = nextConversationState(undefined, first);
    const second = runAssistantTurnSync("the second one", ctx, { focus });
    expect(second.replyWatches?.some((w) => w.messageId === "g_msg_shoot")).toBe(true);
    expect(second.message.text).toMatch(/shoot|Lina/i);
  });

  it("#46 Other subject… then typed shoot dates", () => {
    const ctx = seedCtx();
    ctx.messages.push({
      source: "google",
      accountId: "g",
      sourceMessageId: "g_msg_shoot",
      threadId: "g_thr_shoot",
      from: "lina@apexwear.example",
      to: ["ava@example.com"],
      cc: [],
      subject: "ApexWear shoot dates",
      snippet: "Can we lock Tue/Wed for the shoot?",
      receivedAt: NOW.toISOString(),
      labels: ["INBOX"],
      hasAttachments: false,
      isDeletedAtSource: false,
    });
    ctx.inbox!.push({
      messageId: "g_msg_shoot",
      bucket: "needs_you",
      summary: "Can we lock Tue/Wed for the shoot?",
      deadlines: [],
      subject: "ApexWear shoot dates",
      from: "lina@apexwear.example",
      receivedAt: NOW.toISOString(),
    });
    let focus = nextConversationState(
      undefined,
      runAssistantTurnSync("Track reply on the sponsor email", ctx),
    );
    const ask = runAssistantTurnSync("Other subject…", ctx, { focus });
    expect(ask.message.text).toMatch(/Which subject or sender/i);
    focus = nextConversationState(focus, ask);
    const out = runAssistantTurnSync("ApexWear shoot dates", ctx, { focus });
    expect(out.replyWatches?.some((w) => w.messageId === "g_msg_shoot")).toBe(true);
  });

  it("#47 this email thread + DE Antwort verfolgen", () => {
    const ctx = seedCtx({ contextRef: "g_msg_deadline_hidden" });
    const out = runAssistantTurnSync("Track reply on this email thread", ctx);
    expect(out.toolUsed).toBe("track_reply");
    expect(out.message.text).toMatch(/Track this one|I found one/i);
    expect(out.replyWatches?.length ?? 0).toBe(0);

    const de = runAssistantTurnSync("Antwort verfolgen", seedCtx());
    expect(de.toolUsed).toBe("track_reply");
    expect(de.message.text).toMatch(/gefunden|verfolgen/i);
  });

  it("#48 draft reply still drafts; vague sponsor skips wire", () => {
    const draft = runAssistantTurnSync("Write a draft reply to this email", seedCtx(), {
      focus: { focusedMessageId: "g_msg_deadline_hidden" },
    });
    // May ask or draft — must not be track_reply
    expect(draft.toolUsed).not.toBe("track_reply");

    const sponsor = runAssistantTurnSync("reply to the sponsor email", seedCtx());
    expect(sponsor.toolUsed).toBe("draft_reply");
    expect(sponsor.message.text).not.toMatch(/wire details/i);
    const card = sponsor.actionCards.find((c) => c.type === "send_email");
    if (card) {
      expect(String(card.payload.messageId ?? card.sources?.[0])).not.toBe("g_msg_spam_lookalike");
    }
  });

  it("#49 Nike with only fan mail → which subject", () => {
    const ctx = seedCtx();
    ctx.inbox = ctx.inbox!.filter((i) => i.messageId === "g_msg_polite_no_action");
    ctx.messages = ctx.messages.filter((m) => m.sourceMessageId === "g_msg_polite_no_action");
    const out = runAssistantTurnSync("Track reply on the Nike email", ctx);
    expect(out.toolUsed).toBe("track_reply");
    expect(out.message.text).toMatch(/Which subject or sender/i);
    expect(out.actionCards.length).toBe(0);
    expect(out.replyWatches?.length ?? 0).toBe(0);
  });

  it("#50 wire-details draft is payment-safe", () => {
    const seed = generateSeed({ anchor: NOW });
    const message = seed.googleMessages.find((m) => m.sourceMessageId === "g_msg_spam_lookalike")!;
    const body = seed.bodies[message.sourceMessageId] ?? "";
    const doc = draftReply({ message, body });
    expect(doc.body).not.toMatch(/http:\/\/apexwear|IBAN|bank details|that works on my side/i);
    expect(doc.body).toMatch(/manager|won't confirm any payment/i);
  });
});
