import {
  draftReply,
  DEFAULT_ATHLETE_PROFILE,
  emailBodyToText,
  taskCardFromMessage,
  type ActionCard,
  type ActionDoc,
  type MessageBucket,
} from "@chief/core";
import { useLayoutEffect, useRef, useState } from "react";
import { decodeEmailText } from "../lib/emailText.ts";
import type { MockInboxItem } from "../mock/TEMP_mockSource.ts";
import { useAccounts } from "../state/AccountsProvider.tsx";
import { useAsk } from "../state/AskContext.tsx";
import { useChat } from "../state/ChatProvider.tsx";
import { useChief } from "../state/ChiefProvider.tsx";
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
  return d.toLocaleString("en-GB", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function senderName(from: string): string {
  const angle = from.lastIndexOf("<");
  const displayName = angle > 0 ? from.slice(0, angle).replace(/[\"']/g, "").trim() : "";
  const local = from.split("@")[0] ?? from;
  const name = displayName || local;
  return name.replace(/[._]/g, " ").trim();
}

function senderInitial(name: string): string {
  const part = name.trim().split(/\s+/)[0] ?? "?";
  return (part[0] ?? "?").toUpperCase();
}

function MessageCardChips({
  bucket,
  deadlines,
  tags,
}: {
  bucket: MessageBucket;
  deadlines: string[];
  tags: string[];
}) {
  return (
    <div className="msg-card-chips">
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
    </div>
  );
}

export function MessageCard({
  item,
  onMove,
  onMarkRead,
}: {
  item: MockInboxItem;
  onMove?: (bucket: MessageBucket) => void;
  onMarkRead?: () => void;
}) {
  const data = useMockData();
  const accountsApi = useAccounts();
  const ask = useAsk();
  const chat = useChat();
  const chief = useChief();
  const { message, bucket, tags, reasons, deadlines, modelUsed } = item;
  const summary = emailBodyToText(item.summary).replace(/\s+/g, " ");
  const [expanded, setExpanded] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [summaryClamped, setSummaryClamped] = useState(false);
  const summaryRef = useRef<HTMLParagraphElement>(null);

  useLayoutEffect(() => {
    const el = summaryRef.current;
    if (!el || summaryOpen) return;
    const measure = () => setSummaryClamped(el.scrollHeight > el.clientHeight + 1);
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [expanded, summary, summaryOpen]);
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
  const selfEmails = new Set(
    [
      ...accountsApi.accounts.map((a) => a.email),
      chief.demoProfile?.email ?? "",
      chief.user?.email ?? "",
    ]
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );
  const fromIsSelf = selfEmails.has(message.from.trim().toLowerCase());
  const athleteName =
    chief.demoProfile?.displayName?.trim() || chief.user?.displayName?.trim() || "";
  const fromLabel = fromIsSelf
    ? athleteName || "Me"
    : message.fromName?.trim() || senderName(message.from);
  const initial = senderInitial(fromLabel);
  const busy = Boolean(draftUi || taskUi);

  const closeDraft = () => {
    if (draftUi) {
      const status = draftUi.action.status;
      if (status === "proposed" || status === "approved") {
        data.approvalGate.transition(draftUi.actionId, "rejected", "Closed draft");
      }
    }
    setDraftUi(null);
  };

  const closeTask = () => {
    if (taskUi) {
      const status = taskUi.action.status;
      if (status === "proposed" || status === "approved") {
        data.approvalGate.transition(taskUi.actionId, "rejected", "Closed task");
      }
    }
    setTaskUi(null);
  };

  const collapse = () => {
    if (busy) return;
    onMarkRead?.();
    setExpanded(false);
  };

  if (!expanded) {
    return (
      <article className="msg-card is-preview" data-bucket={bucket}>
        <button
          type="button"
          className="msg-card-preview"
          onClick={() => setExpanded(true)}
          aria-expanded="false"
        >
          <span className="msg-card-accent" aria-hidden="true" />
          <div className="msg-card-preview__head">
            <div className="msg-card-preview__who">
              <span className="msg-card-avatar" aria-hidden="true">
                {initial}
              </span>
              <span className="msg-card-preview__from">{fromLabel}</span>
            </div>
            <span className="msg-card-source" data-source={message.source}>
              {message.source === "microsoft" ? "Microsoft" : "Google"}
            </span>
          </div>
          <strong className="msg-card-preview__topic">{decodeEmailText(message.subject)}</strong>
          {summary ? <p className="msg-card-preview__summary">{decodeEmailText(summary)}</p> : null}
          <div className="msg-card-preview__foot">
            <MessageCardChips bucket={bucket} deadlines={deadlines} tags={tags} />
            <time className="msg-card-preview__when" dateTime={message.receivedAt}>
              {formatWhen(message.receivedAt)}
            </time>
          </div>
        </button>
      </article>
    );
  }

  return (
    <article
      className="msg-card is-expanded"
      data-bucket={bucket}
      id={`msg-card-${message.sourceMessageId}`}
    >
      <button
        type="button"
        className="msg-card-collapse"
        onClick={collapse}
        disabled={busy}
        aria-expanded="true"
        aria-label={busy ? "Finish or close the draft to collapse" : "Collapse email"}
      >
        <span className="msg-card-accent" aria-hidden="true" />
        <div className="msg-card-preview__head">
          <div className="msg-card-preview__who">
            <span className="msg-card-avatar" aria-hidden="true">
              {initial}
            </span>
            <span className="msg-card-preview__from">{fromLabel}</span>
          </div>
          <span className="msg-card-source" data-source={message.source}>
            {message.source === "microsoft" ? "Microsoft" : "Google"}
          </span>
        </div>
        <div className="msg-card-preview__foot msg-card-preview__foot--collapse">
          <time className="msg-card-preview__when" dateTime={message.receivedAt}>
            {formatWhen(message.receivedAt)}
          </time>
        </div>
      </button>

      <div className="msg-card-block">
        <span className="msg-card-label">Topic</span>
        <h3 className="msg-card-subject">{decodeEmailText(message.subject)}</h3>
      </div>

      <div className="msg-card-block">
        <span className="msg-card-label">Summary</span>
        <p
          ref={summaryRef}
          id={`msg-summary-${message.sourceMessageId}`}
          className={`msg-card-summary${summaryOpen ? "" : " is-clamped"}`}
        >
          {decodeEmailText(summary)}
        </p>
        {(summaryClamped || summaryOpen) && (
          <button
            type="button"
            className="msg-summary-toggle"
            aria-expanded={summaryOpen}
            aria-controls={`msg-summary-${message.sourceMessageId}`}
            onClick={() => setSummaryOpen((v) => !v)}
          >
            {summaryOpen ? "Show less" : "Show all"}
          </button>
        )}
      </div>
      {reasons.length > 0 && (
        <ul className="msg-card-reasons">
          {reasons.slice(0, 2).map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}

      <div className="msg-card-meta">
        <MessageCardChips bucket={bucket} deadlines={deadlines} tags={tags} />
        <span className="model-badge" data-model={modelUsed} title="Hybrid AI routing">
          {modelUsed === "cloud" ? "CLOUD" : "LOCAL"}
        </span>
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
          className="msg-iselle-btn"
          onClick={() => {
            chat.newChat();
            ask.openAsk({
              contextRef: message.sourceMessageId,
              askEmail: {
                messageId: message.sourceMessageId,
                subject: message.subject,
                from: message.from,
                fromName: message.fromName,
                to: message.to[0],
                summary,
                bodyPreview: emailBodyToText(item.body).slice(0, 2000),
              },
            });
          }}
        >
          <span className="msg-iselle-btn__spark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="14" height="14">
              <path
                fill="currentColor"
                d="M12 2.2 13.7 8.3 19.8 10 13.7 11.7 12 17.8 10.3 11.7 4.2 10 10.3 8.3 12 2.2Zm6.8 10.4 1 3.4 3.4 1-3.4 1-1 3.4-1-3.4-3.4-1 3.4-1 1-3.4ZM5.2 14.2l.75 2.5 2.5.75-.2.5-.55 2-2.5-.75L3.2 21l-.75-2.5L0 17.7l.75-.5.55-2 2.5.75.4-.75Z"
              />
            </svg>
          </span>
          Iselle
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
            const athleteName =
              chief.demoProfile?.displayName?.trim() || chief.user?.displayName?.trim();
            const draft = draftReply({
              message,
              body: item.body,
              profile: {
                ...DEFAULT_ATHLETE_PROFILE,
                name: athleteName || DEFAULT_ATHLETE_PROFILE.name,
              },
            });
            const { id, doc } = data.approvalGate.proposeSendDraft(draft, {
              to: message.from,
              subject: `Re: ${message.subject}`,
              provider: message.source === "microsoft" ? "microsoft" : "google",
              accountId: message.accountId,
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
          onClose={closeDraft}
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
            setDraftUi(null);
          }}
        />
      )}

      {taskUi && (
        <ActionCardView
          card={taskUi.card}
          action={taskUi.action}
          onClose={closeTask}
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
            setTaskUi(null);
          }}
        />
      )}
    </article>
  );
}
