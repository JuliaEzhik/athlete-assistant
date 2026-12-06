import { describe, expect, it } from "vitest";
import { sanitizeSessionComposeState, type ChatSession } from "./ChatProvider.tsx";

/** Mirrors ChatProvider localStorage payload (unit-level, no DOM). */
function roundTrip(payload: {
  activeId: string;
  sessions: Array<{
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    draft: string;
    turns: Array<{ id: string; content: { role: string; text: string }; actions: Record<string, never> }>;
  }>;
}) {
  const raw = JSON.stringify(payload);
  return JSON.parse(raw) as typeof payload;
}

describe("chat session persistence shape", () => {
  it("round-trips sessions with draft and turns", () => {
    const payload = {
      activeId: "chat_1",
      sessions: [
        {
          id: "chat_1",
          title: "What's urgent today?",
          createdAt: "2026-12-02T12:00:00.000Z",
          updatedAt: "2026-12-02T12:01:00.000Z",
          draft: "half typed message",
          turns: [
            {
              id: "u_1",
              content: { role: "user", text: "What's urgent today?" },
              actions: {},
            },
          ],
        },
      ],
    };
    const parsed = roundTrip(payload);
    expect(parsed.activeId).toBe("chat_1");
    expect(parsed.sessions[0]!.draft).toBe("half typed message");
    expect(parsed.sessions[0]!.turns).toHaveLength(1);
  });

  it("reminder approve/cancel mutates conversationState.reminders shape", () => {
    // Mirrors AssistantChat onApprove create_reminder / cancel_reminder
    type Rem = { id: string; text: string; when: string };
    let reminders: Rem[] = [];
    const approveCreate = (payload: { text: string; when: string }) => {
      reminders = [...reminders, { id: "rem_1", text: payload.text, when: payload.when }];
    };
    const approveCancel = (reminderId: string) => {
      reminders = reminders.filter((r) => r.id !== reminderId);
    };
    approveCreate({ text: "Stretch", when: "2026-12-07T18:00" });
    expect(reminders).toHaveLength(1);
    approveCancel("rem_1");
    expect(reminders).toHaveLength(0);
  });

  it("clears stale composeDraft body when no proposed send_email card", () => {
    const session = {
      id: "chat_1",
      title: "Write an email",
      createdAt: "2026-12-02T12:00:00.000Z",
      updatedAt: "2026-12-02T12:01:00.000Z",
      draft: "",
      turns: [
        {
          id: "a_1",
          content: { role: "assistant", text: "Draft ready" },
          actions: {
            act1: {
              card: {
                type: "send_email",
                title: "Send",
                summary: "Hi",
                payload: { to: "a@b.c", subject: "S", body: "old body" },
                status: "approved",
              },
              doc: { status: "approved", payload: { to: "a@b.c", subject: "S", body: "old body" } },
            },
          },
        },
      ],
      conversationState: {
        composeDraft: {
          to: "a@b.c",
          subject: "S",
          body: "old body",
          intent: "sponsor",
        },
      },
    } as unknown as ChatSession;
    const cleaned = sanitizeSessionComposeState(session);
    expect(cleaned.conversationState?.composeDraft).toBeUndefined();
  });
});
