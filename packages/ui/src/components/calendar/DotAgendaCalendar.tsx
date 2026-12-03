import type { UnifiedCalendarEvent } from "@chief/core";
import { useMemo } from "react";

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

export type DotCalMode = "week" | "month";

export function startOfDay(d: Date): Date {
  const next = new Date(d);
  next.setHours(12, 0, 0, 0);
  return next;
}

export function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function addDays(d: Date, delta: number): Date {
  const next = new Date(d);
  next.setDate(next.getDate() + delta);
  return startOfDay(next);
}

export function startOfWeek(d: Date): Date {
  const day = startOfDay(d);
  const mondayIndex = (day.getDay() + 6) % 7;
  return addDays(day, -mondayIndex);
}

export function startOfMonth(d: Date): Date {
  return startOfDay(new Date(d.getFullYear(), d.getMonth(), 1));
}

function daysInMonthGrid(month: Date): Date[] {
  const first = startOfMonth(month);
  const mondayIndex = (first.getDay() + 6) % 7;
  const gridStart = addDays(first, -mondayIndex);
  return Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
}

function dayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function eventTouchesDay(
  event: { start: string; end: string; isAllDay: boolean },
  day: Date,
): boolean {
  const start = new Date(event.start);
  const end = new Date(event.end);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return false;

  const dayStart = new Date(day);
  dayStart.setHours(0, 0, 0, 0);
  const dayEndExclusive = new Date(day);
  dayEndExclusive.setHours(24, 0, 0, 0);

  // All-day / multi-day ends are exclusive (an event ending at midnight does not own the next day).
  let rangeEnd = end.getTime();
  if (event.isAllDay) {
    rangeEnd = end.getTime();
  } else if (end.getTime() <= start.getTime()) {
    rangeEnd = start.getTime() + 1;
  }

  return start.getTime() < dayEndExclusive.getTime() && rangeEnd > dayStart.getTime();
}

/** Dots / day lists ignore cancelled items (same as Meetings timeline). */
export function isActiveCalendarEvent(event: {
  cancelled?: boolean;
  status?: string;
}): boolean {
  if (event.cancelled) return false;
  if (event.status === "cancelled") return false;
  return true;
}

function formatSelectedLabel(day: Date): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "short",
    day: "numeric",
  }).format(day);
}

type DayMeta = {
  count: number;
  hasGoogle: boolean;
  hasMicrosoft: boolean;
  hasConflict: boolean;
};

function buildDayMeta(events: UnifiedCalendarEvent[], days: Date[]): Map<string, DayMeta> {
  const map = new Map<string, DayMeta>();
  for (const day of days) {
    map.set(dayKey(day), {
      count: 0,
      hasGoogle: false,
      hasMicrosoft: false,
      hasConflict: false,
    });
  }
  for (const event of events) {
    if (!isActiveCalendarEvent(event)) continue;
    for (const day of days) {
      if (!eventTouchesDay(event, day)) continue;
      const key = dayKey(day);
      const meta = map.get(key);
      if (!meta) continue;
      meta.count += 1;
      if (event.source === "microsoft") meta.hasMicrosoft = true;
      else meta.hasGoogle = true;
      if (event.conflict) meta.hasConflict = true;
    }
  }
  return map;
}

/** Week / month day grid with source dots — agenda lives outside this card. */
export function DotAgendaCalendar({
  mode,
  anchor,
  selectedDay,
  events,
  onSelectDay,
}: {
  mode: DotCalMode;
  anchor: Date;
  selectedDay: Date;
  events: UnifiedCalendarEvent[];
  onSelectDay: (day: Date) => void;
}) {
  const today = useMemo(() => startOfDay(new Date()), []);

  const days = useMemo(() => {
    if (mode === "week") {
      const start = startOfWeek(anchor);
      return Array.from({ length: 7 }, (_, i) => addDays(start, i));
    }
    return daysInMonthGrid(anchor);
  }, [mode, anchor]);

  const metaByDay = useMemo(() => buildDayMeta(events, days), [events, days]);
  const month = anchor.getMonth();

  return (
    <div className={`ucal-dot ucal-dot--${mode}`}>
      <div className="ucal-dot__card">
        <div className="ucal-dot__weekdays" aria-hidden="true">
          {WEEKDAYS.map((label) => (
            <span key={label}>{label}</span>
          ))}
        </div>

        <div
          className="ucal-dot__grid"
          role="grid"
          aria-label={mode === "week" ? "Week calendar" : "Month calendar"}
        >
          {days.map((day) => {
            const key = dayKey(day);
            const meta = metaByDay.get(key) ?? {
              count: 0,
              hasGoogle: false,
              hasMicrosoft: false,
              hasConflict: false,
            };
            const isOutside = mode === "month" && day.getMonth() !== month;
            const isToday = sameDay(day, today);
            const isSelected = sameDay(day, selectedDay);
            const dots: Array<"google" | "microsoft" | "conflict"> = [];
            const markCount = Math.min(3, meta.count);
            for (let i = 0; i < markCount; i++) {
              if (meta.hasConflict && i === markCount - 1) {
                dots.push("conflict");
              } else if (meta.hasGoogle && meta.hasMicrosoft) {
                dots.push(i % 2 === 0 ? "google" : "microsoft");
              } else if (meta.hasMicrosoft) {
                dots.push("microsoft");
              } else {
                dots.push("google");
              }
            }

            return (
              <button
                key={key}
                type="button"
                role="gridcell"
                className={[
                  "ucal-dot__day",
                  isOutside ? "is-outside" : "",
                  isToday ? "is-today" : "",
                  isSelected ? "is-selected" : "",
                  meta.count > 0 ? "has-events" : "",
                  meta.hasConflict ? "has-conflict" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                aria-label={`${formatSelectedLabel(day)}${
                  meta.hasConflict
                    ? ", has overlap"
                    : meta.count
                      ? `, ${meta.count} events`
                      : ", no events"
                }`}
                aria-pressed={isSelected}
                onClick={() => onSelectDay(day)}
              >
                <span className="ucal-dot__num">{day.getDate()}</span>
                {meta.hasConflict ? (
                  <span className="ucal-dot__overlap" aria-hidden="true">
                    Overlap
                  </span>
                ) : (
                  <span className="ucal-dot__dots" aria-hidden="true">
                    {dots.slice(0, 3).map((tone, i) => (
                      <i key={`${tone}-${i}`} className={`ucal-dot__mark ucal-dot__mark--${tone}`} />
                    ))}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function shiftAnchor(mode: DotCalMode, anchor: Date, direction: -1 | 1): Date {
  if (mode === "week") return addDays(startOfWeek(anchor), direction * 7);
  return startOfMonth(new Date(anchor.getFullYear(), anchor.getMonth() + direction, 1));
}

export function rangeTitleFor(mode: DotCalMode | "day", anchor: Date, selectedDay: Date): string {
  if (mode === "day") {
    return new Intl.DateTimeFormat(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(selectedDay);
  }
  if (mode === "week") {
    const start = startOfWeek(anchor);
    const end = addDays(start, 6);
    const sameMonth = start.getMonth() === end.getMonth();
    const left = new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
    }).format(start);
    const right = new Intl.DateTimeFormat(undefined, {
      month: sameMonth ? undefined : "short",
      day: "numeric",
      year: "numeric",
    }).format(end);
    return `${left} – ${right}`;
  }
  return new Intl.DateTimeFormat(undefined, {
    month: "long",
    year: "numeric",
  }).format(anchor);
}

export function formatDayHeading(day: Date): string {
  return formatSelectedLabel(day);
}
