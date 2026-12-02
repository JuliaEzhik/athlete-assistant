import { describe, expect, it } from "vitest";
import {
  ACTION_TYPES,
  actionCardToProposedAction,
  assertActionDocShape,
  assertChatDocShape,
  assertChatMessageDocShape,
  assertClientActionTransition,
  chatMessageDoc,
  chatMessagesCol,
  chatPath,
  computeExpiresAt,
  DEFAULT_SETTINGS,
  parseActionCard,
  parseNormalizedEvent,
  parseNormalizedMessage,
  parseTriageResult,
  SchemaError,
  USER_COLLECTIONS,
  userCol,
  userDoc,
} from "./index.ts";

const sampleMessage = {
  source: "google",
  accountId: "acc_g",
  sourceMessageId: "m1",
  threadId: "t1",
  from: "sponsor@brand.test",
  to: ["athlete@example.test"],
  cc: [],
  subject: "Campaign proposal",
  receivedAt: "2026-12-01T09:00:00.000Z",
  snippet: "We would love to…",
  hasAttachments: false,
  labels: ["INBOX"],
  isDeletedAtSource: false,
};

const sampleEvent = {
  source: "microsoft",
  accountId: "acc_ms",
  sourceEventId: "e1",
  iCalUID: "uid-1@federation.test",
  title: "Training camp briefing",
  start: "2026-12-03T14:00:00.000Z",
  end: "2026-12-03T15:00:00.000Z",
  timeZone: "Europe/Berlin",
  isAllDay: false,
  attendees: ["coach@federation.test"],
  status: "confirmed",
  sequence: 0,
  lastModified: "2026-12-01T10:00:00.000Z",
};

describe("parseNormalizedMessage", () => {
  it("accepts a valid message", () => {
    expect(parseNormalizedMessage(sampleMessage).subject).toBe("Campaign proposal");
  });

  it("rejects unknown source", () => {
    expect(() => parseNormalizedMessage({ ...sampleMessage, source: "yahoo" })).toThrow(SchemaError);
  });
});

describe("parseNormalizedEvent", () => {
  it("accepts a valid event", () => {
    expect(parseNormalizedEvent(sampleEvent).iCalUID).toBe("uid-1@federation.test");
  });

  it("rejects bad status", () => {
    expect(() => parseNormalizedEvent({ ...sampleEvent, status: "tentative" })).toThrow(SchemaError);
  });
});

describe("parseTriageResult", () => {
  it("clamps priorityScore to 0–100", () => {
    const r = parseTriageResult({
      bucket: "needs_you",
      priorityScore: 140,
      summary: "Sponsor needs a yes/no by Friday.",
      reasons: ["deadline"],
      deadlines: ["2026-12-05"],
      sources: ["m1"],
    });
    expect(r.priorityScore).toBe(100);
  });
});

describe("approval gate helpers", () => {
  it("allows proposed → approved", () => {
    expect(() => assertClientActionTransition("proposed", "approved")).not.toThrow();
  });

  it("blocks client executed", () => {
    expect(() => assertClientActionTransition("approved", "executed")).toThrow(SchemaError);
  });
});

describe("retention + paths", () => {
  it("computes expiresAt from retention", () => {
    expect(computeExpiresAt("2026-01-15T00:00:00.000Z", 12)).toBe("2027-01-15T00:00:00.000Z");
  });

  it("builds user collection paths", () => {
    expect(userCol("u1", "messages")).toBe("users/u1/messages");
    expect(userDoc("u1", "actions", "a1")).toBe("users/u1/actions/a1");
    expect(USER_COLLECTIONS).toContain("eventLinks");
    expect(USER_COLLECTIONS).toContain("chats");
    expect(USER_COLLECTIONS).toContain("securityLog");
    expect(USER_COLLECTIONS).toContain("delegates");
    expect(chatPath("u1", "c1")).toBe("users/u1/chats/c1");
    expect(chatMessagesCol("u1", "c1")).toBe("users/u1/chats/c1/messages");
    expect(chatMessageDoc("u1", "c1", "m1")).toBe("users/u1/chats/c1/messages/m1");
    expect(DEFAULT_SETTINGS.retentionMonths).toBe(12);
    expect(DEFAULT_SETTINGS.sessionLockMinutes).toBe(15);
    expect(DEFAULT_SETTINGS.mfaRequired).toBe(true);
    expect(DEFAULT_SETTINGS.briefingChannel).toBe("app");
  });
});

describe("action cards + chat", () => {
  it("includes chat-proposable action types", () => {
    expect(ACTION_TYPES).toContain("track_reply");
    expect(ACTION_TYPES).toContain("create_reminder");
  });

  it("parses an action card and maps to a proposed ActionDoc", () => {
    const card = parseActionCard({
      type: "create_event",
      title: "Meet manager",
      summary: "Tuesday afternoon, 45 min",
      payload: { title: "Manager sync", durationMinutes: 45 },
      status: "proposed",
      sources: ["cal_free_slots"],
    });
    expect(card.title).toBe("Meet manager");
    const action = actionCardToProposedAction(card, { chatId: "c1", chatMessageId: "m9" });
    expect(() => assertActionDocShape(action)).not.toThrow();
    expect(action.status).toBe("proposed");
    expect(action.chatId).toBe("c1");
    expect(action.type).toBe("create_event");
  });

  it("rejects executed status on action cards", () => {
    expect(() =>
      parseActionCard({
        type: "send_email",
        title: "Send",
        summary: "x",
        payload: {},
        status: "executed",
      }),
    ).toThrow(SchemaError);
  });

  it("validates chat docs with summary retention expiresAt", () => {
    const createdAt = "2026-12-02T10:00:00.000Z";
    const expiresAt = computeExpiresAt(createdAt, DEFAULT_SETTINGS.retentionMonths);
    expect(() =>
      assertChatDocShape({ createdAt, updatedAt: createdAt, expiresAt }),
    ).not.toThrow();
    expect(() =>
      assertChatMessageDocShape({
        role: "assistant",
        text: "Here's what's urgent today.",
        sources: ["g_msg_1"],
        actionIds: ["a1"],
        createdAt,
        expiresAt,
      }),
    ).not.toThrow();
  });
});
