import { describe, expect, it } from "vitest";
import {
  formatDayLabel,
  formatReplyOrProse,
  formatSections,
  sanitizeAssistantMarkdown,
  sectionLabel,
} from "./formatSections.ts";

describe("formatSections", () => {
  it("briefing shape: lead, bold sections, blank lines, numbered emails, max 5, no ids", () => {
    const text = formatSections(
      [
        {
          title: sectionLabel("calendar", "en"),
          items: ["09:00 Example Physio", "14:00 Example Brand call", "extra1", "extra2", "extra3", "extra4"],
        },
        {
          title: sectionLabel("emails", "en"),
          items: [
            "Example Brand — spring campaign deadline (needs a reply)",
            "Manager — travel window for next week",
          ],
          numbered: true,
        },
        {
          title: sectionLabel("deadlines", "en"),
          items: ["Fri 4 Dec — Example Brand campaign"],
        },
      ],
      {
        lang: "en",
        lead: "A full morning, plus two emails that need you.",
        followUp: "Want me to draft a reply to the first email?",
      },
    );
    expect(text).toMatch(/^A full morning/);
    expect(text).toContain("**Calendar**\n\n- 09:00 Example Physio");
    expect(text).toContain("**Emails**\n\n1. Example Brand");
    expect(text).toContain("**Deadlines**");
    expect(text).toContain("1. Example Brand");
    expect(text).toContain("2. Manager");
    expect(text).toContain("+1 more");
    expect(text).not.toMatch(/g_msg_|evt_/);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("sanitizeAssistantMarkdown cleans messy model output", () => {
    const messy = `**A full morning, plus two emails that need you.
**Calendar**
• 09:00 Example Physio
• 14:00 Example Brand call
**Emails**
1. Example Brand — spring campaign deadline
2. Manager — travel window**`;
    const clean = sanitizeAssistantMarkdown(messy);
    expect(clean.startsWith("**A full morning")).toBe(false);
    expect(clean).toMatch(/^A full morning/m);
    expect(clean).toContain("**Calendar**");
    expect(clean).toContain("**Emails**");
    expect(clean).toContain("- 09:00 Example Physio");
    expect(clean).toContain("- 14:00 Example Brand call");
    expect(clean).toMatch(/\*\*Calendar\*\*\n\n-/);
    expect(clean.match(/\*\*/g)?.length ?? 0).toBeGreaterThan(0);
    expect((clean.match(/\*\*/g)?.length ?? 0) % 2).toBe(0);
    expect(clean.endsWith("**")).toBe(false);
  });

  it("sanitizeAssistantMarkdown keeps balanced bold on numbered conflict lines", () => {
    const dateOnly = "1. **Tue 8 Dec · 09:00–10:00**";
    expect(sanitizeAssistantMarkdown(dateOnly)).toBe(dateOnly);
    const withPair = "1. **Tue 8 Dec · 09:00–10:00** — Training block 16 (Google) ↔ Selection committee 15 (Microsoft)";
    expect(sanitizeAssistantMarkdown(withPair)).toBe(withPair);
    const multi = [
      "Found 2 calendar conflicts across Google + Microsoft.",
      "",
      "**Conflicts**",
      "",
      "1. **Tue 8 Dec · 09:00–10:00** — A (Google) ↔ B (Microsoft)",
      "2. **Tue 8 Dec · 14:00–15:00** — C (Google) ↔ D (Microsoft)",
    ].join("\n");
    const clean = sanitizeAssistantMarkdown(multi);
    expect(clean).toContain("1. **Tue 8 Dec · 09:00–10:00** — A (Google) ↔ B (Microsoft)");
    expect(clean).toContain("2. **Tue 8 Dec · 14:00–15:00** — C (Google) ↔ D (Microsoft)");
    expect((clean.match(/\*\*/g)?.length ?? 0) % 2).toBe(0);
  });

  it("short answer stays prose — no list, no section labels", () => {
    const text = formatReplyOrProse(
      [{ title: "Calendar", items: ["09:00 Example Physio"] }],
      { lang: "en", lead: "Example Physio is at 09:00 today." },
    );
    expect(text).toBe("Example Physio is at 09:00 today.");
    expect(text).not.toContain("**");
    expect(text).not.toMatch(/^[-•]/m);
  });

  it("email list is numbered 1. 2. 3.", () => {
    const text = formatSections(
      [
        {
          title: "Emails",
          items: ["ApexWear — campaign", "HydroFuel — contract", "Media — interview"],
          numbered: true,
        },
      ],
      { lang: "en", lead: "Three that need you." },
    );
    expect(text).toContain("1. ApexWear");
    expect(text).toContain("2. HydroFuel");
    expect(text).toContain("3. Media");
  });

  it("German labels and date style", () => {
    const text = formatSections(
      [
        {
          title: sectionLabel("calendar", "de"),
          items: ["09:00 Physio", "14:00 Sponsor-Call", "16:00 Squad"],
        },
        {
          title: sectionLabel("emails", "de"),
          items: ["ApexWear — Kampagne"],
          numbered: true,
        },
        {
          title: sectionLabel("deadlines", "de"),
          items: [`${formatDayLabel("2026-12-04", "de")} — ApexWear`],
        },
      ],
      { lang: "de", lead: "Ein voller Vormittag." },
    );
    expect(text).toContain("**Kalender**");
    expect(text).toContain("**E-Mails**");
    expect(text).toContain("**Fristen**");
    expect(text).toMatch(/Fr.*4.*Dez/i);
    expect(text).toContain("14:00");
    expect(text).toContain("1. ApexWear");
  });
});
