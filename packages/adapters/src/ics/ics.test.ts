import { describe, expect, it } from "vitest";
import { IcsCalendarAdapter } from "./calendar.ts";
import { extractIcsFromMime, parseIcs } from "./parse.ts";

const REQUEST_ICS = `BEGIN:VCALENDAR
METHOD:REQUEST
PRODID:-//Federation//EN
VERSION:2.0
BEGIN:VEVENT
UID:camp-briefing@federation.test
SEQUENCE:0
DTSTAMP:20261201T100000Z
DTSTART:20261203T140000Z
DTEND:20261203T150000Z
SUMMARY:Training camp briefing
LOCATION:Federation HQ
ORGANIZER:mailto:coach@federation.test
ATTENDEE:mailto:athlete@example.test
ATTENDEE:mailto:manager@example.test
END:VEVENT
END:VCALENDAR`;

const CANCEL_ICS = `BEGIN:VCALENDAR
METHOD:CANCEL
VERSION:2.0
BEGIN:VEVENT
UID:camp-briefing@federation.test
SEQUENCE:1
DTSTART:20261203T140000Z
DTEND:20261203T150000Z
SUMMARY:Training camp briefing
STATUS:CANCELLED
ORGANIZER:mailto:coach@federation.test
END:VEVENT
END:VCALENDAR`;

describe("parseIcs", () => {
  it("parses REQUEST invites", () => {
    const [item] = parseIcs(REQUEST_ICS);
    expect(item.method).toBe("REQUEST");
    expect(item.event.iCalUID).toBe("camp-briefing@federation.test");
    expect(item.event.title).toBe("Training camp briefing");
    expect(item.event.location).toBe("Federation HQ");
    expect(item.event.attendees).toEqual(
      expect.arrayContaining(["athlete@example.test", "manager@example.test"]),
    );
    expect(item.event.status).toBe("confirmed");
  });

  it("parses CANCEL as cancelled status", () => {
    const [item] = parseIcs(CANCEL_ICS);
    expect(item.method).toBe("CANCEL");
    expect(item.event.status).toBe("cancelled");
    expect(item.event.sequence).toBe(1);
  });

  it("extracts ICS from MIME", () => {
    const mime = `Content-Type: text/calendar\n\n${REQUEST_ICS}\n`;
    const extracted = extractIcsFromMime(mime);
    expect(extracted).toContain("BEGIN:VCALENDAR");
    expect(parseIcs(extracted!).length).toBe(1);
  });
});

describe("IcsCalendarAdapter", () => {
  it("ingests REQUEST then CANCEL for sync", async () => {
    const adapter = new IcsCalendarAdapter("acc_ics");
    const account = { id: "acc_ics", provider: "ics-fallback" as const, email: "forward@chief.test" };

    adapter.ingest(REQUEST_ICS);
    let page = await adapter.listChanges(account);
    expect(page.events).toHaveLength(1);
    expect(page.events[0].status).toBe("confirmed");

    adapter.ingest(CANCEL_ICS);
    page = await adapter.listChanges(account);
    expect(page.events[0].status).toBe("cancelled");
    expect(page.deleted).toContain("camp-briefing@federation.test");
  });
});
