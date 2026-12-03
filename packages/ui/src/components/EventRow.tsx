import type { CalendarConflict, NormalizedEvent } from "@chief/core";
import type { ReactNode } from "react";
import {
  eventRangeMinutes,
  periodBounds,
  type MeetingPeriod,
} from "./MeetingTimeline.tsx";

export type ConflictRescheduleSave = {
  conflict: CalendarConflict;
  /** Event that should move to the new slot */
  moveEventId: string;
  start: string;
  end: string;
  shareWithSource: boolean;
};

function formatClock(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDayLabel(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function renderPeriodWhen(event: NormalizedEvent, period: MeetingPeriod): ReactNode {
  if (event.isAllDay) return "All day";
  const { startMin, endMin } = eventRangeMinutes(event);
  const bounds = periodBounds(period);
  // e.g. 17:30–18:30 → afternoon highlights 18:30; evening highlights 17:30
  const startOutside = Boolean(bounds && startMin < bounds.start);
  const endOutside = Boolean(bounds && endMin > bounds.end);

  return (
    <>
      <span className={startOutside ? "evt-when__edge is-outside" : undefined}>
        {formatClock(event.start)}
      </span>
      –
      <span className={endOutside ? "evt-when__edge is-outside" : undefined}>
        {formatClock(event.end)}
      </span>
    </>
  );
}

export function conflictPairKey(a: string, b: string): string {
  return [a, b].sort().join("|");
}

export function EventRow({
  event,
  conflicts,
  eventsById,
  justResolved = false,
  expanded = true,
  period = "all",
}: {
  event: NormalizedEvent;
  conflicts: CalendarConflict[];
  eventsById?: Record<string, NormalizedEvent>;
  /** Brief green flash after the athlete resolves this row's conflict. */
  justResolved?: boolean;
  /** Compact preview shows name + time until selected. */
  expanded?: boolean;
  /** Active day-part filter; out-of-window ends are highlighted. */
  period?: MeetingPeriod;
}) {
  const conflict = conflicts.find(
    (c) => c.eventIdA === event.sourceEventId || c.eventIdB === event.sourceEventId,
  );
  const otherId = conflict
    ? conflict.eventIdA === event.sourceEventId
      ? conflict.eventIdB
      : conflict.eventIdA
    : null;
  const other = otherId && eventsById ? eventsById[otherId] : undefined;

  const conflicted = Boolean(conflict);
  const className = [
    "evt-row",
    conflicted ? "is-conflict" : "",
    justResolved ? "is-just-resolved" : "",
    event.status === "cancelled" ? "is-cancelled" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const whenLabel = event.isAllDay
    ? `All day · ${formatDayLabel(event.start)}`
    : period === "all"
      ? `${formatClock(event.start)}–${formatClock(event.end)}`
      : renderPeriodWhen(event, period);

  const previewWhen = event.isAllDay
    ? "All day"
    : period === "all"
      ? `${formatClock(event.start)}–${formatClock(event.end)}`
      : renderPeriodWhen(event, period);

  return (
    <article
      className={`${className}${expanded ? " is-expanded" : " is-preview"}`}
      data-source={event.source}
      id={`meeting-${event.sourceEventId}`}
    >
      {!expanded ? (
        <div className="evt-body evt-body--preview">
          <div className="evt-top">
            <strong>{event.title}</strong>
            {conflicted && !justResolved && (
              <span className="evt-badge evt-badge--overlap evt-badge--inline">Overlap</span>
            )}
          </div>
          <p className="evt-when">{previewWhen}</p>
        </div>
      ) : (
        <>
          {(conflicted && !justResolved) || justResolved || event.status === "cancelled" ? (
            <div className="evt-flags">
              {justResolved && <span className="evt-badge evt-badge--ok">Resolved</span>}
              {conflicted && !justResolved && (
                <span className="evt-badge evt-badge--overlap">Overlap</span>
              )}
              {event.status === "cancelled" && (
                <span className="evt-badge is-cancelled">Cancelled</span>
              )}
            </div>
          ) : null}

          <div className="evt-body">
            <div className="evt-top">
              <strong>{event.title}</strong>
              <span className="evt-source">{event.source === "microsoft" ? "MS" : "G"}</span>
            </div>
            <p className="evt-when">
              {whenLabel}
              {!event.isAllDay ? ` · ${formatDayLabel(event.start)}` : ""}
            </p>
            {event.location && <p className="evt-loc">{event.location}</p>}

            {conflict && !justResolved && (
              <p className="evt-overlap">
                Overlaps{" "}
                {other ? (
                  <>
                    <strong>{other.title}</strong> · {formatClock(conflict.overlapStart)}–
                    {formatClock(conflict.overlapEnd)}
                  </>
                ) : (
                  <>
                    another meeting · {formatClock(conflict.overlapStart)}–
                    {formatClock(conflict.overlapEnd)}
                  </>
                )}
              </p>
            )}
          </div>
        </>
      )}
    </article>
  );
}
