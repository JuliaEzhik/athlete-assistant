import { parseNormalizedEvent, type BusyBlock, type NewEvent, type NormalizedEvent, type TimeRange } from "@chief/core";
import type { Account, CalendarAdapter, CalendarChangePage } from "../types.ts";
import { extractIcsFromMime, icsToNormalizedEvents, parseIcs } from "./parse.ts";

/**
 * Fallback calendar adapter (spec §3.3).
 * Events are ingested from forwarded .ics / text/calendar payloads — no Microsoft login.
 */
export class IcsCalendarAdapter implements CalendarAdapter {
  readonly id = "ics-fallback" as const;

  /** In-memory store keyed by iCalUID (demo / until Firestore-backed ingest). */
  private readonly byUid = new Map<string, NormalizedEvent>();
  private version = 0;

  constructor(private readonly accountId = "acc_ics") {}

  /** Ingest a raw .ics or MIME message containing text/calendar. */
  ingest(rawOrMime: string, accountId = this.accountId): NormalizedEvent[] {
    const ics = extractIcsFromMime(rawOrMime) ?? rawOrMime;
    const parsed = parseIcs(ics);
    const out: NormalizedEvent[] = [];
    for (const item of parsed) {
      const event = parseNormalizedEvent({
        source: "ics-fallback",
        accountId,
        ...item.event,
        status: item.method === "CANCEL" ? "cancelled" : item.event.status,
      });
      this.byUid.set(event.iCalUID, event);
      out.push(event);
    }
    this.version += 1;
    return out;
  }

  async listChanges(account: Account, cursor?: string): Promise<CalendarChangePage> {
    const since = cursor ? Number(cursor) : 0;
    const events = [...this.byUid.values()]
      .filter((e) => e.accountId === account.id || account.id === this.accountId)
      .map((e) => parseNormalizedEvent(e));
    const deleted = events.filter((e) => e.status === "cancelled").map((e) => e.sourceEventId);
    // Always return current snapshot; cursor is a monotonic ingest version
    void since;
    return {
      events,
      deleted,
      nextCursor: String(this.version),
    };
  }

  async createEvent(
    account: Account,
    e: NewEvent,
  ): Promise<{ id: string; iCalUID: string }> {
    const event = parseNormalizedEvent({
      source: "ics-fallback",
      accountId: account.id,
      sourceEventId: e.iCalUID,
      ...e,
    });
    this.byUid.set(event.iCalUID, event);
    this.version += 1;
    return { id: event.sourceEventId, iCalUID: event.iCalUID };
  }

  async updateEvent(
    account: Account,
    id: string,
    patch: Partial<NormalizedEvent>,
  ): Promise<void> {
    const existing =
      this.byUid.get(id) ??
      [...this.byUid.values()].find((e) => e.sourceEventId === id || e.iCalUID === id);
    if (!existing) return;
    const merged = parseNormalizedEvent({
      ...existing,
      ...patch,
      source: "ics-fallback",
      accountId: account.id,
      sourceEventId: existing.sourceEventId,
      sequence: patch.sequence ?? existing.sequence + 1,
      lastModified: new Date().toISOString(),
    });
    this.byUid.set(merged.iCalUID, merged);
    this.version += 1;
  }

  async cancelEvent(_account: Account, id: string): Promise<void> {
    const existing =
      this.byUid.get(id) ??
      [...this.byUid.values()].find((e) => e.sourceEventId === id || e.iCalUID === id);
    if (!existing) return;
    this.byUid.set(existing.iCalUID, {
      ...existing,
      status: "cancelled",
      lastModified: new Date().toISOString(),
    });
    this.version += 1;
  }

  async freeBusy(accounts: Account[], range: TimeRange): Promise<BusyBlock[]> {
    const from = new Date(range.from).getTime();
    const to = new Date(range.to).getTime();
    const out: BusyBlock[] = [];
    for (const e of this.byUid.values()) {
      if (e.status === "cancelled") continue;
      if (!accounts.some((a) => a.id === e.accountId || a.id === this.accountId)) continue;
      const s = new Date(e.start).getTime();
      const en = new Date(e.end).getTime();
      if (en <= from || s >= to) continue;
      out.push({ accountId: e.accountId, start: e.start, end: e.end });
    }
    return out;
  }
}

export { icsToNormalizedEvents, parseIcs, extractIcsFromMime };
