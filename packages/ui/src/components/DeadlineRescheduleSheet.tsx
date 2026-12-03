import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";

export interface DeadlineItem {
  key: string;
  when: string;
  title: string;
  /** Epoch ms used for earliest/latest ordering. */
  sortAt: number;
}

function toLocalInputValue(d: Date): { date: string; time: string } {
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

function fromLocalInputs(date: string, time: string): Date | null {
  if (!date || !time) return null;
  const [y, m, day] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  if (![y, m, day, hh, mm].every((n) => Number.isFinite(n))) return null;
  const at = new Date(y!, (m ?? 1) - 1, day ?? 1, hh ?? 9, mm ?? 0, 0, 0);
  return Number.isNaN(at.getTime()) ? null : at;
}

function formatReminderLabel(d: Date): string {
  return d.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const QUICK: { id: string; label: string; offsetMs: number }[] = [
  { id: "1h", label: "In 1 hour", offsetMs: 60 * 60_000 },
  { id: "3h", label: "In 3 hours", offsetMs: 3 * 60 * 60_000 },
  { id: "tm", label: "Tomorrow 9:00", offsetMs: -1 },
];

function tomorrowNine(): Date {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d;
}

export function DeadlineRescheduleSheet({
  item,
  onClose,
  onConfirm,
}: {
  item: DeadlineItem | null;
  onClose: () => void;
  onConfirm: (whenIso: string, label: string) => void;
}) {
  const titleId = useId();
  const boot = toLocalInputValue(new Date(Date.now() + 60 * 60_000));
  const [date, setDate] = useState(boot.date);
  const [time, setTime] = useState(boot.time);
  const [pickedQuick, setPickedQuick] = useState<string | null>("1h");
  const [error, setError] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!item) {
      setArmed(false);
      return;
    }
    const next = toLocalInputValue(new Date(Date.now() + 60 * 60_000));
    setDate(next.date);
    setTime(next.time);
    setPickedQuick("1h");
    setError(null);
    setArmed(false);
    const t = window.setTimeout(() => setArmed(true), 320);
    return () => window.clearTimeout(t);
  }, [item]);

  useEffect(() => {
    if (!item) return;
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
  }, [item, onClose]);

  if (!item || typeof document === "undefined") return null;

  function applyQuick(id: string) {
    setPickedQuick(id);
    setError(null);
    const q = QUICK.find((x) => x.id === id);
    if (!q) return;
    const at = q.offsetMs < 0 ? tomorrowNine() : new Date(Date.now() + q.offsetMs);
    const next = toLocalInputValue(at);
    setDate(next.date);
    setTime(next.time);
  }

  function confirm() {
    const at = fromLocalInputs(date, time);
    if (!at) {
      setError("Pick a valid date and time.");
      return;
    }
    if (at.getTime() < Date.now() - 30_000) {
      setError("Choose a time in the future.");
      return;
    }
    onConfirm(at.toISOString(), formatReminderLabel(at));
  }

  return createPortal(
    <div className="deadline-sheet-root" role="presentation">
      <button
        type="button"
        className="deadline-sheet-backdrop"
        aria-label="Close"
        onClick={() => {
          if (armed) onClose();
        }}
      />
      <div
        className="deadline-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="deadline-sheet-handle" aria-hidden="true" />
        <header className="deadline-sheet-head">
          <div>
            <p className="deadline-sheet-kicker">Reschedule reminder</p>
            <h2 id={titleId}>{item.title}</h2>
          </div>
          <button type="button" className="deadline-sheet-close" onClick={onClose}>
            Close
          </button>
        </header>

        <p className="deadline-sheet-sub">Was due: {item.when}</p>

        <p className="auth-demo-label">Quick options</p>
        <div className="deadline-sheet-quicks">
          {QUICK.map((q) => (
            <button
              key={q.id}
              type="button"
              className={`deadline-sheet-quick${pickedQuick === q.id ? " is-selected" : ""}`}
              onClick={() => applyQuick(q.id)}
            >
              {q.label}
            </button>
          ))}
        </div>

        <p className="auth-demo-label">Or pick date & time</p>
        <div className="deadline-sheet-fields">
          <label className="auth-field">
            Date
            <input
              type="date"
              value={date}
              onChange={(e) => {
                setPickedQuick(null);
                setError(null);
                setDate(e.target.value);
              }}
            />
          </label>
          <label className="auth-field">
            Time
            <input
              type="time"
              value={time}
              onChange={(e) => {
                setPickedQuick(null);
                setError(null);
                setTime(e.target.value);
              }}
            />
          </label>
        </div>

        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}

        <button type="button" className="auth-btn auth-btn--primary" onClick={confirm}>
          Set reminder
        </button>
      </div>
    </div>,
    document.body,
  );
}
