/**
 * Deterministic Microsoft → Google calendar sync (spec §5).
 * Pure functions — no LLM, no network. Adapters execute the returned ops.
 */

import type { EventLinkCreatedBy, EventLinkDoc } from "./model.ts";
import type { NormalizedEvent } from "./schemas.ts";

// —— Public types ——

export interface LinkedEvent extends NormalizedEvent {
  /** Firestore / in-memory id for the mirrored Google event when known */
  linkId?: string;
}

export interface SyncLink extends EventLinkDoc {
  id: string;
}

export interface CalendarSyncState {
  googleEvents: NormalizedEvent[];
  microsoftEvents: NormalizedEvent[];
  links: SyncLink[];
}

export type CalendarOp =
  | {
      type: "create_google_event";
      fromMsEventId: string;
      event: NormalizedEvent;
      extendedProperties: { sourceMsId: string; sourceMsICalUId: string };
    }
  | {
      type: "update_google_event";
      googleEventId: string;
      patch: Partial<NormalizedEvent>;
      rescheduleNote?: string;
    }
  | {
      type: "cancel_google_event";
      googleEventId: string;
    }
  | {
      type: "delete_google_event";
      googleEventId: string;
    }
  | {
      type: "upsert_link";
      link: SyncLink;
    }
  | {
      type: "flag_google_local_edit";
      googleEventId: string;
      msEventId: string;
      note: string;
    }
  | {
      type: "propose_create_google_event";
      fromMsEventId: string;
      event: NormalizedEvent;
      reason: "autoMirror_disabled";
    };

export interface CalendarConflict {
  eventIdA: string;
  eventIdB: string;
  sourceA: NormalizedEvent["source"];
  sourceB: NormalizedEvent["source"];
  overlapStart: string;
  overlapEnd: string;
}

export interface SyncOptions {
  /** Demo default: true — pure MS→Google copies run automatically */
  autoMirror: boolean;
  /** Default: cancel (keep visible cancelled entry) */
  cancelMode: "cancel" | "delete";
  /** Clock for link.updatedAt */
  now?: Date;
  /**
   * When simulating create, assign this Google id (tests).
   * Production adapters return the real id; tests pass a deterministic mapper.
   */
  allocateGoogleId?: (msEventId: string) => string;
}

export interface MsChange {
  /** Full event snapshot after the change; omit when deletedAtSource */
  event?: NormalizedEvent;
  deletedAtSource?: boolean;
  /**
   * Recurring instance key (RFC5545 RECURRENCE-ID / Graph originalStartTime).
   * Links are per instance when set.
   */
  originalStartTime?: string;
}

export interface SyncResult {
  state: CalendarSyncState;
  ops: CalendarOp[];
  conflicts: CalendarConflict[];
  applied: boolean;
}

const DEFAULT_OPTIONS: SyncOptions = {
  autoMirror: true,
  cancelMode: "cancel",
};

// —— Helpers ——

export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/** Token Jaccard ≥ 0.6 or exact normalized match. */
export function titlesSimilar(a: string, b: string): boolean {
  const na = normalizeTitle(a);
  const nb = normalizeTitle(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const ta = new Set(na.split(" "));
  const tb = new Set(nb.split(" "));
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const union = ta.size + tb.size - inter;
  return union > 0 && inter / union >= 0.6;
}

export function minutesBetween(aIso: string, bIso: string): number {
  return Math.abs(new Date(aIso).getTime() - new Date(bIso).getTime()) / 60_000;
}

export function timesWithinWindow(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
  minutes = 5,
): boolean {
  return minutesBetween(aStart, bStart) <= minutes && minutesBetween(aEnd, bEnd) <= minutes;
}

export function appliedHash(event: Pick<NormalizedEvent, "start" | "end" | "title" | "status" | "sequence" | "lastModified">): string {
  return [
    event.start,
    event.end,
    normalizeTitle(event.title),
    event.status,
    String(event.sequence),
    event.lastModified,
  ].join("|");
}

function linkLookupKey(msEventId: string, originalStartTime?: string): string {
  return originalStartTime ? `${msEventId}::${originalStartTime}` : msEventId;
}

export function findLink(
  links: SyncLink[],
  msEventId: string,
  iCalUID: string,
  originalStartTime?: string,
): SyncLink | undefined {
  const key = linkLookupKey(msEventId, originalStartTime);
  // Exact instance / event id first
  const byKey = links.find((l) => l.msEventId === key);
  if (byKey) return byKey;

  if (originalStartTime) {
    // Recurring instance: never fall back to bare series id or bare iCalUID
    // (those would collapse all instances onto one Google event).
    return undefined;
  }

  const byMs = links.find((l) => l.msEventId === msEventId);
  if (byMs) return byMs;
  return links.find((l) => l.iCalUID === iCalUID);
}

export function findGoogleDedupeCandidate(
  googleEvents: NormalizedEvent[],
  ms: NormalizedEvent,
  opts?: { originalStartTime?: string },
): NormalizedEvent | undefined {
  // Series iCalUID is shared across recurring instances — only use it for
  // non-recurring events, otherwise every instance would collapse onto the first.
  if (!opts?.originalStartTime) {
    const byUid = googleEvents.find(
      (g) => g.iCalUID === ms.iCalUID && g.status !== "cancelled",
    );
    if (byUid) return byUid;
  }

  return googleEvents.find(
    (g) =>
      g.status !== "cancelled" &&
      timesWithinWindow(g.start, g.end, ms.start, ms.end, 5) &&
      titlesSimilar(g.title, ms.title),
  );
}

function overlaps(a: NormalizedEvent, b: NormalizedEvent): boolean {
  if (a.status === "cancelled" || b.status === "cancelled") return false;
  // All-day markers are availability context, not hard bookings against timed slots.
  if (a.isAllDay || b.isAllDay) return false;
  const as = new Date(a.start).getTime();
  const ae = new Date(a.end).getTime();
  const bs = new Date(b.start).getTime();
  const be = new Date(b.end).getTime();
  return as < be && bs < ae;
}

function conflictPairKey(a: string, b: string): string {
  return [a, b].sort().join("|");
}

/** Pairwise conflicts across the unified calendar. Never auto-resolves. */
export function detectConflicts(events: NormalizedEvent[]): CalendarConflict[] {
  const active = events.filter((e) => e.status !== "cancelled");
  const twinsByUid = new Map<string, string[]>();
  for (const e of active) {
    if (!e.iCalUID) continue;
    const list = twinsByUid.get(e.iCalUID) ?? [];
    list.push(e.sourceEventId);
    twinsByUid.set(e.iCalUID, list);
  }

  const out: CalendarConflict[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i]!;
      const b = active[j]!;
      // Same mirrored pair (identical iCalUID across sources) is a link, not a conflict
      if (a.iCalUID && a.iCalUID === b.iCalUID) continue;
      if (!overlaps(a, b)) continue;

      // Collapse linked twins: Google camp vs training and Microsoft camp vs training → one conflict.
      const aIds = a.iCalUID ? (twinsByUid.get(a.iCalUID) ?? [a.sourceEventId]) : [a.sourceEventId];
      const bIds = b.iCalUID ? (twinsByUid.get(b.iCalUID) ?? [b.sourceEventId]) : [b.sourceEventId];
      let duplicate = false;
      for (const aId of aIds) {
        for (const bId of bIds) {
          if (seen.has(conflictPairKey(aId, bId))) {
            duplicate = true;
            break;
          }
        }
        if (duplicate) break;
      }
      if (duplicate) continue;

      const overlapStart = new Date(
        Math.max(new Date(a.start).getTime(), new Date(b.start).getTime()),
      ).toISOString();
      const overlapEnd = new Date(
        Math.min(new Date(a.end).getTime(), new Date(b.end).getTime()),
      ).toISOString();
      out.push({
        eventIdA: a.sourceEventId,
        eventIdB: b.sourceEventId,
        sourceA: a.source,
        sourceB: b.source,
        overlapStart,
        overlapEnd,
      });
      for (const aId of aIds) {
        for (const bId of bIds) {
          seen.add(conflictPairKey(aId, bId));
        }
      }
    }
  }
  return out;
}

function formatClock(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Europe/Berlin",
  });
}

export function rescheduleNote(fromStart: string, toStart: string): string {
  return `moved from ${formatClock(fromStart)} to ${formatClock(toStart)}`;
}

function upsertMsInState(state: CalendarSyncState, event: NormalizedEvent): CalendarSyncState {
  const others = state.microsoftEvents.filter((e) => e.sourceEventId !== event.sourceEventId);
  return { ...state, microsoftEvents: [...others, event] };
}

function removeMsFromState(state: CalendarSyncState, msEventId: string): CalendarSyncState {
  return {
    ...state,
    microsoftEvents: state.microsoftEvents.filter((e) => e.sourceEventId !== msEventId),
  };
}

function patchGoogle(
  state: CalendarSyncState,
  googleEventId: string,
  patch: Partial<NormalizedEvent>,
): CalendarSyncState {
  return {
    ...state,
    googleEvents: state.googleEvents.map((g) =>
      g.sourceEventId === googleEventId ? { ...g, ...patch } : g,
    ),
  };
}

function upsertLink(state: CalendarSyncState, link: SyncLink): CalendarSyncState {
  const others = state.links.filter((l) => l.id !== link.id);
  return { ...state, links: [...others, link] };
}

function makeLink(partial: Omit<SyncLink, "id"> & { id?: string }): SyncLink {
  return {
    id: partial.id ?? `link_${partial.msEventId ?? partial.iCalUID}`,
    ...partial,
  };
}

function googleMirrorFromMs(ms: NormalizedEvent, googleEventId: string): NormalizedEvent {
  return {
    ...ms,
    source: "google",
    accountId: "acc_google",
    sourceEventId: googleEventId,
  };
}

function attendeesOnlyChange(prev: SyncLink, next: NormalizedEvent): boolean {
  return (
    prev.lastStart === next.start &&
    prev.lastEnd === next.end &&
    normalizeTitle(prev.lastTitle) === normalizeTitle(next.title) &&
    prev.lastSequence === next.sequence
  );
}

function googleDivergedFromLink(google: NormalizedEvent, link: SyncLink): boolean {
  return (
    google.start !== link.lastStart ||
    google.end !== link.lastEnd ||
    normalizeTitle(google.title) !== normalizeTitle(link.lastTitle)
  );
}

// —— Core algorithm ——

/**
 * Apply one Microsoft delta change. Idempotent on (sourceEventId, sequence, lastModified).
 */
export function applyMicrosoftChange(
  state: CalendarSyncState,
  change: MsChange,
  options: Partial<SyncOptions> = {},
): SyncResult {
  const opts: SyncOptions = { ...DEFAULT_OPTIONS, ...options };
  const nowIso = (opts.now ?? new Date()).toISOString();
  const ops: CalendarOp[] = [];
  let next = state;
  let applied = false;

  // Deletion at source
  if (change.deletedAtSource || change.event?.status === "cancelled") {
    const msId = change.event?.sourceEventId;
    const iCalUID = change.event?.iCalUID ?? "";
    if (!msId && !change.deletedAtSource) {
      return finish(next, ops, false);
    }

    const event = change.event;
    const msEventId = event?.sourceEventId ?? change.event?.sourceEventId;
    // Prefer looking up by provided event
    const link = event
      ? findLink(next.links, event.sourceEventId, event.iCalUID, change.originalStartTime)
      : next.links.find((l) => l.msEventId === msEventId);

    if (event) next = upsertMsInState(next, { ...event, status: "cancelled" });
    else if (msEventId) next = removeMsFromState(next, msEventId);

    if (link?.googleEventId) {
      const hash = event ? appliedHash({ ...event, status: "cancelled" }) : `deleted:${link.msEventId}`;
      if (link.appliedHash === hash && link.syncState === "cancelled") {
        return finish(next, ops, false);
      }
      if (opts.cancelMode === "delete") {
        ops.push({ type: "delete_google_event", googleEventId: link.googleEventId });
        next = {
          ...next,
          googleEvents: next.googleEvents.filter((g) => g.sourceEventId !== link.googleEventId),
        };
      } else {
        ops.push({ type: "cancel_google_event", googleEventId: link.googleEventId });
        next = patchGoogle(next, link.googleEventId, { status: "cancelled" });
      }
      const updated = makeLink({
        ...link,
        syncState: "cancelled",
        lastSequence: event?.sequence ?? link.lastSequence,
        appliedHash: hash,
        updatedAt: nowIso,
      });
      ops.push({ type: "upsert_link", link: updated });
      next = upsertLink(next, updated);
      applied = true;
    }
    return finish(next, ops, applied);
  }

  const ms = change.event;
  if (!ms) return finish(next, ops, false);

  next = upsertMsInState(next, ms);
  const hash = appliedHash(ms);
  const existing = findLink(next.links, ms.sourceEventId, ms.iCalUID, change.originalStartTime);

  // Idempotent re-run
  if (existing?.appliedHash === hash) {
    return finish(next, ops, false);
  }

  // —— Existing link: reschedule / attendees-only / google local edit ——
  if (existing?.googleEventId) {
    const google = next.googleEvents.find((g) => g.sourceEventId === existing.googleEventId);

    // Revive a cancelled mirror when MS sends a confirmed event again (deleted-then-recreated)
    if (existing.syncState === "cancelled" && ms.status === "confirmed") {
      const patch: Partial<NormalizedEvent> = {
        title: ms.title,
        start: ms.start,
        end: ms.end,
        timeZone: ms.timeZone,
        location: ms.location,
        onlineMeetingUrl: ms.onlineMeetingUrl,
        status: "confirmed",
        sequence: ms.sequence,
        lastModified: ms.lastModified,
        isAllDay: ms.isAllDay,
        iCalUID: ms.iCalUID,
      };
      if (google) {
        ops.push({ type: "update_google_event", googleEventId: existing.googleEventId, patch });
        next = patchGoogle(next, existing.googleEventId, patch);
      } else {
        const mirrored = googleMirrorFromMs(ms, existing.googleEventId);
        ops.push({
          type: "create_google_event",
          fromMsEventId: ms.sourceEventId,
          event: mirrored,
          extendedProperties: { sourceMsId: ms.sourceEventId, sourceMsICalUId: ms.iCalUID },
        });
        next = { ...next, googleEvents: [...next.googleEvents, mirrored] };
      }
      const link = makeLink({
        ...existing,
        lastStart: ms.start,
        lastEnd: ms.end,
        lastTitle: ms.title,
        lastSequence: ms.sequence,
        syncState: "linked",
        appliedHash: hash,
        updatedAt: nowIso,
      });
      ops.push({ type: "upsert_link", link });
      next = upsertLink(next, link);
      applied = true;
      return finish(next, ops, applied);
    }

    if (google && existing.syncState !== "cancelled" && googleDivergedFromLink(google, existing)) {
      // Don't overwrite a hand-edited Google copy blindly
      const note = "Google event was edited locally; MS change not applied automatically";
      ops.push({
        type: "flag_google_local_edit",
        googleEventId: google.sourceEventId,
        msEventId: ms.sourceEventId,
        note,
      });
      const flagged = makeLink({
        ...existing,
        syncState: "conflict",
        appliedHash: existing.appliedHash, // keep old hash so MS retry can reconsider
        updatedAt: nowIso,
      });
      ops.push({ type: "upsert_link", link: flagged });
      next = upsertLink(next, flagged);
      applied = true;
      return finish(next, ops, applied);
    }

    if (attendeesOnlyChange(existing, ms)) {
      // Attendee-only: update hash, no Google time write
      const link = makeLink({
        ...existing,
        appliedHash: hash,
        lastSequence: ms.sequence,
        updatedAt: nowIso,
      });
      ops.push({ type: "upsert_link", link });
      next = upsertLink(next, link);
      applied = true;
      return finish(next, ops, applied);
    }

    const timeOrTitleChanged =
      existing.lastStart !== ms.start ||
      existing.lastEnd !== ms.end ||
      normalizeTitle(existing.lastTitle) !== normalizeTitle(ms.title);

    if (timeOrTitleChanged) {
      const note =
        existing.lastStart !== ms.start ? rescheduleNote(existing.lastStart, ms.start) : undefined;
      const patch: Partial<NormalizedEvent> = {
        title: ms.title,
        start: ms.start,
        end: ms.end,
        timeZone: ms.timeZone,
        location: ms.location,
        onlineMeetingUrl: ms.onlineMeetingUrl,
        status: ms.status,
        sequence: ms.sequence,
        lastModified: ms.lastModified,
        isAllDay: ms.isAllDay,
      };
      ops.push({
        type: "update_google_event",
        googleEventId: existing.googleEventId,
        patch,
        rescheduleNote: note,
      });
      next = patchGoogle(next, existing.googleEventId, patch);
      const link = makeLink({
        ...existing,
        lastStart: ms.start,
        lastEnd: ms.end,
        lastTitle: ms.title,
        lastSequence: ms.sequence,
        syncState: "linked",
        appliedHash: hash,
        updatedAt: nowIso,
      });
      ops.push({ type: "upsert_link", link });
      next = upsertLink(next, link);
      applied = true;
      return finish(next, ops, applied);
    }

    // Sequence/lastModified advanced without visible fields — still record hash
    const link = makeLink({
      ...existing,
      lastSequence: ms.sequence,
      appliedHash: hash,
      updatedAt: nowIso,
    });
    ops.push({ type: "upsert_link", link });
    next = upsertLink(next, link);
    applied = true;
    return finish(next, ops, applied);
  }

  // —— New event, no link: dedupe or create ——
  const dedupe = findGoogleDedupeCandidate(next.googleEvents, ms, {
    originalStartTime: change.originalStartTime,
  });
  if (dedupe) {
    const msKey = change.originalStartTime
      ? linkLookupKey(ms.sourceEventId, change.originalStartTime)
      : ms.sourceEventId;
    const link = makeLink({
      id: `link_${msKey.replace(/[:.]/g, "_")}`,
      msEventId: msKey,
      googleEventId: dedupe.sourceEventId,
      iCalUID: ms.iCalUID || dedupe.iCalUID,
      lastStart: ms.start,
      lastEnd: ms.end,
      lastTitle: ms.title,
      lastSequence: ms.sequence,
      syncState: "linked",
      createdBy: "manual" satisfies EventLinkCreatedBy,
      updatedAt: nowIso,
      appliedHash: hash,
    });
    ops.push({ type: "upsert_link", link });
    next = upsertLink(next, link);
    applied = true;
    return finish(next, ops, applied);
  }

  if (!opts.autoMirror) {
    ops.push({
      type: "propose_create_google_event",
      fromMsEventId: ms.sourceEventId,
      event: ms,
      reason: "autoMirror_disabled",
    });
    applied = true;
    return finish(next, ops, applied);
  }

  const msKey = change.originalStartTime
    ? linkLookupKey(ms.sourceEventId, change.originalStartTime)
    : ms.sourceEventId;
  const googleId = opts.allocateGoogleId?.(msKey) ?? `g_mirror_${msKey.replace(/[:.]/g, "_")}`;
  const mirrored = googleMirrorFromMs(ms, googleId);
  ops.push({
    type: "create_google_event",
    fromMsEventId: ms.sourceEventId,
    event: mirrored,
    extendedProperties: {
      sourceMsId: ms.sourceEventId,
      sourceMsICalUId: ms.iCalUID,
    },
  });
  next = { ...next, googleEvents: [...next.googleEvents, mirrored] };

  const link = makeLink({
    id: `link_${msKey.replace(/[:.]/g, "_")}`,
    msEventId: msKey,
    googleEventId: googleId,
    iCalUID: ms.iCalUID,
    lastStart: ms.start,
    lastEnd: ms.end,
    lastTitle: ms.title,
    lastSequence: ms.sequence,
    syncState: "linked",
    createdBy: "sync",
    updatedAt: nowIso,
    appliedHash: hash,
  });
  ops.push({ type: "upsert_link", link });
  next = upsertLink(next, link);
  applied = true;
  return finish(next, ops, applied);

  function finish(s: CalendarSyncState, o: CalendarOp[], didApply: boolean): SyncResult {
    const unified = [...s.googleEvents, ...s.microsoftEvents];
    return {
      state: s,
      ops: o,
      conflicts: detectConflicts(unified),
      applied: didApply,
    };
  }
}

/** Apply a batch of MS delta changes in order. */
export function syncMicrosoftDelta(
  state: CalendarSyncState,
  changes: MsChange[],
  options: Partial<SyncOptions> = {},
): SyncResult {
  let current = state;
  const ops: CalendarOp[] = [];
  let appliedAny = false;
  for (const change of changes) {
    const result = applyMicrosoftChange(current, change, options);
    current = result.state;
    ops.push(...result.ops);
    appliedAny = appliedAny || result.applied;
  }
  return {
    state: current,
    ops,
    conflicts: detectConflicts([...current.googleEvents, ...current.microsoftEvents]),
    applied: appliedAny,
  };
}

export function emptySyncState(): CalendarSyncState {
  return { googleEvents: [], microsoftEvents: [], links: [] };
}
