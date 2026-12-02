import { describe, expect, it } from "vitest";
import { generateSeed } from "../seed/generate.ts";
import { SchemaError } from "../validate.ts";
import { ApprovalGate } from "./approvalGate.ts";
import { draftReply } from "./draftReply.ts";

const ANCHOR = new Date("2026-12-02T12:00:00.000Z");

describe("draft reply + approval gate", () => {
  it("drafts a proposed reply with sources", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const message = seed.googleMessages.find((m) => m.sourceMessageId === "g_msg_followup_reply")!;
    const draft = draftReply({ message, body: seed.bodies[message.sourceMessageId] });
    expect(draft.status).toBe("proposed");
    expect(draft.sources).toContain(message.sourceMessageId);
    expect(draft.body.length).toBeGreaterThan(20);
    expect(draft.body.toLowerCase()).toContain("ava");
  });

  it("blocks send until approved, then executes simulated send", async () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const message = seed.googleMessages.find((m) => m.sourceMessageId === "g_msg_deadline_hidden")!;
    const draft = draftReply({ message, body: seed.bodies[message.sourceMessageId], intent: "accept" });
    const gate = new ApprovalGate();
    const { id, doc } = gate.proposeSendDraft(draft, {
      to: message.from,
      subject: `Re: ${message.subject}`,
    });
    expect(doc.status).toBe("proposed");

    await expect(gate.execute(id)).rejects.toBeInstanceOf(SchemaError);

    gate.transition(id, "approved", "Approve & send");
    const { action, result } = await gate.execute(id);
    expect(result.ok).toBe(true);
    expect(action.status).toBe("executed");
    expect(action.executedAt).toBeTruthy();
    expect(action.auditLog.some((e) => e.by === "user")).toBe(true);
    expect(action.auditLog.some((e) => e.by === "system")).toBe(true);
  });

  it("rejects without executing", async () => {
    const gate = new ApprovalGate();
    const { id } = gate.proposeFromCard({
      type: "track_reply",
      title: "Track reply",
      summary: "Watch sponsor thread",
      payload: { threadId: "t1" },
      status: "proposed",
    });
    gate.transition(id, "rejected");
    await expect(gate.execute(id)).rejects.toBeInstanceOf(SchemaError);
    expect(gate.get(id)?.status).toBe("rejected");
  });

  it("executes create_task after approve (Google Tasks stretch)", async () => {
    const gate = new ApprovalGate();
    const { id } = gate.proposeCreateTask({
      title: "Send ApexWear photos",
      messageId: "g_msg_deadline_hidden",
      sources: ["g_msg_deadline_hidden"],
    });
    gate.transition(id, "approved", "Approve task");
    const { action, result } = await gate.execute(id);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.result.provider).toBe("google_tasks");
    expect(action.status).toBe("executed");
  });
});
