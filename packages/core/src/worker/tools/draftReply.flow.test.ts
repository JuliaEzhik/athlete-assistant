import { describe, expect, it } from "vitest";
import { detectConflicts } from "../../calendarSync.ts";
import { generateSeed } from "../../seed/generate.ts";
import { runAssistantTurnSync } from "../assistant.ts";
import { cleanDraftSearchQuery, extractDraftHints } from "./handlers.ts";

const ANCHOR = new Date("2026-12-02T12:00:00.000Z");

describe("draft_reply intake", () => {
  it("says yes and asks who/topic when the ask is bare", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const out = runAssistantTurnSync("can you write draft of email", {
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      events,
      conflicts: detectConflicts(events),
      now: ANCHOR,
    });
    expect(["draft_reply", "ask_clarification"]).toContain(out.toolUsed);
    expect(out.actionCards).toHaveLength(0);
    expect(out.message.text.toLowerCase()).toMatch(/yes|which email|welche mail/);
    if (out.toolUsed === "ask_clarification") {
      expect((out.message.clarifyOptions ?? []).length).toBeGreaterThanOrEqual(2);
    } else {
      expect(out.viaAgent).toBe("mail");
      expect(out.message.text.toLowerCase()).toMatch(/from|who|topic|subject/);
    }
  });

  it("drafts when a single email matches who/topic", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const out = runAssistantTurnSync("draft a reply to nike about camp", {
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      events,
      conflicts: detectConflicts(events),
      now: ANCHOR,
    });
    expect(out.toolUsed).toBe("draft_reply");
    expect(out.viaAgent).toBe("mail");
    // Either one clear draft, or a shortlist to pick from — never a dead end.
    if (out.actionCards.length) {
      expect(out.actionCards[0]?.type).toBe("send_email");
      expect(out.message.text.toLowerCase()).toMatch(/yes|draft/);
    } else {
      expect(out.message.text.toLowerCase()).toMatch(/yes/);
      expect(out.message.text.toLowerCase()).toMatch(/which|few|from|couldn/);
    }
  });

  it("extractDraftHints pulls from/topic out of casual phrasing", () => {
    const h = extractDraftHints("draft a reply to nike about nomination camp");
    expect(h.fromHint?.toLowerCase()).toMatch(/nike/);
    expect(h.topic?.toLowerCase()).toMatch(/nomination|camp/);
  });

  it("does not invent a junk query like “for for” from filler words", () => {
    expect(cleanDraftSearchQuery("for", "for", "of", "a draft for email")).toBeUndefined();
    const bare = runAssistantTurnSync("can you write a draft for an email", {
      messages: generateSeed({ anchor: ANCHOR }).googleMessages,
      events: [],
      conflicts: [],
      now: ANCHOR,
    });
    expect(bare.message.text.toLowerCase()).not.toMatch(/matching/);
    expect(bare.message.text.toLowerCase()).toMatch(/who|topic|subject|which email|welche mail/);
  });

  it("pasted ApexWear subject drafts that thread — not weekly priorities", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const subject = "ApexWear spring campaign — quick thoughts";
    const out = runAssistantTurnSync(subject, {
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      events,
      conflicts: detectConflicts(events),
      now: ANCHOR,
    });
    expect(out.toolUsed).toBe("draft_reply");
    expect(out.viaAgent).toBe("mail");
    expect(out.message.text.toLowerCase()).not.toMatch(/priorit|schedule:|top emails/);
    expect(out.actionCards[0]?.type).toBe("send_email");
    expect(out.message.sources).toContain("g_msg_deadline_hidden");
  });

  it("continues draft intake when previous turn asked who/topic", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const out = runAssistantTurnSync(
      "ApexWear spring campaign — quick thoughts",
      {
        messages: [...seed.googleMessages, ...seed.microsoftMessages],
        bodies: seed.bodies,
        events,
        conflicts: detectConflicts(events),
        now: ANCHOR,
      },
      {
        recentTurns: [
          { role: "user", text: "can you write draft of email" },
          {
            role: "assistant",
            text: "Yes — I can draft that. Who is the email from, and what’s the topic?",
          },
        ],
      },
    );
    expect(out.toolUsed).toBe("draft_reply");
    expect(out.actionCards[0]?.type).toBe("send_email");
    expect(out.message.text.toLowerCase()).toMatch(/apexwear|draft ready|yes/);
  });

  it("general subject paste: exact subject drafts; ambiguous subject asks which", () => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const ctx = {
      messages: [...seed.googleMessages, ...seed.microsoftMessages],
      bodies: seed.bodies,
      events,
      conflicts: detectConflicts(events),
      now: ANCHOR,
    };
    const recent = {
      recentTurns: [
        { role: "user", text: "can you write a draft" },
        {
          role: "assistant",
          text: "Yes — I can draft that. Who is the email from, and what’s the topic (or paste the subject)?",
        },
      ],
    };

    const exact = runAssistantTurnSync("HydroFuel rider agreement v3", ctx, recent);
    expect(exact.toolUsed).toBe("draft_reply");
    expect(exact.actionCards[0]?.type).toBe("send_email");
    expect(exact.message.sources).toContain("g_msg_manager_contract");

    const ambiguous = runAssistantTurnSync("content day options", ctx, recent);
    expect(ambiguous.toolUsed).toBe("draft_reply");
    expect(ambiguous.actionCards).toHaveLength(0);
    expect(ambiguous.message.text.toLowerCase()).toMatch(/which|most likely|few/);
    expect(ambiguous.message.text.toLowerCase()).toMatch(/hydrofuel|apexwear|nordicpaddle|munich/i);
  });

  it("looksLikePersonName distinguishes names from subjects", async () => {
    const { looksLikePersonName } = await import("./handlers.ts");
    expect(looksLikePersonName("Tom Berger")).toBe(true);
    expect(looksLikePersonName("Markus")).toBe(true);
    expect(looksLikePersonName("ApexWear spring campaign — quick thoughts")).toBe(false);
    expect(looksLikePersonName("HydroFuel rider agreement v3")).toBe(false);
  });

  it.each([
    "what was the original email about",
    "what's that email about",
    "what does it say",
    "remind me what they wrote",
    "open it",
    "was stand da",
  ])("%s → shows body from focused thread", (phrasing) => {
    const seed = generateSeed({ anchor: ANCHOR });
    const events = [...seed.googleEvents, ...seed.microsoftEvents];
    const out = runAssistantTurnSync(
      phrasing,
      {
        messages: [...seed.googleMessages, ...seed.microsoftMessages],
        bodies: seed.bodies,
        events,
        conflicts: detectConflicts(events),
        now: ANCHOR,
      },
      {
        recentTurns: [
          {
            role: "assistant",
            text: 'Yes — draft ready for “ApexWear spring campaign — quick thoughts” (from t.berger@apexwear.example).',
            sources: ["g_msg_deadline_hidden"],
          },
        ],
      },
    );
    expect(out.toolUsed, phrasing).toBe("read_email");
    expect(out.viaAgent, phrasing).toBe("mail");
    expect(out.message.text).toMatch(/Here's the original email|Here’s the original email/);
    expect(out.message.text).toMatch(/ApexWear spring campaign/);
    expect(out.message.text).toMatch(/spring campaign|brand board|yes\/no/i);
    expect(out.message.sources).toContain("g_msg_deadline_hidden");
  });
});
