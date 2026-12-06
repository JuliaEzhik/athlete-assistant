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
  const isEmail = card.type === "send_email";
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(String(card.payload.body ?? card.summary));
  const [to, setTo] = useState(String(card.payload.to ?? ""));
  const [subject, setSubject] = useState(String(card.payload.subject ?? ""));
  const status = action?.status ?? card.status;
  const locked = status === "executed" || status === "rejected" || status === "failed";
  const via =
    card.viaAgent ??
    (typeof card.payload.viaAgent === "string" ? (card.payload.viaAgent as ActionCard["viaAgent"] ) : undefined);
  const badge = via ? AGENT_BADGE[via] : null;

  const commitEdit = () => {
    if (!onEdit) return;
    onEdit(
      isEmail
        ? { ...card.payload, to, subject, body }
        : { ...card.payload, body },
    );
    setEditing(false);
  };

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
        <div className="action-card-edit">
          {isEmail && (
            <>
              <label className="action-card-field">
                <span>To</span>
                <input
                  type="text"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                  autoComplete="email"
                />
              </label>
              <label className="action-card-field">
                <span>Subject</span>
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                />
              </label>
            </>
          )}
          <label className="action-card-field">
            <span>Body</span>
            <textarea
              className="brief-goal"
              rows={5}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
        </div>
      ) : (
        <div className="action-card-summary-block">
          {isEmail && (to || subject) && (
            <p className="action-card-meta">
              {to ? <><strong>To:</strong> {to}</> : null}
              {to && subject ? <br /> : null}
              {subject ? <><strong>Subject:</strong> {subject}</> : null}
            </p>
          )}
          <p className="action-card-summary">{String(card.payload.body ?? card.summary)}</p>
        </div>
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
              if (editing && onEdit) commitEdit();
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
                if (editing) commitEdit();
                else setEditing(true);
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
