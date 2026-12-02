import {
  parseNormalizedEvent,
  type BusyBlock,
  type NewEvent,
  type NormalizedEvent,
  type TimeRange,
} from "@chief/core";
import type { Account, CalendarAdapter, CalendarChangePage } from "../types.ts";
import type { GraphApiClient } from "./client.ts";
import {
  mapGraphCalendarEvent,
  toGraphEventBody,
  type GraphCalendarEvent,
  type GraphDeltaPage,
} from "./map.ts";

export class MicrosoftCalendarAdapter implements CalendarAdapter {
  readonly id = "microsoft" as const;

  constructor(private readonly api: GraphApiClient) {}

  async listChanges(account: Account, cursor?: string): Promise<CalendarChangePage> {
    const window = defaultWindow();
    try {
      if (cursor?.includes("http")) {
        return await this.consumeDelta(account, cursor);
      }
      return await this.consumeDelta(
        account,
        `/me/calendarView/delta?startDateTime=${encodeURIComponent(window.from)}&endDateTime=${encodeURIComponent(window.to)}`,
      );
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 410 || status === 400) {
        return await this.consumeDelta(
          account,
          `/me/calendarView/delta?startDateTime=${encodeURIComponent(window.from)}&endDateTime=${encodeURIComponent(window.to)}`,
        );
      }
      throw err;
    }
  }

  async createEvent(
    account: Account,
    e: NewEvent,
  ): Promise<{ id: string; iCalUID: string }> {
    const created = await this.api.request<GraphCalendarEvent>({
      method: "POST",
      path: "/me/events",
      body: toGraphEventBody(e),
    });
    const mapped = parseNormalizedEvent(mapGraphCalendarEvent(account.id, created));
    return { id: mapped.sourceEventId, iCalUID: mapped.iCalUID };
  }

  async updateEvent(
    account: Account,
    id: string,
    patch: Partial<NormalizedEvent>,
  ): Promise<void> {
    const existing = await this.api.request<GraphCalendarEvent>({
      path: `/me/events/${encodeURIComponent(id)}`,
    });
    const current = mapGraphCalendarEvent(account.id, existing);
    const merged: NewEvent = {
      iCalUID: patch.iCalUID ?? current.iCalUID,
      title: patch.title ?? current.title,
      start: patch.start ?? current.start,
      end: patch.end ?? current.end,
      timeZone: patch.timeZone ?? current.timeZone,
      isAllDay: patch.isAllDay ?? current.isAllDay,
      location: patch.location ?? current.location,
      onlineMeetingUrl: patch.onlineMeetingUrl ?? current.onlineMeetingUrl,
      organizer: patch.organizer ?? current.organizer,
      attendees: patch.attendees ?? current.attendees,
      status: patch.status ?? current.status,
      sequence: patch.sequence ?? current.sequence + 1,
      lastModified: new Date().toISOString(),
    };
    await this.api.request({
      method: "PATCH",
      path: `/me/events/${encodeURIComponent(id)}`,
      body: toGraphEventBody(merged),
    });
  }

  async cancelEvent(_account: Account, id: string): Promise<void> {
    // Soft cancel — keep a cancelled marker when possible
    await this.api.request({
      method: "POST",
      path: `/me/events/${encodeURIComponent(id)}/cancel`,
      body: { comment: "Cancelled via Chief" },
    });
  }

  async freeBusy(accounts: Account[], range: TimeRange): Promise<BusyBlock[]> {
    const schedules = accounts.map((a) => a.email).filter(Boolean);
    if (schedules.length === 0) return [];

    const res = await this.api.request<{
      value?: Array<{
        scheduleId?: string;
        scheduleItems?: Array<{ start?: { dateTime?: string }; end?: { dateTime?: string } }>;
      }>;
    }>({
      method: "POST",
      path: "/me/calendar/getSchedule",
      body: {
        schedules,
        startTime: { dateTime: range.from.replace(/\.\d{3}Z$/, ""), timeZone: "UTC" },
        endTime: { dateTime: range.to.replace(/\.\d{3}Z$/, ""), timeZone: "UTC" },
        availabilityViewInterval: 30,
      },
    });

    const out: BusyBlock[] = [];
    for (const row of res.value ?? []) {
      const accountId = accounts.find((a) => a.email === row.scheduleId)?.id ?? accounts[0]?.id ?? "unknown";
      for (const item of row.scheduleItems ?? []) {
        if (!item.start?.dateTime || !item.end?.dateTime) continue;
        out.push({
          accountId,
          start: new Date(item.start.dateTime.endsWith("Z") ? item.start.dateTime : `${item.start.dateTime}Z`).toISOString(),
          end: new Date(item.end.dateTime.endsWith("Z") ? item.end.dateTime : `${item.end.dateTime}Z`).toISOString(),
        });
      }
    }
    return out;
  }

  private async consumeDelta(account: Account, pathOrUrl: string): Promise<CalendarChangePage> {
    const events = [];
    const deleted: string[] = [];
    let next: string | undefined = pathOrUrl;
    let deltaLink = "";

    while (next) {
      const page: GraphDeltaPage<GraphCalendarEvent> = await this.api.request({ path: next });
      for (const item of page.value ?? []) {
        if (item["@removed"] || item.isCancelled) {
          deleted.push(item.id);
          // Still emit cancelled event so sync core can mark links
          if (item.isCancelled && !item["@removed"]) {
            events.push(parseNormalizedEvent(mapGraphCalendarEvent(account.id, item)));
          }
          continue;
        }
        events.push(parseNormalizedEvent(mapGraphCalendarEvent(account.id, item)));
      }
      if (page["@odata.deltaLink"]) {
        deltaLink = page["@odata.deltaLink"];
        next = undefined;
      } else {
        next = page["@odata.nextLink"];
      }
    }

    return { events, deleted, nextCursor: deltaLink };
  }
}

function defaultWindow(): { from: string; to: string } {
  const from = new Date(Date.now() - 30 * 86400_000).toISOString();
  const to = new Date(Date.now() + 180 * 86400_000).toISOString();
  return { from, to };
}
