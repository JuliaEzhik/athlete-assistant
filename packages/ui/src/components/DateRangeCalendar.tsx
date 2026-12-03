import { useMemo, useState } from "react";

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

function toDateInputValue(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseDateInput(value: string): Date {
  const d = new Date(`${value}T12:00:00`);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function addMonths(d: Date, delta: number): Date {
  return new Date(d.getFullYear(), d.getMonth() + delta, 1);
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function daysInMonthGrid(month: Date): Date[] {
  const first = startOfMonth(month);
  const mondayIndex = (first.getDay() + 6) % 7; // Mon=0
  const gridStart = new Date(first);
  gridStart.setDate(first.getDate() - mondayIndex);
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(gridStart);
    d.setDate(gridStart.getDate() + i);
    return d;
  });
}

function formatRangeLabel(from: string, to: string): string {
  const fmt = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  return `${fmt.format(parseDateInput(from))} – ${fmt.format(parseDateInput(to))}`;
}

export function DateRangeCalendar({
  from,
  to,
  onConfirm,
  onCancel,
}: {
  from: string;
  to: string;
  onConfirm: (next: { from: string; to: string }) => void;
  onCancel: () => void;
}) {
  const [draftFrom, setDraftFrom] = useState(from);
  const [draftTo, setDraftTo] = useState(to);
  const fromDate = parseDateInput(draftFrom);
  const toDate = parseDateInput(draftTo);
  const [viewMonth, setViewMonth] = useState(() => startOfMonth(toDate));
  const [picking, setPicking] = useState<"start" | "end">("start");
  const [hoverDay, setHoverDay] = useState<Date | null>(null);

  const days = useMemo(() => daysInMonthGrid(viewMonth), [viewMonth]);
  const today = useMemo(() => {
    const n = new Date();
    n.setHours(12, 0, 0, 0);
    return n;
  }, []);

  const previewEnd =
    picking === "end" && hoverDay
      ? hoverDay < fromDate
        ? fromDate
        : hoverDay
      : toDate;
  const previewStart =
    picking === "end" && hoverDay && hoverDay < fromDate ? hoverDay : fromDate;

  const monthLabel = new Intl.DateTimeFormat(undefined, {
    month: "long",
    year: "numeric",
  }).format(viewMonth);

  return (
    <div className="range-cal" role="group" aria-label="Choose date range">
      <div className="range-cal__summary">{formatRangeLabel(draftFrom, draftTo)}</div>

      <div className="range-cal__nav">
        <button
          type="button"
          className="range-cal__nav-btn"
          aria-label="Previous month"
          onClick={() => setViewMonth((m) => addMonths(m, -1))}
        >
          ‹
        </button>
        <strong>{monthLabel}</strong>
        <button
          type="button"
          className="range-cal__nav-btn"
          aria-label="Next month"
          onClick={() => setViewMonth((m) => addMonths(m, 1))}
        >
          ›
        </button>
      </div>

      <div className="range-cal__weekdays" aria-hidden="true">
        {WEEKDAYS.map((d) => (
          <span key={d}>{d}</span>
        ))}
      </div>

      <div className="range-cal__grid">
        {days.map((day) => {
          const key = toDateInputValue(day);
          const inMonth = day.getMonth() === viewMonth.getMonth();
          const isStart = sameDay(day, previewStart);
          const isEnd = sameDay(day, previewEnd);
          const inRange = day >= previewStart && day <= previewEnd;
          const isToday = sameDay(day, today);

          return (
            <button
              key={key}
              type="button"
              className={[
                "range-cal__day",
                inMonth ? "" : "is-outside",
                inRange ? "is-in-range" : "",
                isStart ? "is-start" : "",
                isEnd ? "is-end" : "",
                isToday ? "is-today" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              onMouseEnter={() => setHoverDay(day)}
              onMouseLeave={() => setHoverDay(null)}
              onFocus={() => setHoverDay(day)}
              onBlur={() => setHoverDay(null)}
              onClick={() => {
                if (picking === "start") {
                  const value = toDateInputValue(day);
                  setDraftFrom(value);
                  setDraftTo(value);
                  setPicking("end");
                  setViewMonth(startOfMonth(day));
                  return;
                }
                let nextFrom = fromDate;
                let nextTo = day;
                if (day < fromDate) {
                  nextFrom = day;
                  nextTo = fromDate;
                }
                setDraftFrom(toDateInputValue(nextFrom));
                setDraftTo(toDateInputValue(nextTo));
                setPicking("start");
                setHoverDay(null);
              }}
            >
              {day.getDate()}
            </button>
          );
        })}
      </div>

      <p className="range-cal__hint">
        {picking === "start" ? "Tap a start date" : "Tap an end date"}
      </p>

      <div className="range-cal__actions">
        <button type="button" className="range-cal__btn range-cal__btn--ghost" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="range-cal__btn range-cal__btn--confirm"
          onClick={() => onConfirm({ from: draftFrom, to: draftTo })}
        >
          Confirm
        </button>
      </div>
    </div>
  );
}
