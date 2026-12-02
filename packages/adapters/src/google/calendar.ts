import {
  parseNormalizedEvent,
  type BusyBlock,
  type NewEvent,
  type NormalizedEvent,
  type TimeRange,
} from "@chief/core";
import type { Account, CalendarAdapter, CalendarChangePage } from "../types.ts";
import type { GoogleApiClient } from "./client.ts";
import {
  mapGoogleCalendarEvent,
  toGoogleEventBody,
  type GoogleCalendarEventResource,
  type GoogleEventsList,
} from "./map.ts";

const CAL = "/calendar/v3";

export class GoogleCalendarAdapter implements CalendarAdapter {
  readonly id = "google" as const;

  constructor(
    private readonly api: GoogleApiClient,
    private readonly calendarId = "primary",
  ) {}

  async listChanges(account: Account, cursor?: string): Promise<CalendarChangePage> {
    if (cursor) {
      try {
        return await this.listIncremental(account, cursor);
      } catch (err) {
        // 410 GONE → sync token expired; full resync
        const status = (err as { status?: number })?.status;
        if (status === 410) {
          return await this.listFull(account);
        }
        throw err;
      }
    }
    return this.listFull(account);
  }

  async createEvent(
    account: Account,
    e: NewEvent,
  ): Promise<{ id: string; iCalUID: string }> {
    const created = await this.api.request<GoogleCalendarEventResource>({
      method: "POST",
      path: `${CAL}/calendars/${encodeURIComponent(this.calendarId)}/events`,
      body: toGoogleEventBody(e),
    });
    const mapped = parseNormalizedEvent(mapGoogleCalendarEvent(account.id, created));
    return { id: mapped.sourceEventId, iCalUID: mapped.iCalUID };
  }

  /** Create with Microsoft link markers (spec §3.1 / §5). */
  async createLinkedEvent(
    account: Account,
    e: NewEvent,
    link: { sourceMsId: string; sourceMsICalUId: string },
  ): Promise<{ id: string; iCalUID: string }> {
    const body = toGoogleEventBody({
      ...e,
      extendedPrivate: {
        sourceMsId: link.sourceMsId,
        sourceMsICalUId: link.sourceMsICalUId,
      },
    });
    const created = await this.api.request<GoogleCalendarEventResource>({
      method: "POST",
      path: `${CAL}/calendars/${encodeURIComponent(this.calendarId)}/events`,
      body,
    });
    const mapped = parseNormalizedEvent(mapGoogleCalendarEvent(account.id, created));
    return { id: mapped.sourceEventId, iCalUID: mapped.iCalUID };
  }

  async updateEvent(
    account: Account,
    id: string,
    patch: Partial<NormalizedEvent>,
  ): Promise<void> {
    const existing = await this.api.request<GoogleCalendarEventResource>({
      path: `${CAL}/calendars/${encodeURIComponent(this.calendarId)}/events/${encodeURIComponent(id)}`,
    });
    const current = mapGoogleCalendarEvent(account.id, existing);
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
      method: "PUT",
      path: `${CAL}/calendars/${encodeURIComponent(this.calendarId)}/events/${encodeURIComponent(id)}`,
      body: toGoogleEventBody(merged),
    });
  }

  async cancelEvent(_account: Account, id: string): Promise<void> {
    // Soft-cancel so the app can keep a visible "cancelled" entry (spec §5).
    await this.api.request({
      method: "PATCH",
      path: `${CAL}/calendars/${encodeURIComponent(this.calendarId)}/events/${encodeURIComponent(id)}`,
      body: { status: "cancelled" },
    });
  }

  async freeBusy(accounts: Account[], range: TimeRange): Promise<BusyBlock[]> {
    const items = accounts.map((a) => ({ id: this.calendarId, accountId: a.id }));
    const res = await this.api.request<{
      calendars?: Record<string, { busy?: Array<{ start: string; end: string }> }>;
    }>({
      method: "POST",
      path: `${CAL}/freeBusy`,
      body: {
        timeMin: range.from,
        timeMax: range.to,
        items: items.map((i) => ({ id: i.id })),
      },
    });

    const out: BusyBlock[] = [];
    const accountId = accounts[0]?.id ?? "unknown";
    for (const blocks of Object.values(res.calendars ?? {})) {
      for (const b of blocks.busy ?? []) {
        out.push({ accountId, start: b.start, end: b.end });
      }
    }
    return out;
  }

  private async listIncremental(account: Account, syncToken: string): Promise<CalendarChangePage> {
    const page = await this.api.request<GoogleEventsList>({
      path: `${CAL}/calendars/${encodeURIComponent(this.calendarId)}/events`,
      query: { syncToken, singleEvents: true },
    });
    return this.pageToChange(account, page);
  }

  private async listFull(account: Account): Promise<CalendarChangePage> {
    const page = await this.api.request<GoogleEventsList>({
      path: `${CAL}/calendars/${encodeURIComponent(this.calendarId)}/events`,
      query: {
        singleEvents: true,
        maxResults: 250,
        // Full sync window: past 30d → next 180d is plenty for demo
        timeMin: new Date(Date.now() - 30 * 86400_000).toISOString(),
        timeMax: new Date(Date.now() + 180 * 86400_000).toISOString(),
      },
    });
    return this.pageToChange(account, page);
  }

  private pageToChange(account: Account, page: GoogleEventsList): CalendarChangePage {
    const events = [];
    const deleted: string[] = [];
    for (const item of page.items ?? []) {
      if (item.status === "cancelled") {
        deleted.push(item.id);
        continue;
      }
      events.push(parseNormalizedEvent(mapGoogleCalendarEvent(account.id, item)));
    }
    return {
      events,
      deleted,
      nextCursor: page.nextSyncToken ?? "",
    };
  }
}
