import { describe, expect, it } from "vitest";
import { GraphApiError, type GraphApiClient, type GraphRequest } from "./client.ts";
import { MicrosoftCalendarAdapter } from "./calendar.ts";
import { MicrosoftMailAdapter } from "./mail.ts";
import { graphDateTimeToIso, mapGraphCalendarEvent, mapGraphMailMessage } from "./map.ts";

const account = { id: "acc_ms", provider: "microsoft" as const, email: "athlete@outlook.test" };

function mockClient(handler: (req: GraphRequest) => unknown): GraphApiClient {
  return {
    async request<T>(req: GraphRequest): Promise<T> {
      return handler(req) as T;
    },
  };
}

describe("mapGraph*", () => {
  it("maps mail messages", () => {
    const n = mapGraphMailMessage("acc_ms", {
      id: "AAMk",
      conversationId: "conv1",
      subject: "Camp",
      bodyPreview: "Please confirm",
      receivedDateTime: "2026-12-01T09:00:00Z",
      from: { emailAddress: { address: "coach@federation.test" } },
      toRecipients: [{ emailAddress: { address: "athlete@outlook.test" } }],
      hasAttachments: false,
      isRead: false,
    });
    expect(n.source).toBe("microsoft");
    expect(n.subject).toBe("Camp");
    expect(n.labels).toContain("UNREAD");
  });

  it("normalizes Graph dateTimes", () => {
    expect(graphDateTimeToIso("2026-12-04T14:00:00.0000000")).toBe("2026-12-04T14:00:00.000Z");
  });

  it("maps calendar events incl. cancelled", () => {
    const e = mapGraphCalendarEvent("acc_ms", {
      id: "ev1",
      iCalUId: "uid@federation",
      subject: "Medical",
      isCancelled: true,
      start: { dateTime: "2026-12-04T09:00:00.0000000", timeZone: "UTC" },
      end: { dateTime: "2026-12-04T10:00:00.0000000", timeZone: "UTC" },
      sequence: 2,
      lastModifiedDateTime: "2026-12-02T10:00:00Z",
    });
    expect(e.status).toBe("cancelled");
    expect(e.iCalUID).toBe("uid@federation");
  });
});

describe("MicrosoftMailAdapter", () => {
  it("follows delta pages and stores deltaLink cursor", async () => {
    const api = mockClient((req) => {
      if (req.path.includes("delta") && !req.path.includes("http")) {
        return {
          value: [
            {
              id: "m1",
              conversationId: "c1",
              subject: "Hello",
              bodyPreview: "Hi",
              receivedDateTime: "2026-12-01T09:00:00Z",
              from: { emailAddress: { address: "a@b.test" } },
              toRecipients: [{ emailAddress: { address: "athlete@outlook.test" } }],
              hasAttachments: false,
            },
          ],
          "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=abc",
        };
      }
      throw new Error(req.path);
    });

    const page = await new MicrosoftMailAdapter(api).listChanges(account);
    expect(page.messages).toHaveLength(1);
    expect(page.nextCursor).toContain("deltatoken=abc");
  });

  it("restarts delta after 410", async () => {
    let calls = 0;
    const api = mockClient((req) => {
      calls += 1;
      if (calls === 1) throw new GraphApiError("expired", 410);
      return {
        value: [],
        "@odata.deltaLink": "https://graph.microsoft.com/v1.0/delta?$deltatoken=fresh",
      };
    });
    const page = await new MicrosoftMailAdapter(api).listChanges(
      account,
      "https://graph.microsoft.com/v1.0/delta?$deltatoken=old",
    );
    expect(page.nextCursor).toContain("fresh");
    expect(calls).toBe(2);
  });
});

describe("MicrosoftCalendarAdapter", () => {
  it("lists calendarView delta and marks removed ids", async () => {
    const api = mockClient((req) => {
      if (req.path.includes("calendarView/delta")) {
        return {
          value: [
            {
              id: "e1",
              iCalUId: "uid-1",
              subject: "Training",
              start: { dateTime: "2026-12-05T08:00:00.0000000", timeZone: "UTC" },
              end: { dateTime: "2026-12-05T10:00:00.0000000", timeZone: "UTC" },
              sequence: 0,
              lastModifiedDateTime: "2026-12-02T00:00:00Z",
            },
            { id: "e2", "@removed": { reason: "deleted" } },
          ],
          "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/calendarView/delta?$deltatoken=c1",
        };
      }
      throw new Error(req.path);
    });

    const page = await new MicrosoftCalendarAdapter(api).listChanges(account);
    expect(page.events.some((e) => e.title === "Training")).toBe(true);
    expect(page.deleted).toContain("e2");
    expect(page.nextCursor).toContain("deltatoken=c1");
  });
});
