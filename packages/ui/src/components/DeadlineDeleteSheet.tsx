import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import type { DeadlineItem } from "./DeadlineRescheduleSheet.tsx";

export function DeadlineDeleteSheet({
  item,
  onClose,
  onRemove,
  onRemindLater,
}: {
  item: DeadlineItem | null;
  onClose: () => void;
  onRemove: () => void;
  onRemindLater: () => void;
}) {
  const titleId = useId();
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!item) {
      setArmed(false);
      return;
    }
    setArmed(false);
    const t = window.setTimeout(() => setArmed(true), 280);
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
        className="deadline-sheet deadline-sheet--confirm"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="deadline-sheet-handle" aria-hidden="true" />
        <header className="deadline-sheet-head">
          <div>
            <p className="deadline-sheet-kicker">Remove deadline</p>
            <h2 id={titleId}>{item.title}</h2>
          </div>
          <button type="button" className="deadline-sheet-close" onClick={onClose}>
            Close
          </button>
        </header>

        <p className="deadline-sheet-sub">Due: {item.when}</p>

        <p className="deadline-confirm-copy">
          Shouldn&apos;t I remind you about this later?
        </p>

        <button
          type="button"
          className="auth-btn auth-btn--primary"
          onClick={() => {
            onRemindLater();
          }}
        >
          Yes — remind me later
        </button>
        <button
          type="button"
          className="auth-btn auth-btn--danger"
          onClick={() => {
            onRemove();
          }}
        >
          No — remove it
        </button>
        <button type="button" className="auth-btn auth-btn--ghost" onClick={onClose}>
          Keep deadline
        </button>
      </div>
    </div>,
    document.body,
  );
}
