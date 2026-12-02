import type { UnifiedCalendarEvent } from "@chief/core";
import { useEffect } from "react";

function formatRange(start: string, end: string, allDay: boolean): string {
  const s = new Date(start);
  const e = new Date(end);
  if (allDay) {
    return s.toLocaleDateString(undefined, {
      weekday: "long",
      month: "short",
      day: "numeric",
    });
  }
  return `${s.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })} – ${e.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
}

export function EventBottomSheet({
  event,
  onClose,
  onMeetingBrief,
}: {
  event: UnifiedCalendarEvent | null;
  onClose: () => void;
  onMeetingBrief: (event: UnifiedCalendarEvent) => void;
}) {
  useEffect(() => {
    if (!event) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [event, onClose]);

  if (!event) return null;

  const sourceLabel =
    event.source === "microsoft" ? "Microsoft / federation" : event.source === "google" ? "Google" : event.source;

  return (
    <div className="evt-sheet-root" role="presentation">
      <button type="button" className="evt-sheet-backdrop" aria-label="Close" onClick={onClose} />
      <div className="evt-sheet" role="dialog" aria-modal="true" aria-label={event.title}>
        <div className="evt-sheet-handle" aria-hidden="true" />
        <header className="evt-sheet-head">
          <h2>{event.title}</h2>
          <button type="button" className="evt-sheet-close" onClick={onClose}>
            Close
          </button>
        </header>

        <p className="evt-sheet-when">{formatRange(event.start, event.end, event.isAllDay)}</p>
        {event.location && <p className="evt-sheet-meta">📍 {event.location}</p>}
        {event.onlineMeetingUrl && (
          <p className="evt-sheet-meta">
            <a href={event.onlineMeetingUrl} target="_blank" rel="noreferrer">
              Join meeting
            </a>
          </p>
        )}

        <div className="evt-sheet-chips">
          <span className="msg-chip" data-source={event.source}>
            {sourceLabel}
          </span>
          {event.conflict && (
            <span className="msg-chip" data-tone="warn">
              Conflict
            </span>
          )}
          {event.cancelled && (
            <span className="msg-chip" data-tone="jury">
              Cancelled
            </span>
          )}
        </div>

        {event.rescheduleNote && <p className="evt-sheet-note">Rescheduled: {event.rescheduleNote}</p>}
        {event.conflict && event.conflictWithIds.length > 0 && (
          <p className="evt-sheet-note">
            Overlaps with: {event.conflictWithIds.slice(0, 3).join(", ")}
            {event.conflictWithIds.length > 3 ? "…" : ""}
          </p>
        )}

        <button type="button" className="evt-sheet-cta" onClick={() => onMeetingBrief(event)}>
          Meeting brief
        </button>
      </div>
    </div>
  );
}
