import type {
  CalendarConflict,
  NormalizedEvent,
  UnifiedCalendarEvent,
} from "@chief/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { EventRow, type ConflictRescheduleSave } from "../EventRow.tsx";
import { MeetingEditSheet } from "../MeetingEditSheet.tsx";
import {
  eventOverlapsPeriod,
  MeetingTimeline,
  type MeetingPeriod,
} from "../MeetingTimeline.tsx";
import { SwipeableMeetingRow } from "../SwipeableMeetingRow.tsx";
import {
  DotAgendaCalendar,
  addDays,
  eventTouchesDay,
  formatDayHeading,
  isActiveCalendarEvent,
  rangeTitleFor,
  sameDay,
  shiftAnchor,
  startOfDay,
  startOfMonth,
  startOfWeek,
  type DotCalMode,
} from "./DotAgendaCalendar.tsx";

type CalMode = "day" | DotCalMode;

function defaultMode(hasConflicts: boolean): CalMode {
  if (hasConflicts) return "month";
  if (typeof window === "undefined") return "day";
  return window.matchMedia("(max-width: 700px)").matches ? "day" : "week";
}

function conflictTouchesDay(
  conflict: CalendarConflict,
  day: Date,
  eventsById: Record<string, NormalizedEvent>,
): boolean {
  const a = eventsById[conflict.eventIdA];
  const b = eventsById[conflict.eventIdB];
  if (!a || !b) return false;
  return eventTouchesDay(a, day) && eventTouchesDay(b, day);
}

function dayFromConflict(
  conflict: CalendarConflict,
  eventsById: Record<string, NormalizedEvent>,
): Date | null {
  const a = eventsById[conflict.eventIdA];
  if (a) return startOfDay(new Date(a.start));
  const b = eventsById[conflict.eventIdB];
  if (b) return startOfDay(new Date(b.start));
  const overlap = new Date(conflict.overlapStart);
  return Number.isNaN(overlap.getTime()) ? null : startOfDay(overlap);
}

export function UnifiedCalendar({
  events,
  normalizedEvents,
  conflicts,
  eventsById,
  justResolvedIds,
  onReschedule,
}: {
  events: UnifiedCalendarEvent[];
  normalizedEvents: NormalizedEvent[];
  conflicts: CalendarConflict[];
  eventsById: Record<string, NormalizedEvent>;
  justResolvedIds: Set<string>;
  onReschedule: (save: ConflictRescheduleSave) => void | Promise<void>;
}) {
  const [mode, setMode] = useState<CalMode>(() => defaultMode(conflicts.length > 0));
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()));
  const [selectedDay, setSelectedDay] = useState(() => startOfDay(new Date()));
  const [showGoogle, setShowGoogle] = useState(true);
  const [showMicrosoft, setShowMicrosoft] = useState(true);
  const [showOverlaps, setShowOverlaps] = useState(true);
  const [meetingPeriod, setMeetingPeriod] = useState<MeetingPeriod>("all");
  const [selectedMeetingId, setSelectedMeetingId] = useState<string | null>(null);
  const [editingMeetingId, setEditingMeetingId] = useState<string | null>(null);
  const [bootedConflicts, setBootedConflicts] = useState(false);

  const overlapEventIds = useMemo(() => {
    const ids = new Set<string>();
    for (const c of conflicts) {
      ids.add(c.eventIdA);
      ids.add(c.eventIdB);
    }
    return ids;
  }, [conflicts]);

  const visibleUnified = useMemo(() => {
    return events.filter((event) => {
      if (!isActiveCalendarEvent(event)) return false;
      if (event.source === "google" && !showGoogle) return false;
      if (event.source === "microsoft" && !showMicrosoft) return false;
      if (
        !showOverlaps &&
        (event.conflict ||
          overlapEventIds.has(event.sourceEventId) ||
          event.linkedSourceEventIds.some((id) => overlapEventIds.has(id)))
      ) {
        return false;
      }
      return true;
    });
  }, [events, overlapEventIds, showGoogle, showMicrosoft, showOverlaps]);

  const visibleNormalized = useMemo(() => {
    return normalizedEvents.filter((event) => {
      if (!isActiveCalendarEvent(event)) return false;
      if (event.source === "google" && !showGoogle) return false;
      if (event.source === "microsoft" && !showMicrosoft) return false;
      if (!showOverlaps && overlapEventIds.has(event.sourceEventId)) return false;
      return true;
    });
  }, [normalizedEvents, overlapEventIds, showGoogle, showMicrosoft, showOverlaps]);

  const conflictDays = useMemo(() => {
    if (!showOverlaps) return [];
    const days: Date[] = [];
    const seen = new Set<string>();
    const sorted = [...conflicts].sort(
      (a, b) => new Date(a.overlapStart).getTime() - new Date(b.overlapStart).getTime(),
    );
    for (const conflict of sorted) {
      const day = dayFromConflict(conflict, eventsById);
      if (!day) continue;
      if (!conflictTouchesDay(conflict, day, eventsById)) continue;
      const key = `${day.getFullYear()}-${day.getMonth()}-${day.getDate()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      days.push(day);
    }
    return days;
  }, [conflicts, eventsById, showOverlaps]);

  const selectedDayConflicts = useMemo(
    () =>
      showOverlaps
        ? conflicts.filter((c) => conflictTouchesDay(c, selectedDay, eventsById))
        : [],
    [conflicts, eventsById, selectedDay, showOverlaps],
  );

  const dayMeetings = useMemo(() => {
    return visibleNormalized
      .filter((event) => eventTouchesDay(event, selectedDay))
      .sort((a, b) => {
        if (a.isAllDay !== b.isAllDay) return a.isAllDay ? -1 : 1;
        return new Date(a.start).getTime() - new Date(b.start).getTime();
      });
  }, [visibleNormalized, selectedDay]);

  const filteredMeetings = useMemo(
    () => dayMeetings.filter((e) => eventOverlapsPeriod(e, meetingPeriod)),
    [dayMeetings, meetingPeriod],
  );

  const rangeTitle = useMemo(
    () => rangeTitleFor(mode, anchor, selectedDay),
    [mode, anchor, selectedDay],
  );

  const jumpToDay = useCallback((day: Date, nextMode: CalMode = "month") => {
    setMode(nextMode);
    setSelectedDay(day);
    setAnchor(nextMode === "week" ? startOfWeek(day) : nextMode === "month" ? startOfMonth(day) : day);
    setSelectedMeetingId(null);
    setEditingMeetingId(null);
    setMeetingPeriod("all");
  }, []);

  const showNextConflict = useCallback(() => {
    if (conflictDays.length === 0) return;
    const currentIdx = conflictDays.findIndex((d) => sameDay(d, selectedDay));
    const next = conflictDays[(currentIdx + 1) % conflictDays.length]!;
    jumpToDay(next, "month");
  }, [conflictDays, jumpToDay, selectedDay]);

  useEffect(() => {
    if (bootedConflicts || conflictDays.length === 0) return;
    const first = conflictDays[0]!;
    jumpToDay(first, "month");
    setBootedConflicts(true);
  }, [bootedConflicts, conflictDays, jumpToDay]);

  useEffect(() => {
    if (selectedDayConflicts.length === 0) return;
    const firstId =
      selectedDayConflicts[0]!.eventIdA &&
      dayMeetings.some((e) => e.sourceEventId === selectedDayConflicts[0]!.eventIdA)
        ? selectedDayConflicts[0]!.eventIdA
        : selectedDayConflicts[0]!.eventIdB;
    setSelectedMeetingId((prev) => {
      if (prev && selectedDayConflicts.some((c) => c.eventIdA === prev || c.eventIdB === prev)) {
        return prev;
      }
      return firstId;
    });
  }, [dayMeetings, selectedDayConflicts]);

  const go = useCallback(
    (action: "prev" | "next" | "today") => {
      setSelectedMeetingId(null);
      setEditingMeetingId(null);

      if (action === "today") {
        const today = startOfDay(new Date());
        setSelectedDay(today);
        setAnchor(mode === "month" ? startOfMonth(today) : mode === "week" ? startOfWeek(today) : today);
        return;
      }

      const direction = action === "next" ? 1 : -1;
      if (mode === "day") {
        const next = addDays(selectedDay, direction);
        setSelectedDay(next);
        setAnchor(next);
        return;
      }

      setAnchor((prev) => {
        const next = shiftAnchor(mode, prev, direction);
        setSelectedDay((current) => {
          if (mode === "week") {
            const weekStart = startOfWeek(next);
            const weekEnd = addDays(weekStart, 6);
            if (current.getTime() >= weekStart.getTime() && current.getTime() <= weekEnd.getTime()) {
              return current;
            }
            return weekStart;
          }
          const monthStart = startOfMonth(next);
          if (
            current.getMonth() === monthStart.getMonth() &&
            current.getFullYear() === monthStart.getFullYear()
          ) {
            return current;
          }
          return monthStart;
        });
        return next;
      });
    },
    [mode, selectedDay],
  );

  const changeMode = useCallback(
    (next: CalMode) => {
      setMode(next);
      setSelectedMeetingId(null);
      setEditingMeetingId(null);
      if (next === "week") setAnchor(startOfWeek(selectedDay));
      else if (next === "month") setAnchor(startOfMonth(selectedDay));
      else setAnchor(selectedDay);
    },
    [selectedDay],
  );

  const editEvent = editingMeetingId
    ? dayMeetings.find((e) => e.sourceEventId === editingMeetingId) ??
      eventsById[editingMeetingId] ??
      null
    : null;
  const editConflict = editEvent
    ? selectedDayConflicts.find(
        (c) =>
          c.eventIdA === editEvent.sourceEventId || c.eventIdB === editEvent.sourceEventId,
      ) ?? null
    : null;
  const otherId = editConflict
    ? editConflict.eventIdA === editEvent?.sourceEventId
      ? editConflict.eventIdB
      : editConflict.eventIdA
    : null;
  const other = otherId ? eventsById[otherId] : undefined;

  return (
    <div className={`ucal${mode === "day" ? " ucal--day" : " ucal--agenda"}`}>
      {conflictDays.length > 0 && (
        <button
          type="button"
          className="ucal-conflict-banner"
          onClick={showNextConflict}
        >
          <span className="ucal-conflict-banner__copy">
            <strong>
              {conflictDays.length} overlap day{conflictDays.length === 1 ? "" : "s"}
            </strong>
            <span>
              Orange days mark the clash — tap one, then swipe a meeting left to edit.
            </span>
          </span>
          <span className="ucal-conflict-banner__cta">Next overlap</span>
        </button>
      )}

      <div className="ucal-toolbar">
        <div className="ucal-nav">
          <button type="button" className="ucal-btn" onClick={() => go("today")}>
            Today
          </button>
          <button type="button" className="ucal-btn ucal-icon" aria-label="Previous" onClick={() => go("prev")}>
            ‹
          </button>
          <button type="button" className="ucal-btn ucal-icon" aria-label="Next" onClick={() => go("next")}>
            ›
          </button>
          <strong className="ucal-range">{rangeTitle}</strong>
        </div>
        <div className="ucal-views" role="tablist" aria-label="Calendar view">
          {(
            [
              ["day", "Day"],
              ["week", "Week"],
              ["month", "Month"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={mode === id}
              className={`ucal-btn${mode === id ? " is-active" : ""}`}
              onClick={() => changeMode(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="ucal-legend" role="group" aria-label="Calendars">
        <div className="inbox-filter__checks">
          <label className="inbox-filter__check" data-source="google">
            <input type="checkbox" checked={showGoogle} onChange={(e) => setShowGoogle(e.target.checked)} />
            <span className="inbox-filter__tick" aria-hidden="true" />
            <span>Google</span>
          </label>
          <label className="inbox-filter__check" data-source="microsoft">
            <input
              type="checkbox"
              checked={showMicrosoft}
              onChange={(e) => setShowMicrosoft(e.target.checked)}
            />
            <span className="inbox-filter__tick" aria-hidden="true" />
            <span>Microsoft</span>
          </label>
          <label
            className="inbox-filter__check"
            data-source="overlap"
            title={showOverlaps ? "Hide overlapping meetings" : "Show overlapping meetings"}
          >
            <input
              type="checkbox"
              checked={showOverlaps}
              onChange={(e) => {
                setShowOverlaps(e.target.checked);
                setSelectedMeetingId(null);
                setEditingMeetingId(null);
              }}
            />
            <span className="inbox-filter__tick" aria-hidden="true" />
            <span>Overlap</span>
          </label>
        </div>
      </div>

      <div className="ucal-surface">
        {mode !== "day" && (
          <DotAgendaCalendar
            mode={mode}
            anchor={anchor}
            selectedDay={selectedDay}
            events={visibleUnified}
            onSelectDay={(day) => {
              setSelectedDay(day);
              setSelectedMeetingId(null);
              setEditingMeetingId(null);
              if (mode === "month" && day.getMonth() !== anchor.getMonth()) {
                setAnchor(startOfMonth(day));
              }
            }}
          />
        )}

        <section className="ucal-agenda" aria-label={`Meetings on ${formatDayHeading(selectedDay)}`}>
          <header className="ucal-agenda__head">
            <div className="ucal-agenda__head-copy">
              <span className="ucal-agenda__eyebrow">On this day</span>
              <h2 className="ucal-agenda__title">{formatDayHeading(selectedDay)}</h2>
            </div>
            <span className="ucal-agenda__count">
              {selectedDayConflicts.length > 0
                ? `${selectedDayConflicts.length} overlap${selectedDayConflicts.length === 1 ? "" : "s"}`
                : dayMeetings.length === 0
                  ? "Free"
                  : `${dayMeetings.length} meeting${dayMeetings.length === 1 ? "" : "s"}`}
            </span>
          </header>

          {selectedDayConflicts.length > 0 && (
            <div className="ucal-agenda__conflict" role="status">
              Overlap on this day — tap a highlighted meeting, swipe left to edit the time.
            </div>
          )}

          {dayMeetings.length > 0 ? (
            <>
              <div className="meeting-filter" role="group" aria-label="Filter by time of day">
                <span className="meeting-filter__label">Filter</span>
                <div className="meeting-filter__track" role="tablist" aria-label="Time of day">
                  {(
                    [
                      { id: "all", label: "All day" },
                      { id: "morning", label: "Morning" },
                      { id: "afternoon", label: "Afternoon" },
                      { id: "evening", label: "Evening" },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      role="tab"
                      aria-selected={meetingPeriod === p.id}
                      className={`meeting-filter__chip${meetingPeriod === p.id ? " is-active" : ""}`}
                      onClick={() => {
                        setMeetingPeriod(p.id);
                        setSelectedMeetingId(null);
                        setEditingMeetingId(null);
                      }}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredMeetings.length > 0 ? (
                <MeetingTimeline
                  events={filteredMeetings}
                  conflicts={selectedDayConflicts}
                  period={meetingPeriod}
                  selectedId={selectedMeetingId}
                  onSelect={(id) => {
                    setSelectedMeetingId(id);
                    if (!id) setEditingMeetingId(null);
                  }}
                  renderCard={(e, selected) => {
                    const pair = selectedDayConflicts.find(
                      (c) => c.eventIdA === e.sourceEventId || c.eventIdB === e.sourceEventId,
                    );
                    const canEdit = Boolean(
                      selected && pair && !justResolvedIds.has(e.sourceEventId),
                    );
                    return (
                      <SwipeableMeetingRow
                        canEdit={canEdit}
                        playHint={canEdit}
                        onEdit={() => {
                          setSelectedMeetingId(e.sourceEventId);
                          setEditingMeetingId(e.sourceEventId);
                        }}
                      >
                        <EventRow
                          event={e}
                          conflicts={selectedDayConflicts}
                          eventsById={eventsById}
                          justResolved={justResolvedIds.has(e.sourceEventId)}
                          expanded={selected}
                          period={meetingPeriod}
                        />
                      </SwipeableMeetingRow>
                    );
                  }}
                />
              ) : (
                <p className="ucal-agenda__empty">
                  {meetingPeriod === "morning"
                    ? "Nothing before noon."
                    : meetingPeriod === "afternoon"
                      ? "Nothing between 12:00 and 18:00."
                      : meetingPeriod === "evening"
                        ? "Nothing after 18:00."
                        : "No meetings in this window."}
                </p>
              )}
            </>
          ) : (
            <p className="ucal-agenda__empty">
              {mode === "day"
                ? "Nothing on this day. Try another date with ‹ ›."
                : "Nothing on this day. Tap another date above."}
            </p>
          )}
        </section>
      </div>

      <MeetingEditSheet
        event={editEvent}
        conflict={editConflict}
        other={other}
        onClose={() => setEditingMeetingId(null)}
        onSave={async (save) => {
          await onReschedule(save);
          setEditingMeetingId(null);
        }}
      />
    </div>
  );
}
