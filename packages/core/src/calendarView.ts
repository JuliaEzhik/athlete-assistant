/**
 * Display-layer calendar helpers (section 8.1).
 * Does not write calendars — only shapes events for the unified UI grid.
 * Sync logic stays in calendarSync.ts.
 */

import type { EventLinkDoc } from "./model.ts";
import type { AdapterId, NormalizedEvent } from "./schemas.ts";
import { detectConflicts, type CalendarConflict } from "./calendarSync.ts";

export interface CalendarLinkRef {
  msEventId?: string;
  googleEventId?: string;
  iCalUID: string;
  syncState?: EventLinkDoc["syncState"];
  createdBy?: EventLinkDoc["createdBy"];
}

/** One row in the unified calendar UI (deduplicated). */
export interface UnifiedCalendarEvent {
  /** Stable UI id */
  id: string;
  title: string;
  start: string;
  end: string;
  timeZone: string;
  isAllDay: boolean;
  location?: string;
  onlineMeetingUrl?: string;
  status: NormalizedEvent["status"];
  /** Primary source shown in the UI (Google preferred when linked). */
  source: AdapterId;
  sourceEventId: string;
  iCalUID: string;
  /** All source event ids that this display row represents */
  linkedSourceEventIds: string[];
  conflict: boolean;
  conflictWithIds: string[];
  rescheduleNote?: string;
  cancelled: boolean;
}

export interface UnifyCalendarInput {
  googleEvents: NormalizedEvent[];
  microsoftEvents: NormalizedEvent[];
  /** Optional link table; when empty, dedupe by matching iCalUID across sources. */
  links?: CalendarLinkRef[];
}

function indexById(events: NormalizedEvent[]): Map<string, NormalizedEvent> {
  return new Map(events.map((e) => [e.sourceEventId, e]));
}

function buildImplicitLinks(
  googleEvents: NormalizedEvent[],
  microsoftEvents: NormalizedEvent[],
): CalendarLinkRef[] {
  const byUid = new Map<string, NormalizedEvent>();
  for (const g of googleEvents) {
    if (g.iCalUID) byUid.set(g.iCalUID, g);
  }
  const links: CalendarLinkRef[] = [];
  for (const m of microsoftEvents) {
    const g = m.iCalUID ? byUid.get(m.iCalUID) : undefined;
    if (g) {
      links.push({
        msEventId: m.sourceEventId,
        googleEventId: g.sourceEventId,
        iCalUID: m.iCalUID,
        createdBy: "manual",
        syncState: "linked",
      });
    }
  }
  return links;
}

/**
 * Merge Google + Microsoft into one display list.
 * Linked pairs appear once (prefer Google mirror). Unlinked events appear as themselves.
 */
export function unifyCalendarEvents(input: UnifyCalendarInput): UnifiedCalendarEvent[] {
  const { googleEvents, microsoftEvents } = input;
  const links =
    input.links && input.links.length > 0
      ? input.links
      : buildImplicitLinks(googleEvents, microsoftEvents);

  const gById = indexById(googleEvents);
  const mById = indexById(microsoftEvents);

  const consumedGoogle = new Set<string>();
  const consumedMs = new Set<string>();
  const unified: UnifiedCalendarEvent[] = [];

  for (const link of links) {
    const g = link.googleEventId ? gById.get(link.googleEventId) : undefined;
    const m = link.msEventId
      ? mById.get(link.msEventId) ??
        // recurring keys may be `id::originalStart`
        [...mById.values()].find((e) => link.msEventId?.startsWith(e.sourceEventId))
      : undefined;

    if (g) consumedGoogle.add(g.sourceEventId);
    if (m) consumedMs.add(m.sourceEventId);
    if (!g && !m) continue;

    const primary = g ?? m!;
    const linkedIds = [g?.sourceEventId, m?.sourceEventId].filter(Boolean) as string[];
    unified.push({
      id: `u_${link.iCalUID || primary.sourceEventId}`,
      title: primary.title,
      start: primary.start,
      end: primary.end,
      timeZone: primary.timeZone,
      isAllDay: primary.isAllDay,
      location: primary.location,
      onlineMeetingUrl: primary.onlineMeetingUrl,
      status: primary.status,
      source: g ? "google" : primary.source,
      sourceEventId: primary.sourceEventId,
      iCalUID: primary.iCalUID || link.iCalUID,
      linkedSourceEventIds: linkedIds,
      conflict: false,
      conflictWithIds: [],
      rescheduleNote: (primary as { rescheduleNote?: string }).rescheduleNote,
      cancelled: primary.status === "cancelled" || link.syncState === "cancelled",
    });
  }

  for (const g of googleEvents) {
    if (consumedGoogle.has(g.sourceEventId)) continue;
    unified.push(toUnified(g, [g.sourceEventId]));
  }
  for (const m of microsoftEvents) {
    if (consumedMs.has(m.sourceEventId)) continue;
    unified.push(toUnified(m, [m.sourceEventId]));
  }

  // Conflict detection on the raw union, then map onto unified rows
  const rawConflicts = detectConflicts([...googleEvents, ...microsoftEvents]);
  annotateConflicts(unified, rawConflicts);

  return unified.sort((a, b) => a.start.localeCompare(b.start));
}

function toUnified(e: NormalizedEvent, linkedIds: string[]): UnifiedCalendarEvent {
  return {
    id: `u_${e.source}_${e.sourceEventId}`,
    title: e.title,
    start: e.start,
    end: e.end,
    timeZone: e.timeZone,
    isAllDay: e.isAllDay,
    location: e.location,
    onlineMeetingUrl: e.onlineMeetingUrl,
    status: e.status,
    source: e.source,
    sourceEventId: e.sourceEventId,
    iCalUID: e.iCalUID,
    linkedSourceEventIds: linkedIds,
    conflict: false,
    conflictWithIds: [],
    rescheduleNote: (e as { rescheduleNote?: string }).rescheduleNote,
    cancelled: e.status === "cancelled",
  };
}

function annotateConflicts(unified: UnifiedCalendarEvent[], conflicts: CalendarConflict[]): void {
  for (const u of unified) {
    const hits = conflicts.filter(
      (c) =>
        u.linkedSourceEventIds.includes(c.eventIdA) ||
        u.linkedSourceEventIds.includes(c.eventIdB) ||
        u.sourceEventId === c.eventIdA ||
        u.sourceEventId === c.eventIdB,
    );
    if (hits.length === 0) continue;
    u.conflict = true;
    const others = new Set<string>();
    for (const h of hits) {
      if (!u.linkedSourceEventIds.includes(h.eventIdA) && h.eventIdA !== u.sourceEventId) {
        others.add(h.eventIdA);
      }
      if (!u.linkedSourceEventIds.includes(h.eventIdB) && h.eventIdB !== u.sourceEventId) {
        others.add(h.eventIdB);
      }
    }
    u.conflictWithIds = [...others];
  }
}

/** Map unified events → FullCalendar event input objects. */
export function toFullCalendarEvents(
  events: UnifiedCalendarEvent[],
  opts?: { showGoogle?: boolean; showMicrosoft?: boolean },
): Array<{
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  display?: "block" | "list-item" | "background" | "inverse-background" | "none";
  className: string;
  /** Accent for FullCalendar classic theme CSS vars. */
  color: string;
  contrastColor: string;
  extendedProps: UnifiedCalendarEvent;
}> {
  const showGoogle = opts?.showGoogle ?? true;
  const showMicrosoft = opts?.showMicrosoft ?? true;

  return events
    .filter((e) => {
      if (e.source === "google" || e.source === "ics-fallback") return showGoogle;
      if (e.source === "microsoft") return showMicrosoft;
      return true;
    })
    .map((e) => {
      const isMs = e.source === "microsoft";
      const classes = [`fc-source-${isMs ? "microsoft" : "google"}`];
      if (e.conflict) classes.push("fc-conflict");
      if (e.cancelled) classes.push("fc-cancelled");
      const title =
        e.cancelled && !e.title.toLowerCase().includes("cancel")
          ? `${e.title} (cancelled)`
          : e.rescheduleNote
            ? `${e.title} · ${e.rescheduleNote}`
            : e.title;
      return {
        id: e.id,
        title,
        start: e.start,
        end: e.end,
        allDay: e.isAllDay,
        className: classes.join(" "),
        /* Tenniseo coach-tint recipe: blue = Google, orange = Microsoft */
        color: isMs ? "#f97316" : "#3b82f6",
        contrastColor: isMs ? "#c2410c" : "#1d4ed8",
        extendedProps: e,
      };
    });
}
