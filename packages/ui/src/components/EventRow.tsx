import type { CalendarConflict, NormalizedEvent } from "@chief/core";

function formatRange(start: string, end: string, allDay: boolean): string {
  const s = new Date(start);
  const e = new Date(end);
  if (allDay) {
    return s.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  }
  return `${s.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })} – ${e.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
}

export function EventRow({
  event,
  conflicts,
}: {
  event: NormalizedEvent;
  conflicts: CalendarConflict[];
}) {
  const conflicted = conflicts.some(
    (c) => c.eventIdA === event.sourceEventId || c.eventIdB === event.sourceEventId,
  );
  return (
    <article
      className={`evt-row${conflicted ? " is-conflict" : ""}${event.status === "cancelled" ? " is-cancelled" : ""}`}
      data-source={event.source}
    >
      <div className="evt-dot" aria-hidden="true" />
      <div className="evt-body">
        <div className="evt-top">
          <strong>{event.title}</strong>
          <span className="evt-source">{event.source === "microsoft" ? "MS" : "G"}</span>
        </div>
        <p className="evt-when">{formatRange(event.start, event.end, event.isAllDay)}</p>
        {event.location && <p className="evt-loc">{event.location}</p>}
        {conflicted && <span className="evt-badge">Conflict</span>}
        {event.status === "cancelled" && <span className="evt-badge is-cancelled">Cancelled</span>}
      </div>
    </article>
  );
}
