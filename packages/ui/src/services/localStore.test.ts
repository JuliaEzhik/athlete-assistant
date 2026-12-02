import { DEMO_UIDS, generateSeed, triageMessageSync } from "@chief/core";
import { describe, expect, it } from "vitest";
import type { MockInboxItem } from "../mock/TEMP_mockSource.ts";
import { LocalInboxStore, getLocalInboxStore, resetLocalInboxStore } from "./localStore.ts";

function sampleInbox(): MockInboxItem[] {
  const seed = generateSeed({ anchor: new Date("2026-12-02T12:00:00.000Z") });
  const message = seed.googleMessages.find((m) => m.sourceMessageId === "g_msg_deadline_hidden")!;
  const body = seed.bodies[message.sourceMessageId]!;
  const triage = triageMessageSync({ message, body });
  return [
    {
      message,
      bucket: triage.bucket,
      summary: triage.summary,
      body,
      tags: seed.tagsByMessageId[message.sourceMessageId] ?? [],
      reasons: triage.reasons,
      deadlines: triage.deadlines,
      priorityScore: triage.priorityScore,
      modelUsed: triage.meta.modelUsed === "cloud" ? "cloud" : "local",
    },
  ];
}

describe("LocalInboxStore", () => {
  it("notifies subscribers like onSnapshot when a bucket moves", () => {
    const store = new LocalInboxStore(DEMO_UIDS.ava);
    store.seed(sampleInbox());
    let ticks = 0;
    const unsub = store.subscribe(() => {
      ticks += 1;
    });

    const before = store.getSnapshot().inbox[0]!;
    expect(before.bucket).toBe("needs_you");

    const lesson = store.moveBucket(before.message.sourceMessageId, "needs_manager");
    expect(lesson).toMatchObject({
      messageId: before.message.sourceMessageId,
      from: "needs_you",
      to: "needs_manager",
      processedByTeacher: false,
    });
    expect(ticks).toBe(1);
    expect(store.getSnapshot().inbox[0]!.bucket).toBe("needs_manager");
    expect(store.getSnapshot().corrections).toHaveLength(1);
    expect(store.getSnapshot().corrections[0]!.processedByTeacher).toBe(true);
    expect(store.getSnapshot().memory.rules.length).toBeGreaterThan(0);
    expect(store.getSnapshot().lastLearnedRule).toBeTruthy();

    unsub();
    store.moveBucket(before.message.sourceMessageId, "no_action");
    expect(ticks).toBe(1);
  });

  it("isolates stores per uid — no cross-user mail leakage", () => {
    resetLocalInboxStore();
    const ava = getLocalInboxStore(DEMO_UIDS.ava);
    const other = getLocalInboxStore(DEMO_UIDS.markus);
    ava.seed(sampleInbox());
    other.seed([]);
    expect(ava.getSnapshot().inbox).toHaveLength(1);
    expect(other.getSnapshot().inbox).toHaveLength(0);
    expect(other.getSnapshot().inbox).not.toEqual(ava.getSnapshot().inbox);
    expect(getLocalInboxStore(DEMO_UIDS.ava)).toBe(ava);
    expect(getLocalInboxStore(DEMO_UIDS.markus)).toBe(other);
  });

  it("no-ops when moving to the same bucket", () => {
    const store = new LocalInboxStore("u_test");
    store.seed(sampleInbox());
    const id = store.getSnapshot().inbox[0]!.message.sourceMessageId;
    expect(store.moveBucket(id, "needs_you")).toBeNull();
    expect(store.getSnapshot().corrections).toHaveLength(0);
  });

  it("skips teacher memory when rememberDecisions is false", () => {
    const store = new LocalInboxStore("u_nolearn");
    store.seed(sampleInbox());
    const id = store.getSnapshot().inbox[0]!.message.sourceMessageId;
    store.moveBucket(id, "needs_manager", { rememberDecisions: false });
    expect(store.getSnapshot().inbox[0]!.bucket).toBe("needs_manager");
    expect(store.getSnapshot().corrections).toHaveLength(0);
    expect(store.getSnapshot().memory.rules).toHaveLength(0);
  });
});
