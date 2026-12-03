import type { CalendarConflict, NormalizedEvent } from "@chief/core";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import type { ConflictRescheduleSave } from "./EventRow.tsx";

const DISMISS_PX = 110;

function formatClock(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function toLocalParts(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

function fromLocalParts(date: string, time: string): Date | null {
  if (!date || !time) return null;
  const [y, m, day] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  if (![y, m, day, hh, mm].every((n) => Number.isFinite(n))) return null;
  const at = new Date(y!, (m ?? 1) - 1, day ?? 1, hh ?? 0, mm ?? 0, 0, 0);
  return Number.isNaN(at.getTime()) ? null : at;
}

function sourceLabel(e: NormalizedEvent): string {
  return e.source === "microsoft" ? "Microsoft" : "Google";
}

export function MeetingEditSheet({
  event,
  conflict,
  other,
  onClose,
  onSave,
}: {
  event: NormalizedEvent | null;
  conflict: CalendarConflict | null;
  other?: NormalizedEvent;
  onClose: () => void;
  onSave: (save: ConflictRescheduleSave) => void | Promise<void>;
}) {
  const titleId = useId();
  const sheetRef = useRef<HTMLDivElement>(null);
  const dragStartY = useRef(0);
  const dragDy = useRef(0);
  const dragging = useRef(false);
  const [dragY, setDragY] = useState(0);
  const [closing, setClosing] = useState(false);

  const [moveId, setMoveId] = useState(event?.sourceEventId ?? "");
  const moveTarget =
    moveId === event?.sourceEventId
      ? event
      : moveId === other?.sourceEventId
        ? other
        : event;
  const durationMs = moveTarget
    ? Math.max(
        15 * 60_000,
        new Date(moveTarget.end).getTime() - new Date(moveTarget.start).getTime(),
      )
    : 60 * 60_000;

  const boot = toLocalParts(moveTarget?.start ?? new Date().toISOString());
  const [date, setDate] = useState(boot.date);
  const [startTime, setStartTime] = useState(boot.time);
  const endBoot = toLocalParts(moveTarget?.end ?? new Date().toISOString());
  const [endTime, setEndTime] = useState(endBoot.time);
  const [shareWithSource, setShareWithSource] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!event || !conflict) {
      setArmed(false);
      setDragY(0);
      setClosing(false);
      return;
    }
    setMoveId(event.sourceEventId);
    const s = toLocalParts(event.start);
    const e = toLocalParts(event.end);
    setDate(s.date);
    setStartTime(s.time);
    setEndTime(e.time);
    setShareWithSource(true);
    setError(null);
    setSaving(false);
    setDragY(0);
    setClosing(false);
    setArmed(false);
    const t = window.setTimeout(() => setArmed(true), 280);
    return () => window.clearTimeout(t);
  }, [event, conflict]);

  useEffect(() => {
    if (!moveTarget) return;
    const s = toLocalParts(moveTarget.start);
    const e = toLocalParts(moveTarget.end);
    setDate(s.date);
    setStartTime(s.time);
    setEndTime(e.time);
  }, [moveId, moveTarget]);

  useEffect(() => {
    if (!event) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [event, onClose]);

  const dismiss = () => {
    if (closing) return;
    setClosing(true);
    setDragY((y) => Math.max(y, 420));
    window.setTimeout(() => onClose(), 180);
  };

  const onDragPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || closing) return;
    // Only start dismiss drag from the grab zone (handle / header), not form fields.
    const t = e.target as HTMLElement;
    if (t.closest("form, input, select, textarea, button, a, label")) return;
    dragging.current = true;
    dragStartY.current = e.clientY;
    dragDy.current = 0;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const onDragPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    const raw = e.clientY - dragStartY.current;
    const next = Math.max(0, raw);
    dragDy.current = next;
    setDragY(next);
  };

  const onDragPointerUp = () => {
    if (!dragging.current) return;
    dragging.current = false;
    if (dragDy.current >= DISMISS_PX) {
      dismiss();
      return;
    }
    setDragY(0);
  };

  if (!event || !conflict || typeof document === "undefined") return null;

  const backdropOpacity = Math.max(0.12, 0.35 * (1 - Math.min(1, dragY / 280)));

  return createPortal(
    <div className="deadline-sheet-root meeting-edit-sheet-root" role="presentation">
      <button
        type="button"
        className="deadline-sheet-backdrop"
        aria-label="Close"
        style={{ opacity: backdropOpacity }}
        onClick={() => {
          if (armed && !closing) dismiss();
        }}
      />
      <div
        ref={sheetRef}
        className={`deadline-sheet meeting-edit-sheet${dragY > 0 || closing ? " is-dragging" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={{
          transform: `translate3d(0, ${dragY}px, 0)`,
          transition: dragging.current || closing ? undefined : "transform 220ms cubic-bezier(0.2, 0.9, 0.22, 1)",
        }}
        onPointerDown={onDragPointerDown}
        onPointerMove={onDragPointerMove}
        onPointerUp={onDragPointerUp}
        onPointerCancel={onDragPointerUp}
      >
        <div className="meeting-edit-sheet__grab">
          <div className="deadline-sheet-handle" aria-hidden="true" />
          <header className="deadline-sheet-head">
            <div>
              <p className="deadline-sheet-kicker">Edit meeting</p>
              <h2 id={titleId}>{event.title}</h2>
            </div>
            <button type="button" className="deadline-sheet-close" onClick={dismiss}>
              Close
            </button>
          </header>
        </div>

        <p className="deadline-sheet-sub">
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

        <form
          className="meeting-edit-sheet__form"
          onSubmit={(e) => {
            e.preventDefault();
            const startAt = fromLocalParts(date, startTime);
            let endAt = fromLocalParts(date, endTime);
            if (!startAt) {
              setError("Pick a valid date and start time");
              return;
            }
            if (!endAt || endAt.getTime() <= startAt.getTime()) {
              endAt = new Date(startAt.getTime() + durationMs);
            }
            setError(null);
            setSaving(true);
            void Promise.resolve(
              onSave({
                conflict,
                moveEventId: moveId,
                start: startAt.toISOString(),
                end: endAt.toISOString(),
                shareWithSource,
              }),
            ).finally(() => setSaving(false));
          }}
        >
          <label className="evt-resolve__field">
            <span>Move</span>
            <select
              value={moveId}
              onChange={(e) => setMoveId(e.target.value)}
              aria-label="Which appointment to move"
            >
              <option value={event.sourceEventId}>
                {event.title} ({sourceLabel(event)})
              </option>
              {other && (
                <option value={other.sourceEventId}>
                  {other.title} ({sourceLabel(other)})
                </option>
              )}
            </select>
          </label>

          <div className="evt-resolve__grid">
            <label className="evt-resolve__field">
              <span>Date</span>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
            </label>
            <label className="evt-resolve__field">
              <span>Start</span>
              <input
                type="time"
                value={startTime}
                onChange={(e) => {
                  setStartTime(e.target.value);
                  const nextStart = fromLocalParts(date, e.target.value);
                  if (nextStart) {
                    setEndTime(
                      toLocalParts(new Date(nextStart.getTime() + durationMs).toISOString()).time,
                    );
                  }
                }}
                required
              />
            </label>
            <label className="evt-resolve__field">
              <span>End</span>
              <input
                type="time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                required
              />
            </label>
          </div>

          <label className="evt-resolve__option evt-resolve__option--check">
            <input
              type="checkbox"
              checked={shareWithSource}
              onChange={(e) => setShareWithSource(e.target.checked)}
            />
            <span>Share new time with organizer / source</span>
          </label>

          <p className="evt-resolve__hint">
            Saves to Google Calendar when the event is Google. Microsoft federation: updates if
            writable, otherwise a reminder to fix the time there.
          </p>

          {error && (
            <p className="evt-resolve__error" role="alert">
              {error}
            </p>
          )}

          <div className="evt-resolve__actions">
            <button type="submit" className="evt-resolve__submit" disabled={saving}>
              {saving ? "Saving…" : "Save new time"}
            </button>
            <button type="button" className="evt-resolve__cancel" onClick={dismiss}>
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
