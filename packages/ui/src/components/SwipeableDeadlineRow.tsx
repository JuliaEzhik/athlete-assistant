import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";

const ACTION = 68;
const OPEN = ACTION * 3; // pin · reschedule · delete
const COMMIT = ACTION * 0.55;
const HINT_KEY = "chief.deadlines.swipeHintSeen";

function hintAlreadySeen(): boolean {
  try {
    return localStorage.getItem(HINT_KEY) === "1";
  } catch {
    return true;
  }
}

function markHintSeen() {
  try {
    localStorage.setItem(HINT_KEY, "1");
  } catch {
    /* ignore */
  }
}

/** Soft rubber-band past the open width (Telegram-like resistance). */
function resist(dx: number): number {
  if (dx > 0) return Math.min(dx * 0.22, 18);
  const abs = -dx;
  if (abs <= OPEN) return dx;
  const over = abs - OPEN;
  return -(OPEN + over * 0.22);
}

export function SwipeableDeadlineRow({
  children,
  pinned = false,
  onPin,
  onDelete,
  onReschedule,
  playHint = false,
}: {
  children: ReactNode;
  pinned?: boolean;
  onPin: () => void;
  onDelete: () => void;
  onReschedule: () => void;
  /** Once: demo swipe left → actions, then close (first unpinned row). */
  playHint?: boolean;
}) {
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [hinting, setHinting] = useState(false);
  const startX = useRef(0);
  const startY = useRef(0);
  const baseDx = useRef(0);
  const locked = useRef<"h" | "v" | null>(null);
  const dxRef = useRef(0);
  const active = useRef(false);
  const hintCancelled = useRef(false);

  const settle = useCallback((next: number) => {
    dxRef.current = next;
    baseDx.current = next;
    setDx(next);
  }, []);

  const close = useCallback(() => settle(0), [settle]);

  const endDrag = useCallback(() => {
    if (!active.current) return;
    active.current = false;
    setDragging(false);
    const x = dxRef.current;
    if (x <= -COMMIT) {
      settle(-OPEN);
      return;
    }
    settle(0);
  }, [settle]);

  useEffect(() => {
    if (!playHint || hintAlreadySeen()) return;
    if (
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      markHintSeen();
      return;
    }

    hintCancelled.current = false;
    setHinting(true);
    const openT = window.setTimeout(() => {
      if (hintCancelled.current) return;
      settle(-OPEN);
    }, 700);
    const closeT = window.setTimeout(() => {
      if (hintCancelled.current) return;
      settle(0);
    }, 2400);
    const doneT = window.setTimeout(() => {
      if (hintCancelled.current) return;
      setHinting(false);
      markHintSeen();
    }, 2900);

    return () => {
      hintCancelled.current = true;
      window.clearTimeout(openT);
      window.clearTimeout(closeT);
      window.clearTimeout(doneT);
      setHinting(false);
    };
  }, [playHint, settle]);

  const cancelHint = () => {
    if (!hinting && !playHint) return;
    hintCancelled.current = true;
    setHinting(false);
    markHintSeen();
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    cancelHint();
    active.current = true;
    startX.current = e.clientX;
    startY.current = e.clientY;
    locked.current = null;
    setDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!active.current) return;
    const rawX = e.clientX - startX.current + baseDx.current;
    const rawY = e.clientY - startY.current;
    if (!locked.current) {
      if (Math.abs(e.clientX - startX.current) < 8 && Math.abs(rawY) < 8) return;
      locked.current =
        Math.abs(e.clientX - startX.current) > Math.abs(rawY) ? "h" : "v";
      if (locked.current === "v") {
        active.current = false;
        setDragging(false);
        return;
      }
    }
    if (locked.current !== "h") return;
    e.preventDefault();
    const next = resist(rawX);
    dxRef.current = next;
    setDx(next);
  };

  const progress = Math.min(1, Math.max(0, -dx / OPEN));
  const open = progress > 0.08;
  const actionScale = 0.72 + progress * 0.28;
  const actionOpacity = Math.min(1, progress * 1.35);

  return (
    <div
      className={`swipe-row${open || dragging || hinting ? " is-open" : ""}${hinting ? " is-hinting" : ""}${pinned ? " is-pinned" : ""}`}
    >
      <div
        className="swipe-row__rail"
        aria-hidden={!open}
        style={{ opacity: actionOpacity }}
      >
        <button
          type="button"
          className="swipe-row__chip swipe-row__chip--pin"
          aria-label={pinned ? "Unpin deadline" : "Pin deadline"}
          tabIndex={open && !hinting ? 0 : -1}
          disabled={hinting}
          style={{ transform: `scale(${actionScale})` }}
          onClick={(e) => {
            e.stopPropagation();
            close();
            onPin();
          }}
        >
          <span className="swipe-row__glyph">{pinned ? "Unpin" : "Pin"}</span>
        </button>
        <button
          type="button"
          className="swipe-row__chip swipe-row__chip--reschedule"
          aria-label="Reschedule deadline"
          tabIndex={open && !hinting ? 0 : -1}
          disabled={hinting}
          style={{ transform: `scale(${actionScale})` }}
          onClick={(e) => {
            e.stopPropagation();
            close();
            window.setTimeout(() => onReschedule(), 0);
          }}
        >
          <span className="swipe-row__glyph">Later</span>
        </button>
        <button
          type="button"
          className="swipe-row__chip swipe-row__chip--delete"
          aria-label="Delete deadline"
          tabIndex={open && !hinting ? 0 : -1}
          disabled={hinting}
          style={{ transform: `scale(${actionScale})` }}
          onClick={(e) => {
            e.stopPropagation();
            close();
            onDelete();
          }}
        >
          <span className="swipe-row__glyph">Delete</span>
        </button>
      </div>
      <div
        className={`swipe-row__front${dragging ? " is-dragging" : ""}`}
        style={{ transform: `translate3d(${dx}px, 0, 0)` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        {children}
      </div>
    </div>
  );
}
