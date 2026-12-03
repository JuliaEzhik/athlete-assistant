import type { ActionCard, ActionDoc } from "@chief/core";
import { useState } from "react";

const AGENT_BADGE: Record<NonNullable<ActionCard["viaAgent"]>, string> = {
  scheduler: "Iselle → Scheduler",
  mail: "Iselle → Mail",
  briefing: "Iselle → Briefing",
};

export function ActionCardView({
  card,
  action,
  onApprove,
  onReject,
  onEdit,
  onClose,
}: {
  card: ActionCard;
  action?: ActionDoc;
  onApprove: () => void | Promise<void>;
  onReject: () => void;
  onEdit?: (payload: Record<string, unknown>) => void;
  /** Dismiss the draft/task form without sending. */
  onClose?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(String(card.payload.body ?? card.summary));
  const status = action?.status ?? card.status;
  const locked = status === "executed" || status === "rejected" || status === "failed";
  const via =
    card.viaAgent ??
    (typeof card.payload.viaAgent === "string" ? (card.payload.viaAgent as ActionCard["viaAgent"]) : undefined);
  const badge = via ? AGENT_BADGE[via] : null;

  return (
    <div className="action-card" data-status={status} data-via-agent={via ?? undefined}>
      {badge && <span className="action-card-agent">{badge}</span>}
      <header className="action-card-head">
        <strong>{card.title}</strong>
        <div className="action-card-head__meta">
          <span className="action-card-status">{status}</span>
          {onClose && (
            <button type="button" className="action-card-close" aria-label="Close" onClick={onClose}>
              Close
            </button>
          )}
        </div>
      </header>
      {editing && onEdit ? (
        <textarea
          className="brief-goal"
          rows={5}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      ) : (
        <p className="action-card-summary">{String(card.payload.body ?? card.summary)}</p>
      )}
      {card.sources && card.sources.length > 0 && (
        <p className="action-card-sources">
          Sources:{" "}
          {card.sources.map((s) => (
            <a key={s} href={`#msg-${s}`}>
              {s}
            </a>
          ))}
        </p>
      )}
      {!locked && (
        <div className="action-card-actions" role="group" aria-label="Approval gate">
          <button
            type="button"
            className="action-btn action-btn--approve"
            onClick={async () => {
              if (editing && onEdit) {
                onEdit({ ...card.payload, body });
                setEditing(false);
              }
              await onApprove();
            }}
          >
            {card.type === "create_event" || card.type === "create_task" || card.type === "create_reminder"
              ? "Approve"
              : "Approve & send"}
          </button>
          {onEdit && (
            <button
              type="button"
              className="action-btn"
              onClick={() => {
                if (editing) {
                  onEdit({ ...card.payload, body });
                  setEditing(false);
                } else setEditing(true);
              }}
            >
              {editing ? "Save edit" : "Edit"}
            </button>
          )}
          <button type="button" className="action-btn action-btn--reject" onClick={onReject}>
            Reject
          </button>
        </div>
      )}
      {status === "executed" && <p className="action-card-done">Sent (simulated) — gate passed.</p>}
      {status === "rejected" && <p className="action-card-done">Rejected — nothing sent.</p>}
    </div>
  );
}
