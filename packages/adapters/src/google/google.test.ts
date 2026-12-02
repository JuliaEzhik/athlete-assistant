import { describe, expect, it } from "vitest";
import { GoogleApiError, type GoogleApiClient, type GoogleRequest } from "./client.ts";
import { GoogleCalendarAdapter } from "./calendar.ts";
import { GoogleMailAdapter } from "./mail.ts";
import { encodeBase64Url, extractGmailBody, mapGmailMessage, mapGoogleCalendarEvent } from "./map.ts";

const account = { id: "acc_g", provider: "google" as const, email: "athlete@gmail.test" };

function mockClient(handler: (req: GoogleRequest) => unknown): GoogleApiClient {
  return {
    async request<T>(req: GoogleRequest): Promise<T> {
      return handler(req) as T;
    },
  };
}

describe("mapGmailMessage", () => {
  it("maps metadata to NormalizedMessage", () => {
    const n = mapGmailMessage("acc_g", {
      id: "m1",
      threadId: "t1",
      labelIds: ["INBOX"],
      snippet: "Hello",
      internalDate: "1733126400000",
      payload: {
        headers: [
          { name: "From", value: "coach@federation.test" },
          { name: "To", value: "athlete@gmail.test" },
          { name: "Subject", value: "Camp update" },
        ],
      },
    });
    expect(n.source).toBe("google");
    expect(n.subject).toBe("Camp update");
    expect(n.from).toContain("coach@federation.test");
    expect(n.to).toEqual(["athlete@gmail.test"]);
  });

  it("extracts plain body from multipart", () => {
    const body = extractGmailBody({
      id: "m1",
      threadId: "t1",
      payload: {
        mimeType: "multipart/alternative",
        parts: [
          {
            mimeType: "text/plain",
            body: { data: encodeBase64Url("Plain hello") },
          },
        ],
      },
    });
    expect(body).toContain("Plain hello");
  });
});

describe("mapGoogleCalendarEvent", () => {
  it("maps timed events", () => {
    const e = mapGoogleCalendarEvent("acc_g", {
      id: "e1",
      iCalUID: "uid@google",
      summary: "Physio",
      status: "confirmed",
      start: { dateTime: "2026-12-04T14:00:00+01:00", timeZone: "Europe/Berlin" },
      end: { dateTime: "2026-12-04T15:00:00+01:00", timeZone: "Europe/Berlin" },
      sequence: 1,
      updated: "2026-12-02T10:00:00.000Z",
      attendees: [{ email: "physio@clinic.test" }],
    });
    expect(e.sourceEventId).toBe("e1");
    expect(e.status).toBe("confirmed");
    expect(e.attendees).toEqual(["physio@clinic.test"]);
  });
});

describe("GoogleMailAdapter", () => {
  it("falls back to full list when history is expired", async () => {
    const calls: string[] = [];
    const api = mockClient((req) => {
      calls.push(`${req.method ?? "GET"} ${req.path}`);
      if (req.path.includes("/history")) {
        throw new GoogleApiError("gone", 404);
      }
      if (req.path.endsWith("/messages") && !req.path.includes("/messages/")) {
        return { messages: [{ id: "m9" }] };
      }
      if (req.path.includes("/messages/m9")) {
        return {
          id: "m9",
          threadId: "t9",
          labelIds: ["INBOX"],
          snippet: "hi",
          internalDate: "1733126400000",
          payload: {
            headers: [
              { name: "From", value: "a@b.test" },
              { name: "To", value: "athlete@gmail.test" },
              { name: "Subject", value: "Hello" },
            ],
          },
        };
      }
      if (req.path.endsWith("/profile")) return { historyId: "999" };
      throw new Error(`unexpected ${req.path}`);
    });

    const mail = new GoogleMailAdapter(api);
    const page = await mail.listChanges(account, "stale-history");
    expect(page.messages).toHaveLength(1);
    expect(page.messages[0].subject).toBe("Hello");
    expect(page.nextCursor).toBe("999");
    expect(calls.some((c) => c.includes("/history"))).toBe(true);
  });

  it("lists incremental history additions", async () => {
    const api = mockClient((req) => {
      if (req.path.includes("/history")) {
        return {
          history: [{ id: "2", messagesAdded: [{ message: { id: "m2", threadId: "t2" } }] }],
          historyId: "3",
        };
      }
      if (req.path.includes("/messages/m2")) {
        return {
          id: "m2",
          threadId: "t2",
          labelIds: ["INBOX"],
          snippet: "x",
          internalDate: "1733126400000",
          payload: {
            headers: [
              { name: "From", value: "x@y.test" },
              { name: "To", value: "athlete@gmail.test" },
              { name: "Subject", value: "Delta" },
            ],
          },
        };
      }
      if (req.path.endsWith("/profile")) return { historyId: "3" };
      throw new Error(req.path);
    });

    const page = await new GoogleMailAdapter(api).listChanges(account, "1");
    expect(page.messages[0].sourceMessageId).toBe("m2");
    expect(page.nextCursor).toBe("3");
  });
});

describe("GoogleCalendarAdapter", () => {
  it("full-resyncs after 410 on syncToken", async () => {
    let phase = 0;
    const api = mockClient((req) => {
      if (req.path.includes("/events") && req.query?.syncToken) {
        throw new GoogleApiError("sync token gone", 410);
      }
      if (req.path.includes("/events") && !String(req.path).match(/events\/[^/]+$/)) {
        phase += 1;
        return {
          items: [
            {
              id: "e1",
              iCalUID: "uid-1",
              summary: "Training",
              status: "confirmed",
              start: { dateTime: "2026-12-05T08:00:00Z", timeZone: "UTC" },
              end: { dateTime: "2026-12-05T10:00:00Z", timeZone: "UTC" },
              sequence: 0,
              updated: "2026-12-02T00:00:00.000Z",
              attendees: [],
            },
          ],
          nextSyncToken: "sync-2",
        };
      }
      throw new Error(req.path);
    });

    const cal = new GoogleCalendarAdapter(api);
    const page = await cal.listChanges(account, "old-token");
    expect(page.events).toHaveLength(1);
    expect(page.events[0].title).toBe("Training");
    expect(page.nextCursor).toBe("sync-2");
    expect(phase).toBe(1);
  });

  it("creates events with sourceMs private props", async () => {
    const api = mockClient((req) => {
      expect(req.method).toBe("POST");
      const body = req.body as { extendedProperties?: { private?: Record<string, string> } };
      expect(body.extendedProperties?.private?.sourceMsId).toBe("ms_1");
      return {
        id: "g_new",
        iCalUID: "uid-ms-1",
        summary: "Federation medical",
        status: "confirmed",
        start: { dateTime: "2026-12-10T09:00:00Z", timeZone: "UTC" },
        end: { dateTime: "2026-12-10T10:00:00Z", timeZone: "UTC" },
        sequence: 0,
        updated: "2026-12-02T00:00:00.000Z",
        attendees: [],
      };
    });

    const cal = new GoogleCalendarAdapter(api);
    const created = await cal.createLinkedEvent(
      account,
      {
        iCalUID: "uid-ms-1",
        title: "Federation medical",
        start: "2026-12-10T09:00:00.000Z",
        end: "2026-12-10T10:00:00.000Z",
        timeZone: "UTC",
        isAllDay: false,
        attendees: [],
        status: "confirmed",
        sequence: 0,
        lastModified: "2026-12-02T00:00:00.000Z",
      },
      { sourceMsId: "ms_1", sourceMsICalUId: "uid-ms-1" },
    );
    expect(created.id).toBe("g_new");
    expect(created.iCalUID).toBe("uid-ms-1");
  });

  it("soft-cancels via PATCH status=cancelled", async () => {
    const api = mockClient((req) => {
      expect(req.method).toBe("PATCH");
      expect((req.body as { status: string }).status).toBe("cancelled");
      return {};
    });
    await new GoogleCalendarAdapter(api).cancelEvent(account, "e1");
  });
});
