import {
  draftReply,
  taskCardFromMessage,
  type ActionCard,
  type ActionDoc,
  type MessageBucket,
} from "@chief/core";
import { useState } from "react";
import type { MockInboxItem } from "../mock/TEMP_mockSource.ts";
import { useAsk } from "../state/AskContext.tsx";
import { useMockData } from "../state/MockDataProvider.tsx";
import { ActionCardView } from "./ActionCardView.tsx";

const BUCKET_LABEL: Record<MessageBucket, string> = {
  needs_you: "Needs you",
  needs_manager: "Needs manager",
  quick_reply: "Quick reply",
  no_action: "No action",
};

function formatWhen(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function senderName(from: string): string {
  const local = from.split("@")[0] ?? from;
  return local.replace(/[._]/g, " ");
}

export function MessageCard({
  item,
  onMove,
}: {
  item: MockInboxItem;
  onMove?: (bucket: MessageBucket) => void;
}) {
  const data = useMockData();
  const ask = useAsk();
  const { message, bucket, summary, tags, reasons, deadlines, modelUsed } = item;
  const [draftUi, setDraftUi] = useState<{
    card: ActionCard;
    actionId: string;
    action: ActionDoc;
  } | null>(null);
  const [taskUi, setTaskUi] = useState<{
    card: ActionCard;
    actionId: string;
    action: ActionDoc;
  } | null>(null);
  const canDraft = bucket === "needs_you" || bucket === "quick_reply";

  return (
    <article className="msg-card" data-bucket={bucket}>
      <header className="msg-card-top">
        <div className="msg-card-who">
          <strong>{senderName(message.from)}</strong>
          <span className="msg-card-source" data-source={message.source}>
            {message.source === "microsoft" ? "Microsoft" : "Google"}
          </span>
          <span className="model-badge" data-model={modelUsed} title="Hybrid AI routing">
            {modelUsed === "cloud" ? "CLOUD" : "LOCAL"}
          </span>
        </div>
        <time dateTime={message.receivedAt}>{formatWhen(message.receivedAt)}</time>
      </header>
      <h3 className="msg-card-subject">{message.subject}</h3>
      <p className="msg-card-summary">{summary}</p>
      {reasons.length > 0 && (
        <ul className="msg-card-reasons">
          {reasons.slice(0, 2).map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
      <div className="msg-card-meta">
        <span className="msg-chip" data-bucket={bucket}>
          {BUCKET_LABEL[bucket]}
        </span>
        {deadlines.slice(0, 1).map((d) => (
          <span key={d} className="msg-chip" data-tone="warn">
            {d}
          </span>
        ))}
        {tags.includes("deadline-hidden") && deadlines.length === 0 && (
          <span className="msg-chip" data-tone="warn">
            Deadline
          </span>
        )}
        {tags.includes("jury") && (
          <span className="msg-chip" data-tone="jury">
            Jury case
          </span>
        )}
        <a className="msg-source-link" href={`#msg-${message.sourceMessageId}`}>
          Open original
        </a>
      </div>
      {onMove && (
        <div className="msg-card-actions" role="group" aria-label="Move bucket">
          {(Object.keys(BUCKET_LABEL) as MessageBucket[])
            .filter((b) => b !== bucket)
            .map((b) => (
              <button key={b} type="button" className="msg-move" onClick={() => onMove(b)}>
                → {BUCKET_LABEL[b]}
              </button>
            ))}
        </div>
      )}
      <div className="msg-card-ask-row">
        <button
          type="button"
          className="msg-move"
          onClick={() =>
            ask.openAsk({
              contextRef: message.sourceMessageId,
              seedPrompt: `Help me with: ${message.subject}`,
            })
          }
        >
          Ask
        </button>
        {!taskUi && (
          <button
            type="button"
            className="msg-move"
            onClick={() => {
              const card = taskCardFromMessage(message);
              const { id, doc } = data.approvalGate.proposeCreateTask({
                title: String(card.payload.title),
                notes: String(card.payload.notes ?? ""),
                messageId: message.sourceMessageId,
                sources: card.sources,
              });
              setTaskUi({
                actionId: id,
                action: doc,
                card: { ...card, actionId: id },
              });
            }}
          >
            Create task
          </button>
        )}
      </div>
      {canDraft && !draftUi && (
        <button
          type="button"
          className="msg-draft-btn"
          onClick={() => {
            const draft = draftReply({ message, body: item.body });
            const { id, doc } = data.approvalGate.proposeSendDraft(draft, {
              to: message.from,
              subject: `Re: ${message.subject}`,
            });
            setDraftUi({
              actionId: id,
              action: doc,
              card: {
                actionId: id,
                type: "send_email",
                title: "Draft reply",
                summary: draft.body.slice(0, 120),
                payload: doc.payload,
                status: "proposed",
                sources: draft.sources,
              },
            });
          }}
        >
          Draft reply
        </button>
      )}
      {draftUi && (
        <ActionCardView
          card={draftUi.card}
          action={draftUi.action}
          onEdit={(payload) => {
            const action = data.approvalGate.updatePayload(draftUi.actionId, payload, "Edited draft");
            setDraftUi({
              ...draftUi,
              action,
              card: { ...draftUi.card, payload, summary: String(payload.body ?? "").slice(0, 120) },
            });
          }}
          onApprove={async () => {
            data.approvalGate.transition(draftUi.actionId, "approved", "Approve & send");
            await data.approvalGate.execute(draftUi.actionId);
            setDraftUi({
              ...draftUi,
              action: data.approvalGate.get(draftUi.actionId)!,
              card: { ...draftUi.card, status: "approved" },
            });
          }}
          onReject={() => {
            data.approvalGate.transition(draftUi.actionId, "rejected");
            setDraftUi({
              ...draftUi,
              action: data.approvalGate.get(draftUi.actionId)!,
              card: { ...draftUi.card, status: "rejected" },
            });
          }}
        />
      )}
      {taskUi && (
        <ActionCardView
          card={taskUi.card}
          action={taskUi.action}
          onEdit={(payload) => {
            const action = data.approvalGate.updatePayload(taskUi.actionId, payload, "Edited task");
            setTaskUi({
              ...taskUi,
              action,
              card: { ...taskUi.card, payload, summary: String(payload.title ?? "").slice(0, 120) },
            });
          }}
          onApprove={async () => {
            data.approvalGate.transition(taskUi.actionId, "approved", "Approve task");
            await data.approvalGate.execute(taskUi.actionId);
            setTaskUi({
              ...taskUi,
              action: data.approvalGate.get(taskUi.actionId)!,
              card: { ...taskUi.card, status: "approved" },
            });
          }}
          onReject={() => {
            data.approvalGate.transition(taskUi.actionId, "rejected");
            setTaskUi({
              ...taskUi,
              action: data.approvalGate.get(taskUi.actionId)!,
              card: { ...taskUi.card, status: "rejected" },
            });
          }}
        />
      )}
    </article>
  );
}
