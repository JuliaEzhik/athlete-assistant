/**
 * Roundtrip: RECORD synthesize → write JSON → replay without network.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createRecordedIntentLlm,
  recordingHash,
  stripVolatilePrompt,
} from "./recordedIntentLlm.ts";

const TOOLS = [
  {
    name: "daily_briefing",
    description: "Day plan",
    parameters: { type: "object" as const, properties: {} },
  },
  {
    name: "compose_email",
    description: "Write email",
    parameters: { type: "object" as const, properties: {} },
  },
];

describe("stripVolatilePrompt / recordingHash", () => {
  it("strips dates, ISO times, and upcoming-events block", () => {
    const a = stripVolatilePrompt(
      [
        "Today's date: 2026-12-07. User timezone: Europe/Berlin.",
        "Date table (use these exact dates; never compute dates yourself):",
        "- today 2026-12-07 Mon",
        "- tomorrow 2026-12-08 Tue",
        "",
        "## Upcoming events (next 14 days)",
        "- id=abc 2026-12-08T09:00:00+01:00 Training",
        "- id=def 2026-12-11T14:00:00.000Z Physio",
        "",
        "## Open state",
        "- Compose draft to Markus",
      ].join("\n"),
    );
    const b = stripVolatilePrompt(
      [
        "Today's date: 2026-12-08. User timezone: Europe/Berlin.",
        "Date table (use these exact dates; never compute dates yourself):",
        "- today 2026-12-08 Tue",
        "- tomorrow 2026-12-09 Wed",
        "",
        "## Upcoming events (next 14 days)",
        "- id=zzz 2026-12-09T10:00:00+01:00 Other",
        "",
        "## Open state",
        "- Compose draft to Markus",
      ].join("\n"),
    );
    expect(a).toBe(b);
    expect(a).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(a).toContain("<EVENTS>");
    expect(a).toContain("## Open state");
  });

  it("hashes are stable when only volatile prompt parts change", () => {
    const h1 = recordingHash({
      systemPrompt: "Today's date: 2026-12-07.\nHello",
      userText: "what's on today?",
      toolNames: ["daily_briefing", "compose_email"],
    });
    const h2 = recordingHash({
      systemPrompt: "Today's date: 2026-12-08.\nHello",
      userText: "what's on today?",
      toolNames: ["compose_email", "daily_briefing"],
    });
    expect(h1).toBe(h2);
  });
});

describe("createRecordedIntentLlm roundtrip", () => {
  let dir: string;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("writes then replays without network", async () => {
    dir = mkdtempSync(join(tmpdir(), "recorded-intent-"));
    const decision = {
      kind: "tool_calls" as const,
      calls: [{ name: "daily_briefing", args: { date: "today" } }],
    };

    const recorder = createRecordedIntentLlm({
      recordingsDir: dir,
      record: true,
      synthesize: () => decision,
    });

    const input = {
      userText: "what's on today?",
      systemPrompt: "Today's date: 2026-12-07.\nYou are Iselle.",
      tools: TOOLS,
      history: [{ role: "user" as const, text: "hi" }],
    };

    const written = await recorder.route(input);
    expect(written).toEqual(decision);

    const player = createRecordedIntentLlm({
      recordingsDir: dir,
      record: false,
    });
    const replayed = await player.route({
      ...input,
      systemPrompt: "Today's date: 2026-12-08.\nYou are Iselle.",
    });
    expect(replayed).toEqual(decision);
  });

  it("fails with re-record hint when recording is missing", async () => {
    dir = mkdtempSync(join(tmpdir(), "recorded-intent-miss-"));
    const player = createRecordedIntentLlm({
      recordingsDir: dir,
      record: false,
    });
    await expect(
      player.route({
        userText: "never recorded",
        systemPrompt: "hi",
        tools: TOOLS,
      }),
    ).rejects.toThrow(/re-record/i);
    await expect(
      player.route({
        userText: "never recorded",
        systemPrompt: "hi",
        tools: TOOLS,
      }),
    ).rejects.toThrow(/RECORD=1/);
  });

  it("RECORD=1 without live or synthesize throws a clear error", async () => {
    dir = mkdtempSync(join(tmpdir(), "recorded-intent-norec-"));
    const llm = createRecordedIntentLlm({
      recordingsDir: dir,
      record: true,
    });
    await expect(
      llm.route({
        userText: "x",
        systemPrompt: "y",
        tools: TOOLS,
      }),
    ).rejects.toThrow(/liveLlm or synthesize/);
  });
});
