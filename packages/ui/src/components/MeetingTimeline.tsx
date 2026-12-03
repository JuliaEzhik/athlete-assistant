import type { CalendarConflict, NormalizedEvent } from "@chief/core";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

const DAY_START_H = 7;
const DAY_END_H = 21;
const PX_PER_HOUR = 52;

export type MeetingPeriod = "all" | "morning" | "afternoon" | "evening";

/** Day-part seams — noon and 18:00 both split across adjacent filters. */
export const SEAM_NOON = 12 * 60;
export const SEAM_EVENING = 18 * 60;

/** Fixed filter windows used for overlap tests + clipped card times. */
export function periodBounds(period: MeetingPeriod): { start: number; end: number } | null {
  if (period === "morning") return { start: 0, end: SEAM_NOON };
  if (period === "afternoon") return { start: SEAM_NOON, end: SEAM_EVENING };
  if (period === "evening") return { start: SEAM_EVENING, end: 24 * 60 };
  return null;
}

export function minutesOfDay(iso: string): number {
  const d = new Date(iso);
  return d.getHours() * 60 + d.getMinutes();
}

/** Start/end minutes; overnight ends are extended past midnight. */
export function eventRangeMinutes(event: NormalizedEvent): { startMin: number; endMin: number } {
  const startMin = minutesOfDay(event.start);
  let endMin = minutesOfDay(event.end);
  const startMs = new Date(event.start).getTime();
  const endMs = new Date(event.end).getTime();
  if (endMs > startMs && endMin <= startMin) endMin += 24 * 60;
  return { startMin, endMin: Math.max(startMin + 1, endMin) };
}

/** True when an event overlaps the active filter window (all-day always overlaps). */
export function eventOverlapsPeriod(event: NormalizedEvent, period: MeetingPeriod): boolean {
  if (period === "all") return true;
  if (event.isAllDay) return true;
  const bounds = periodBounds(period);
  if (!bounds) return true;
  const { startMin, endMin } = eventRangeMinutes(event);
  // Half-open window: spills across noon or 18:00 appear in both adjacent filters.
  return endMin > bounds.start && startMin < bounds.end;
}

function periodWindow(
  period: MeetingPeriod,
  eventMin: number,
  eventMax: number,
): { start: number; end: number } {
  if (period === "morning") return { start: DAY_START_H * 60, end: SEAM_NOON };
  if (period === "afternoon") return { start: SEAM_NOON, end: SEAM_EVENING };
  if (period === "evening") {
    return {
      start: SEAM_EVENING,
      end: Math.max(DAY_END_H * 60, Math.ceil(eventMax / 60) * 60, 19 * 60),
    };
  }
  const baseStart = DAY_START_H * 60;
  const baseEnd = DAY_END_H * 60;
  return {
    start: Math.max(0, Math.min(baseStart, Math.floor(eventMin / 60) * 60)),
    end: Math.min(24 * 60, Math.max(baseEnd, Math.ceil(eventMax / 60) * 60)),
  };
}

const SLOT_COLORS = [
  { solid: "#5b7cfa", soft: "rgba(91, 124, 250, 0.18)" },
  { solid: "#e85a9b", soft: "rgba(232, 90, 155, 0.18)" },
  { solid: "#3d9b6e", soft: "rgba(61, 155, 110, 0.18)" },
  { solid: "#8f7ad6", soft: "rgba(143, 122, 214, 0.2)" },
  { solid: "#e8924a", soft: "rgba(232, 146, 74, 0.2)" },
  { solid: "#4aa3c7", soft: "rgba(74, 163, 199, 0.2)" },
];

function formatHour(h: number): string {
  return `${String(Math.floor(h)).padStart(2, "0")}:00`;
}

function formatClock(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

type Placed = {
  event: NormalizedEvent;
  startMin: number;
  endMin: number;
  lane: number;
  colorIndex: number;
  conflicted: boolean;
  allDay?: boolean;
};

function placeEvents(
  events: NormalizedEvent[],
  conflictIds: Set<string>,
  windowStart: number,
  windowEnd: number,
): Placed[] {
  const timed = events
    .filter((e) => !e.isAllDay && e.status !== "cancelled")
    .map((e) => {
      const { startMin: rawStart, endMin: rawEnd } = eventRangeMinutes(e);
      if (rawEnd <= windowStart || rawStart >= windowEnd) return null;
      const startMin = Math.max(windowStart, rawStart);
      const endMin = Math.max(startMin + 1, Math.min(windowEnd, rawEnd));
      return { event: e, startMin, endMin };
    })
    .filter((b): b is { event: NormalizedEvent; startMin: number; endMin: number } => b != null)
    .sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);

  const laneEnds: number[] = [];
  const out: Placed[] = [];

  timed.forEach((block, colorIndex) => {
    let lane = laneEnds.findIndex((end) => end <= block.startMin + 1);
    if (lane < 0) {
      lane = laneEnds.length;
      laneEnds.push(block.endMin);
    } else {
      laneEnds[lane] = block.endMin;
    }
    out.push({
      ...block,
      lane,
      colorIndex,
      conflicted: conflictIds.has(block.event.sourceEventId),
    });
  });

  return out;
}

type Link = { id: string; x1: number; y1: number; x2: number; y2: number; color: string };

export function MeetingTimeline({
  events,
  conflicts,
  period = "all",
  selectedId,
  onSelect,
  renderCard,
}: {
  events: NormalizedEvent[];
  conflicts: CalendarConflict[];
  period?: MeetingPeriod;
  selectedId: string | null;
  onSelect: (eventId: string | null) => void;
  renderCard: (event: NormalizedEvent, selected: boolean) => ReactNode;
}) {
  const boardRef = useRef<HTMLDivElement>(null);
  const segRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [links, setLinks] = useState<Link[]>([]);

  const conflictIds = useMemo(() => {
    const ids = new Set<string>();
    for (const c of conflicts) {
      ids.add(c.eventIdA);
      ids.add(c.eventIdB);
    }
    return ids;
  }, [conflicts]);

  const model = useMemo(() => {
    const timed = events.filter((e) => !e.isAllDay && e.status !== "cancelled");
    const allDay = events.filter((e) => e.isAllDay && e.status !== "cancelled");
    let eventMin = DAY_START_H * 60;
    let eventMax = DAY_END_H * 60;
    for (const e of timed) {
      const { startMin, endMin } = eventRangeMinutes(e);
      eventMin = Math.min(eventMin, startMin);
      eventMax = Math.max(eventMax, Math.min(24 * 60, endMin));
    }
    const { start: windowStart, end: windowEnd } = periodWindow(period, eventMin, eventMax);
    const hours: number[] = [];
    for (let h = windowStart / 60; h <= windowEnd / 60; h += 1) hours.push(h);
    const placed = placeEvents(timed, conflictIds, windowStart, windowEnd);
    const allDayPlaced: Placed[] = allDay.map((event, i) => ({
      event,
      startMin: windowStart,
      endMin: windowEnd,
      lane: i,
      colorIndex: i,
      conflicted: conflictIds.has(event.sourceEventId),
      allDay: true,
    }));
    const maxLane = placed.reduce((m, p) => Math.max(m, p.lane), 0);
    const timedList = [...placed].sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
    const list: Array<
      | { kind: "allday"; placed: Placed }
      | { kind: "timed"; placed: Placed }
    > = [
      ...allDayPlaced.map((p) => ({ kind: "allday" as const, placed: p })),
      ...timedList.map((p) => ({ kind: "timed" as const, placed: p })),
    ];
    return {
      windowStart,
      windowEnd,
      hours,
      placed,
      allDayPlaced,
      spineItems: [...allDayPlaced, ...placed],
      maxLane,
      list,
    };
  }, [conflictIds, events, period]);

  const span = Math.max(60, model.windowEnd - model.windowStart);
  const trackHeight = (span / 60) * PX_PER_HOUR;
  const hasSelection = Boolean(selectedId);
  const selectedAllDay = model.allDayPlaced.find((p) => p.event.sourceEventId === selectedId);
  const timedLaneOffset = model.allDayPlaced.length > 0 ? 10 : 0;
  const axisWidth = 34 + timedLaneOffset + (model.maxLane + 1) * 8;

  const yOf = (min: number) => ((min - model.windowStart) / span) * trackHeight;
  const hOf = (startMin: number, endMin: number) =>
    Math.max(12, ((endMin - startMin) / span) * trackHeight);

  const [heightTick, setHeightTick] = useState(0);
  const heightsRef = useRef<Record<string, number>>({});

  /** Place cards near their real clock time; pack tight using measured heights. */
  const cardLayout = useMemo(() => {
    const CARD_GAP = 8;
    const tops = new Map<string, number>();
    let cursor = 0;
    const topOf = (min: number) => ((min - model.windowStart) / span) * trackHeight;
    const heightOf = (id: string, allDay: boolean) => {
      const measured = heightsRef.current[id];
      if (measured) return measured;
      if (selectedId === id) return allDay ? 108 : 128;
      return allDay ? 54 : 56;
    };

    for (const p of model.allDayPlaced) {
      const id = p.event.sourceEventId;
      const h = heightOf(id, true);
      tops.set(id, cursor);
      cursor += h + CARD_GAP;
    }

    const timedFloor = cursor;
    let prevBottom = timedFloor;
    let prevEndMin = -Infinity;
    for (const p of [...model.placed].sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin)) {
      const id = p.event.sourceEventId;
      const ideal = Math.max(timedFloor, topOf(p.startMin));
      const h = heightOf(id, false);
      // Overlapping meetings pack tighter; separate slots keep the normal gap.
      const gap = prevEndMin === -Infinity ? 0 : p.startMin < prevEndMin ? 4 : CARD_GAP;
      const top = Math.max(ideal, prevBottom + gap);
      tops.set(id, top);
      prevBottom = top + h;
      prevEndMin = Math.max(prevEndMin, p.endMin);
    }

    return { tops, height: Math.max(trackHeight, prevBottom) };
    // heightTick forces recompute after DOM measure
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heightTick, model.allDayPlaced, model.placed, model.windowStart, selectedId, span, trackHeight]);

  const rootRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    let heightsChanged = false;
    const liveIds = new Set<string>();
    for (const p of model.spineItems) {
      const id = p.event.sourceEventId;
      liveIds.add(id);
      const card = cardRefs.current[id];
      if (!card) continue;
      const h = Math.round(card.getBoundingClientRect().height);
      if (Math.abs((heightsRef.current[id] ?? 0) - h) > 1) {
        heightsRef.current[id] = h;
        heightsChanged = true;
      }
    }
    for (const id of Object.keys(heightsRef.current)) {
      if (!liveIds.has(id)) {
        delete heightsRef.current[id];
        heightsChanged = true;
      }
    }
    if (heightsChanged) setHeightTick((n) => n + 1);

    const measureLinks = () => {
      const board = boardRef.current;
      if (!board) return;
      const boardBox = board.getBoundingClientRect();
      const next: Link[] = [];
      for (const p of model.spineItems) {
        const id = p.event.sourceEventId;
        const seg = segRefs.current[id];
        const card = cardRefs.current[id];
        if (!seg || !card) continue;
        const s = seg.getBoundingClientRect();
        const c = card.getBoundingClientRect();
        const color = SLOT_COLORS[p.colorIndex % SLOT_COLORS.length]!.solid;
        next.push({
          id,
          x1: c.left - boardBox.left,
          y1: c.top - boardBox.top + Math.min(28, c.height * 0.35),
          x2: s.left - boardBox.left + s.width / 2,
          y2: p.allDay
            ? s.top - boardBox.top + Math.min(36, s.height * 0.12)
            : s.top - boardBox.top + s.height / 2,
          color,
        });
      }
      setLinks(next);
    };

    measureLinks();
    const board = boardRef.current;
    if (!board) return;
    const ro = new ResizeObserver(() => {
      let changed = false;
      for (const p of model.spineItems) {
        const id = p.event.sourceEventId;
        const card = cardRefs.current[id];
        if (!card) continue;
        const h = Math.round(card.getBoundingClientRect().height);
        if (Math.abs((heightsRef.current[id] ?? 0) - h) > 1) {
          heightsRef.current[id] = h;
          changed = true;
        }
      }
      if (changed) setHeightTick((n) => n + 1);
      measureLinks();
    });
    ro.observe(board);
    for (const p of model.spineItems) {
      const card = cardRefs.current[p.event.sourceEventId];
      if (card) ro.observe(card);
    }
    window.addEventListener("resize", measureLinks);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measureLinks);
    };
  }, [cardLayout, model.spineItems, selectedId]);

  useEffect(() => {
    if (!selectedId) return;
    const onPointerDown = (e: PointerEvent) => {
      const root = rootRef.current;
      if (!root) return;
      const el =
        e.target instanceof Element ? e.target : (e.target as Node | null)?.parentElement;
      // Keep selection while the edit sheet (portaled) is open / interacted with.
      if (el?.closest(".meeting-edit-sheet-root, .deadline-sheet-root")) return;
      if (el && root.contains(el)) {
        if (el.closest(".meeting-tl__card, .meeting-tl__seg, .meeting-tl__chip, .swipe-row__chip")) {
          return;
        }
      }
      onSelect(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [selectedId, onSelect]);

  if (events.length === 0) return null;

  return (
    <div
      ref={rootRef}
      className={`meeting-tl${hasSelection ? " has-selection" : ""}`}
      aria-label="Today’s meetings on one shared timeline"
    >
      <div className="meeting-tl__board" ref={boardRef}>
        <div className="meeting-tl__axis" style={{ width: axisWidth }} aria-hidden="true">
          <div className="meeting-tl__axis-inner" style={{ height: trackHeight }}>
            <div className="meeting-tl__hours">
              {model.hours.map((h) => (
                <div key={h} className="meeting-tl__hour" style={{ top: yOf(h * 60) }}>
                  {formatHour(h)}
                </div>
              ))}
            </div>
            <div
              className={`meeting-tl__spine-wrap${selectedAllDay ? " has-all-day" : ""}`}
              style={
                selectedAllDay
                  ? ({
                      "--all-day-color":
                        SLOT_COLORS[selectedAllDay.colorIndex % SLOT_COLORS.length]!.solid,
                      "--all-day-soft":
                        SLOT_COLORS[selectedAllDay.colorIndex % SLOT_COLORS.length]!.soft,
                    } as CSSProperties)
                  : undefined
              }
            >
              <div className="meeting-tl__spine" />
              {selectedAllDay && <div className="meeting-tl__day-wash" aria-hidden="true" />}
              {model.hours.map((h) => (
                <div key={`tick-${h}`} className="meeting-tl__tick" style={{ top: yOf(h * 60) }} />
              ))}
              {model.spineItems.map((p) => {
                const id = p.event.sourceEventId;
                const selected = selectedId === id;
                const dimmed = hasSelection && !selected;
                const color = SLOT_COLORS[p.colorIndex % SLOT_COLORS.length]!;
                const top = yOf(p.startMin);
                const height = hOf(p.startMin, p.endMin);
                const x = p.allDay ? 2 + p.lane * 5 : 3 + timedLaneOffset + p.lane * 8;
                return (
                  <button
                    key={`seg-${p.event.source}-${id}`}
                    type="button"
                    ref={(el) => {
                      segRefs.current[id] = el;
                    }}
                    className={[
                      "meeting-tl__seg",
                      p.allDay ? "is-all-day" : "",
                      p.conflicted ? "is-conflict" : "",
                      selected ? "is-selected" : "",
                      dimmed ? "is-dimmed" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={{
                      top,
                      height,
                      left: x,
                      background: p.allDay
                        ? `linear-gradient(180deg, ${color.solid}, ${color.solid}cc)`
                        : color.solid,
                      boxShadow: selected
                        ? `0 0 0 4px ${color.soft}`
                        : `0 0 0 2px ${color.soft}`,
                    }}
                    title={
                      p.allDay
                        ? `${p.event.title} · All day`
                        : `${p.event.title} · ${formatClock(p.event.start)}–${formatClock(p.event.end)}`
                    }
                    aria-label={
                      p.allDay
                        ? `${p.event.title}, all day`
                        : `${p.event.title}, ${formatClock(p.event.start)} to ${formatClock(p.event.end)}`
                    }
                    aria-pressed={selected}
                    onClick={() => onSelect(selected ? null : id)}
                  />
                );
              })}
            </div>
          </div>
        </div>

        <svg className="meeting-tl__wires" aria-hidden="true">
          {links.map((l) => {
            const selected = selectedId === l.id;
            const dimmed = hasSelection && !selected;
            const midX = l.x1 - 18;
            const d = `M ${l.x1} ${l.y1} C ${midX} ${l.y1}, ${midX} ${l.y2}, ${l.x2} ${l.y2}`;
            return (
              <path
                key={l.id}
                d={d}
                className={`meeting-tl__wire${selected ? " is-selected" : ""}${dimmed ? " is-dimmed" : ""}`}
                stroke={l.color}
                fill="none"
              />
            );
          })}
        </svg>

        <ul className="meeting-tl__list" style={{ minHeight: cardLayout.height }}>
          {model.list.map((item) => {
            const event = item.placed.event;
            const id = event.sourceEventId;
            const selected = selectedId === id;
            const dimmed = hasSelection && !selected;
            const color = SLOT_COLORS[item.placed.colorIndex % SLOT_COLORS.length]!;
            const top = cardLayout.tops.get(id) ?? yOf(item.placed.startMin);
            return (
              <li
                key={`${event.source}-${id}`}
                className={[
                  "meeting-tl__item",
                  selected ? "is-selected" : "",
                  dimmed ? "is-dimmed" : "",
                  item.placed.conflicted ? "is-conflict" : "",
                  item.kind === "allday" ? "is-all-day" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                style={
                  {
                    top,
                    "--slot-color": color.solid,
                    "--slot-soft": color.soft,
                  } as CSSProperties
                }
              >
                <div
                  className="meeting-tl__card"
                  ref={(el) => {
                    cardRefs.current[id] = el;
                  }}
                  onClick={(e) => {
                    const t = e.target as HTMLElement;
                    if (t.closest("form, button, input, select, textarea, a")) return;
                    onSelect(selected ? null : id);
                  }}
                >
                  <span className="meeting-tl__swatch" aria-hidden="true" />
                  {renderCard(event, selected)}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
