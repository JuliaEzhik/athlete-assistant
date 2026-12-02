import type { ActionCard, ActionDoc } from "@chief/core";
import { useState } from "react";

export function ActionCardView({
  card,
  action,
  onApprove,
  onReject,
  onEdit,
}: {
  card: ActionCard;
  action?: ActionDoc;
  onApprove: () => void | Promise<void>;
  onReject: () => void;
  onEdit?: (payload: Record<string, unknown>) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(String(card.payload.body ?? card.summary));
  const status = action?.status ?? card.status;
  const locked = status === "executed" || status === "rejected" || status === "failed";

  return (
    <div className="action-card" data-status={status}>
      <header className="action-card-head">
        <strong>{card.title}</strong>
        <span className="action-card-status">{status}</span>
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
