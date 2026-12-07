import { describe, expect, it } from "vitest";
import { emailBodyToText } from "./emailText.ts";
import { triageMessageSync } from "./worker/hybrid.ts";
import { previewBlurbFromBody } from "./worker/triageLocal.ts";

const OUTLOOK_HTML = `<html><head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8"><style>p{margin:0}</style></head><body><div dir="ltr"><p>Hello Julia,</p><p>Please complete the athlete questionnaire by Friday 12:00.</p><p>The federation needs it before the selection meeting on Monday, and I&#39;d like to review it first.</p><p>Also attach your updated medical certificate &amp; travel preferences.</p><p>Thanks,<br>Markus</p></div>
<div id="divRplyFwdMsg"><b>From:</b> Julia<br><b>Sent:</b> Monday</div><blockquote>old thread</blockquote></body></html>`;

describe("emailBodyToText", () => {
  it("turns Outlook HTML into clean paragraphs without the quoted thread", () => {
    const text = emailBodyToText(OUTLOOK_HTML);
    expect(text).not.toMatch(/<|&#39;|&amp;|charset|margin|old thread|From:/);
    expect(text).toContain("Hello Julia,");
    expect(text).toContain("I'd like to review it first.");
    expect(text).toContain("medical certificate & travel preferences.");
    expect(text.split("\n\n").length).toBeGreaterThanOrEqual(4);
  });

  it("cuts plain-text replies at the quoted part", () => {
    const text = emailBodyToText(
      "Hi Julia,\r\n\r\nSee you Friday.\r\n\r\nOn Mon, 7 Dec 2026 at 10:00 Markus wrote:\r\n> earlier",
    );
    expect(text).toBe("Hi Julia,\n\nSee you Friday.");
  });
});

describe("previewBlurbFromBody", () => {
  it("gives a short brief without greeting, sign-off or HTML", () => {
    const brief = previewBlurbFromBody(OUTLOOK_HTML);
    expect(brief).toBe(
      "Please complete the athlete questionnaire by Friday 12:00. The federation needs it before the selection meeting on Monday, and I'd like to review it first. Also attach your updated medical certificate & travel preferences.",
    );
  });

  it("long email: the point of each section, not the intro, and never cut with …", () => {
    const long = [
      "Hi Julia,",
      "I wanted to put a few thoughts in writing after last week’s sync, so we have one place to come back to.",
      "First, on partners: ApexWear is still interested in a bigger package, but they want clearer deliverables for Q1. The shoot dates they floated are late January.",
      "Second, calendar load. Between physio, media, and the Munich trip, the next three weeks already look tight.\nIf we add partner training on top of that, we’ll need to protect two recovery mornings.",
      "Third, Christmas organisation. Venue shortlist is still open, guest list is mostly there, and gifts are not decided.",
      "If any of this is already handled on your side, just ignore that part.",
      "Talk soon,\nMarkus",
    ].join("\n\n");
    expect(previewBlurbFromBody(long)).toBe(
      "Partners: ApexWear is still interested in a bigger package, but they want clearer deliverables for Q1. " +
        "Calendar load. Between physio, media, and the Munich trip, the next three weeks already look tight. " +
        "Christmas organisation. Venue shortlist is still open, guest list is mostly there, and gifts are not decided.",
    );
    const triaged = triageMessageSync({
      message: {
        source: "google",
        accountId: "a",
        sourceMessageId: "m1",
        threadId: "t1",
        from: "markus@weber-mgmt.example",
        to: ["julia@example.com"],
        cc: [],
        subject: "Thoughts on next season planning + partner mix",
        receivedAt: "2026-12-07T14:00:00.000Z",
        snippet: "",
        hasAttachments: false,
        labels: [],
        isDeletedAtSource: false,
      },
      body: long,
    });
    expect(triaged.summary).not.toMatch(/…$/);
    expect(triaged.summary).toMatch(/gifts are not decided\./);
  });

  it("hard-wrapped plain text stays one sentence", () => {
    expect(
      previewBlurbFromBody("Hi Julia,\n\nPlease send the sponsor deck by Thursday\n17:00 so Nike can review it.\n\nThanks,\nMarkus"),
    ).toBe("Please send the sponsor deck by Thursday 17:00 so Nike can review it.");
  });

  it("keeps working for one-line snippets", () => {
    expect(previewBlurbFromBody("", "Hi Julia, can you confirm the Munich travel by Wednesday?")).toBe(
      "can you confirm the Munich travel by Wednesday?",
    );
  });
});
