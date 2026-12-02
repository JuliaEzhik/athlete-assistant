import {
  buildMeetingBrief,
  toFullCalendarEvents,
  type MeetingBriefDoc,
  type NormalizedEvent,
  type NormalizedMessage,
  type UnifiedCalendarEvent,
} from "@chief/core";
import FullCalendar from "@fullcalendar/react";
import type { CalendarRef, DatesSetInfo, EventClickInfo } from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import interactionPlugin from "@fullcalendar/react/interaction";
import themePlugin from "@fullcalendar/react/themes/classic";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MeetingBriefPanel } from "../MeetingBriefPanel.tsx";
import { EventBottomSheet } from "./EventBottomSheet.tsx";

import "@fullcalendar/react/skeleton.css";
import "@fullcalendar/react/themes/classic/theme.css";

type CalView = "timeGridDay" | "timeGridWeek" | "dayGridMonth";

function defaultView(): CalView {
  if (typeof window === "undefined") return "timeGridDay";
  return window.matchMedia("(max-width: 700px)").matches ? "timeGridDay" : "timeGridWeek";
}

function titleForView(api: { view: { title: string } } | null): string {
  return api?.view.title ?? "";
}

function formatEventTime(start: Date | null, end: Date | null, allDay: boolean): string {
  if (allDay || !start) return "All day";
  const opts: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
  const from = start.toLocaleTimeString(undefined, opts);
  if (!end) return from;
  return `${from}–${end.toLocaleTimeString(undefined, opts)}`;
}

/** Tenniseo-style block: time · title · meta, with conflict warn. */
function renderEventContent(arg: {
  event: {
    title: string;
    start: Date | null;
    end: Date | null;
    allDay: boolean;
    extendedProps: Record<string, unknown>;
  };
  timeText: string;
  view: { type: string };
}) {
  const ext = arg.event.extendedProps as unknown as UnifiedCalendarEvent;
  const isMonth = arg.view.type === "dayGridMonth";
  const time = formatEventTime(arg.event.start, arg.event.end, arg.event.allDay);
  const meta = [ext.location, ext.onlineMeetingUrl ? "Online" : null].filter(Boolean).join(" · ");
  const source = ext.source === "microsoft" ? "microsoft" : "google";
  const className = [
    "ucal-evt",
    `ucal-evt--${source}`,
    ext.conflict ? "ucal-evt--conflict" : "",
    ext.cancelled ? "ucal-evt--cancelled" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={className}>
      {!isMonth && <span className="ucal-evt__time">{time}</span>}
      <span className="ucal-evt__title">{arg.event.title}</span>
      {!isMonth && meta ? <span className="ucal-evt__meta">{meta}</span> : null}
      {ext.conflict ? (
        <span className="ucal-evt__warn" title="Scheduling conflict" aria-label="Conflict">
          ⚠
        </span>
      ) : null}
    </div>
  );
}

export function UnifiedCalendar({
  events,
  eventsById = {},
  messages = [],
  bodies = {},
}: {
  events: UnifiedCalendarEvent[];
  eventsById?: Record<string, NormalizedEvent>;
  messages?: NormalizedMessage[];
  bodies?: Record<string, string>;
}) {
  const calRef = useRef<CalendarRef | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<CalView>(defaultView);
  const [rangeTitle, setRangeTitle] = useState("");
  const [showGoogle, setShowGoogle] = useState(true);
  const [showMicrosoft, setShowMicrosoft] = useState(true);
  const [selected, setSelected] = useState<UnifiedCalendarEvent | null>(null);
  const [brief, setBrief] = useState<{ doc: MeetingBriefDoc; title: string } | null>(null);

  const fcEvents = useMemo(
    () => toFullCalendarEvents(events, { showGoogle, showMicrosoft }),
    [events, showGoogle, showMicrosoft],
  );

  const go = useCallback((action: "prev" | "next" | "today") => {
    const api = calRef.current?.getApi();
    if (!api) return;
    if (action === "prev") api.prev();
    else if (action === "next") api.next();
    else api.today();
    setRangeTitle(titleForView(api));
  }, []);

  const changeView = useCallback((next: CalView) => {
    const api = calRef.current?.getApi();
    api?.changeView(next);
    setView(next);
    if (api) setRangeTitle(titleForView(api));
  }, []);

  const onDatesSet = useCallback((arg: DatesSetInfo) => {
    setRangeTitle(arg.view.title);
    const type = arg.view.type as CalView;
    if (type === "timeGridDay" || type === "timeGridWeek" || type === "dayGridMonth") {
      setView(type);
    }
  }, []);

  const onEventClick = useCallback((arg: EventClickInfo) => {
    const ext = arg.event.extendedProps as UnifiedCalendarEvent;
    setSelected(ext);
  }, []);

  useEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    let startX = 0;
    let startY = 0;
    let tracking = false;

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      tracking = true;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    };
    const onEnd = (e: TouchEvent) => {
      if (!tracking || e.changedTouches.length !== 1) return;
      tracking = false;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
      go(dx < 0 ? "next" : "prev");
    };

    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchend", onEnd, { passive: true });
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchend", onEnd);
    };
  }, [go]);

  return (
    <div className="ucal">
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
              ["timeGridDay", "Day"],
              ["timeGridWeek", "Week"],
              ["dayGridMonth", "Month"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={view === id}
              className={`ucal-btn${view === id ? " is-active" : ""}`}
              onClick={() => changeView(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="ucal-legend" role="group" aria-label="Calendars">
        <label className="ucal-toggle">
          <input type="checkbox" checked={showGoogle} onChange={(e) => setShowGoogle(e.target.checked)} />
          <span data-source="google">Google</span>
        </label>
        <label className="ucal-toggle">
          <input
            type="checkbox"
            checked={showMicrosoft}
            onChange={(e) => setShowMicrosoft(e.target.checked)}
          />
          <span data-source="microsoft">Microsoft</span>
        </label>
        <span className="ucal-legend-conflict">Conflict</span>
      </div>

      <div className="ucal-surface" ref={surfaceRef}>
        <FullCalendar
          ref={calRef}
          plugins={[themePlugin, dayGridPlugin, timeGridPlugin, interactionPlugin]}
          initialView={defaultView()}
          headerToolbar={false}
          height="auto"
          expandRows
          slotMinHeight={28}
          nowIndicator
          allDaySlot
          dayMaxEvents={3}
          moreLinkClick="day"
          weekends
          editable={false}
          selectable={false}
          events={fcEvents}
          eventContent={renderEventContent}
          eventClass={(arg) => {
            const ext = arg.event.extendedProps as UnifiedCalendarEvent;
            const parts = [`fc-source-${ext.source === "microsoft" ? "microsoft" : "google"}`];
            if (ext.conflict) parts.push("fc-conflict");
            if (ext.cancelled) parts.push("fc-cancelled");
            return parts.join(" ");
          }}
          dayHeaderClass={(arg) =>
            ["ucal-col-header", arg.isToday ? "ucal-col-header--today" : ""].filter(Boolean).join(" ")
          }
          dayCellClass={(arg) =>
            [
              "ucal-day-cell",
              arg.view.type === "dayGridMonth" ? "ucal-day-cell--month" : "",
              arg.isToday ? "ucal-day-cell--today" : "",
              arg.isOther ? "ucal-day-cell--other" : "",
            ]
              .filter(Boolean)
              .join(" ")
          }
          viewClass={(arg) => `ucal-view ucal-view--${arg.view.type}`}
          slotLaneClass={(arg) =>
            ["ucal-slot", arg.isMinor ? "ucal-slot--half" : "ucal-slot--hour"].join(" ")
          }
          eventDisplay="block"
          datesSet={onDatesSet}
          eventClick={onEventClick}
          dateClick={(arg) => {
            const api = calRef.current?.getApi();
            if (!api) return;
            api.changeView("timeGridDay", arg.date);
            setView("timeGridDay");
            setRangeTitle(titleForView(api));
          }}
        />
      </div>

      <EventBottomSheet
        event={selected}
        onClose={() => setSelected(null)}
        onMeetingBrief={(evt) => {
          const raw =
            eventsById[evt.sourceEventId] ??
            evt.linkedSourceEventIds.map((id) => eventsById[id]).find(Boolean);
          const eventForBrief = raw ?? {
            sourceEventId: evt.sourceEventId,
            title: evt.title,
            start: evt.start,
            end: evt.end,
            organizer: undefined,
            attendees: [] as string[],
            location: evt.location,
          };
          const doc = buildMeetingBrief({
            event: eventForBrief,
            messages: messages.map((message) => ({
              message,
              body: bodies[message.sourceMessageId],
              summary: message.snippet,
            })),
          });
          setBrief({ doc, title: evt.title });
          setSelected(null);
        }}
      />

      {brief && (
        <MeetingBriefPanel
          brief={brief.doc}
          eventTitle={brief.title}
          onClose={() => setBrief(null)}
          onGoalChange={(goal) =>
            setBrief((prev) => (prev ? { ...prev, doc: { ...prev.doc, goal } } : prev))
          }
        />
      )}
    </div>
  );
}
