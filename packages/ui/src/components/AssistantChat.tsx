import {
  DEFAULT_ATHLETE_PROFILE,
  DEMO_PEOPLE,
  extractCorrectionNote,
  isChatCorrectionUtterance,
  nextConversationState,
  runAssistantTurn,
  type ActionCard,
} from "@chief/core";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useChat, type ChatTurn } from "../state/ChatProvider.tsx";
import { useChief } from "../state/ChiefProvider.tsx";
import { useIntentLlm } from "../state/IntentLlmContext.tsx";
import { useMockData } from "../state/MockDataProvider.tsx";
import { ActionCardView } from "./ActionCardView.tsx";
import { AssistantMarkdown } from "./AssistantMarkdown.tsx";
import { MeetingIntakeCard } from "./MeetingIntakeCard.tsx";

function isHelpMenuText(text: string): boolean {
  return /i can help with/i.test(text) || /^Try asking$/m.test(text) || /\*\*I can help with\*\*/i.test(text);
}

/** Assistant bubble: safe markdown (lists, bold). User stays plain text. */
function AssistantMessageBody({ text }: { text: string }) {
  return <AssistantMarkdown text={text} />;
}

const STARTERS: Array<{ label: string; hint: string; prompt: string }> = [
  {
    label: "What’s urgent today?",
    hint: "Briefing from calendar + inbox",
    prompt: "What's urgent today?",
  },
  {
    label: "Any conflicts?",
    hint: "Overlaps across Google + Microsoft",
    prompt: "What calendar conflicts do I have?",
  },
  {
    label: "Write an email",
    hint: "Compose a new email",
    prompt: "Write an email",
  },
  {
    label: "Set a meeting",
    hint: "Pick who and when",
    prompt: "Set a meeting",
  },
  {
    label: "Track a reply",
    hint: "Watch a sponsor thread",
    prompt: "Track reply on the sponsor email",
  },
  {
    label: "Next meeting brief",
    hint: "Who, open points, goal",
    prompt: "Brief me for my next meeting",
  },
];

/** Only shown when Iselle was opened from an email topic (new chat). */
const EMAIL_STARTERS: Array<{ label: string; hint: string; prompt: string }> = [
  {
    label: "Write a draft reply",
    hint: "Mail agent · Approve before send",
    prompt: "Write a draft reply to this email",
  },
  {
    label: "Remind me later",
    hint: "Answer tomorrow afternoon",
    prompt: "Set a reminder to answer this email tomorrow afternoon",
  },
  {
    label: "Custom reminder",
    hint: "You pick the time",
    prompt: "Set a custom reminder for this email — ask me when",
  },
  {
    label: "What’s this about?",
    hint: "Read the original thread",
    prompt: "What was the original email about?",
  },
  {
    label: "Brief my manager",
    hint: "Short handoff summary",
    prompt: "Summarize this email for my manager in a few bullets",
  },
  {
    label: "Track their reply",
    hint: "Watch the thread",
    prompt: "Track reply on this email thread",
  },
];

function senderLabel(from: string): string {
  const local = from.split("@")[0] ?? from;
  return local.replace(/[._]/g, " ");
}

const SUGGESTIONS_HIDDEN_KEY = "chief:iselle:suggestionsHidden";

function loadSuggestionsHidden(): boolean {
  try {
    return localStorage.getItem(SUGGESTIONS_HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export function AssistantChat({
  contextRef,
  seedPrompt,
  askEmail,
  onClearContext,
  onComposeFocusChange,
  focusMode = false,
  onFocusModeChange,
}: {
  contextRef?: string;
  seedPrompt?: string;
  askEmail?: {
    messageId: string;
    subject: string;
    from: string;
    to?: string;
    summary?: string;
    bodyPreview?: string;
  };
  onClearContext?: () => void;
  /** ChatGPT-style: parent can shrink chrome while the keyboard/composer is active. */
  onComposeFocusChange?: (focused: boolean) => void;
  focusMode?: boolean;
  onFocusModeChange?: (focused: boolean) => void;
}) {
  const data = useMockData();
  const chief = useChief();
  const chat = useChat();
  const intentLlm = useIntentLlm();
  const turns = chat.active.turns;
  const input = chat.active.draft;
  const setTurns = chat.setTurns;
  const setInput = chat.setDraft;

  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [suggestionsHidden, setSuggestionsHidden] = useState(loadSuggestionsHidden);
  /** After Reject: wait for the user's real correction before saving a lesson. */
  const [pendingReject, setPendingReject] = useState<{
    turnId: string;
    actionId: string;
    card: ActionCard;
  } | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);
  const historyTitleId = useId();

  function setSuggestionsVisible(visible: boolean) {
    setSuggestionsHidden(!visible);
    try {
      localStorage.setItem(SUGGESTIONS_HIDDEN_KEY, visible ? "0" : "1");
    } catch {
      /* ignore */
    }
  }

  function scrollToLatest(behavior: ScrollBehavior = "smooth") {
    const thread = threadRef.current;
    if (thread) {
      thread.scrollTo({ top: thread.scrollHeight, behavior });
      return;
    }
    endRef.current?.scrollIntoView({ behavior, block: "end" });
  }

  useEffect(() => {
    // Always land on the latest message (same as Soarli / ChatGPT).
    const id = window.requestAnimationFrame(() => scrollToLatest(turns.length <= 1 ? "auto" : "smooth"));
    return () => window.cancelAnimationFrame(id);
  }, [turns.length, chat.activeId, busy, focusMode]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    if (!historyOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setHistoryOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [historyOpen]);

  function toggleVoice() {
    const SR =
      typeof window !== "undefined"
        ? (window as unknown as {
            SpeechRecognition?: new () => SpeechRecognitionLike;
            webkitSpeechRecognition?: new () => SpeechRecognitionLike;
          }).SpeechRecognition ||
          (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike })
            .webkitSpeechRecognition
        : undefined;
    if (!SR) {
      setVoiceError("Voice not supported in this browser");
      return;
    }
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    setVoiceError(null);
    const rec = new SR();
    rec.lang = "en-US";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      const text = event.results[0]?.[0]?.transcript?.trim();
      if (text) setInput((prev) => (prev ? `${prev} ${text}` : text));
    };
    rec.onerror = () => {
      setListening(false);
      setVoiceError("Mic unavailable");
    };
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  }

  const seededRef = useRef<string | null>(null);
  useEffect(() => {
    if (!seedPrompt) {
      seededRef.current = null;
      return;
    }
    const key = `${chat.activeId}::${contextRef ?? ""}::${seedPrompt}`;
    if (seededRef.current === key) return;
    seededRef.current = key;
    void submit(seedPrompt, contextRef);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seed once per prompt/chat
  }, [seedPrompt, contextRef, chat.activeId]);

  // Topic → Iselle: always surface email suggestions on a fresh chat.
  useEffect(() => {
    if (!askEmail) return;
    setSuggestionsVisible(true);
  }, [askEmail?.messageId, chat.activeId]);

  function latestDraftBodyFor(messageId?: string): string | undefined {
    if (!messageId) return undefined;
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const turn = turns[i]!;
      for (const { card, doc } of Object.values(turn.actions)) {
        if (card.type !== "send_email") continue;
        // Only an unsent proposed card may feed refine — never a sent/approved body.
        const status = doc.status ?? card.status;
        if (status !== "proposed") continue;
        const payload = doc.payload ?? card.payload;
        if (String(payload.messageId ?? "") !== messageId) continue;
        const body = String(payload.body ?? "");
        if (body.trim()) return body;
      }
    }
    return undefined;
  }

  async function submit(text: string, ref?: string) {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setSuggestionsVisible(false);

    const pinnedRef = ref ?? askEmail?.messageId ?? contextRef;
    const userTurn: ChatTurn = {
      id: `u_${Date.now()}`,
      content: { role: "user", text: trimmed, contextRef: pinnedRef },
      actions: {},
    };
    setTurns((prev) => [...prev, userTurn]);
    setInput("");
    window.requestAnimationFrame(() => scrollToLatest());

    // Capture reject note with the user's real words (never hard-coded fakes).
    if (pendingReject) {
      const { turnId, actionId, card } = pendingReject;
      if (chief.settings.rememberDecisions) {
        data.recordFeedback({
          agent: card.viaAgent ?? "iselle",
          input: card.title,
          output: card.summary,
          correction: trimmed,
          kind: card.viaAgent === "scheduler" ? "slot_reject" : "reject",
        });
        data.recordLesson({
          utterance: card.title,
          note: trimmed,
          kind: "reject",
          before: card.summary,
        });
      }
      const next = data.approvalGate.transition(actionId, "rejected");
      setTurns((prev) =>
        prev.map((turn) =>
          turn.id !== turnId
            ? turn
            : {
                ...turn,
                actions: {
                  ...turn.actions,
                  [actionId]: { card: { ...card, status: "rejected" }, doc: next },
                },
              },
        ),
      );
      setPendingReject(null);
    }

    // Learn from “no, I meant…” / rephrase after a help-menu answer.
    const priorAssistant = [...turns].reverse().find((t) => t.content.role === "assistant");
    const priorUser = [...turns].reverse().find((t) => t.content.role === "user");
    if (chief.settings.rememberDecisions) {
      if (isChatCorrectionUtterance(trimmed) && priorUser) {
        data.recordLesson({
          utterance: priorUser.content.text,
          note: extractCorrectionNote(trimmed),
          kind: "routing",
          historySnippet: priorAssistant?.content.text?.slice(0, 200),
        });
        data.recordFeedback({
          agent: "iselle",
          input: priorUser.content.text,
          output: priorAssistant?.content.text ?? "",
          correction: extractCorrectionNote(trimmed),
          kind: "chat_correction",
        });
      } else if (
        priorAssistant &&
        isHelpMenuText(priorAssistant.content.text) &&
        priorUser &&
        trimmed.length > 3
      ) {
        data.recordLesson({
          utterance: priorUser.content.text,
          note: trimmed,
          kind: "routing",
          wrongTool: "general_chat",
          historySnippet: priorAssistant.content.text.slice(0, 160),
        });
      }
    }

    try {
      const displayName =
        chief.demoProfile?.displayName ?? chief.user?.displayName ?? undefined;
      const recentTurns = turns.slice(-16).map((t) => ({
        role: t.content.role,
        text: t.content.text,
        sources: t.content.sources,
      }));
      const focus = {
        ...chat.active.conversationState,
        focusedMessageId:
          askEmail?.messageId ||
          pinnedRef ||
          chat.active.conversationState?.focusedMessageId,
      };
      const result = await runAssistantTurn(
        trimmed,
        {
          messages: [...data.seed.googleMessages, ...data.seed.microsoftMessages],
          bodies: data.seed.bodies,
          events: data.events,
          conflicts: data.conflicts,
          inbox: data.inbox.map((i) => ({
            messageId: i.message.sourceMessageId,
            bucket: i.bucket,
            summary: i.summary,
            deadlines: i.deadlines,
            subject: i.message.subject,
            from: i.message.from,
            receivedAt: i.message.receivedAt,
          })),
          contextRef: pinnedRef ?? focus.focusedMessageId,
          activeEmail: askEmail
            ? {
                ...askEmail,
                draftBody: latestDraftBodyFor(askEmail.messageId),
              }
            : focus.focusedMessageId && latestDraftBodyFor(focus.focusedMessageId)
              ? {
                  messageId: focus.focusedMessageId,
                  subject: "",
                  from: "",
                  draftBody:
                    focus.openReplyDraft?.messageId === focus.focusedMessageId
                      ? focus.openReplyDraft.body
                      : latestDraftBodyFor(focus.focusedMessageId),
                }
              : focus.openReplyDraft
                ? {
                    messageId: focus.openReplyDraft.messageId,
                    subject: "",
                    from: "",
                    draftBody: focus.openReplyDraft.body,
                  }
                : undefined,
          timeZone: "Europe/Berlin",
          profile: {
            ...DEFAULT_ATHLETE_PROFILE,
            name: displayName || DEFAULT_ATHLETE_PROFILE.name,
          },
          agentMemory: data.agentMemory,
          people: DEMO_PEOPLE,
        },
        {
          intentLlm,
          uid: data.uid,
          recentTurns,
          focus,
          lessonStore: data.lessons,
          people: DEMO_PEOPLE,
        },
      );

      const actions: ChatTurn["actions"] = {};
      for (const card of result.actionCards) {
        const stored = data.approvalGate.proposeFromCard(card);
        actions[stored.id] = {
          card: { ...card, actionId: stored.id },
          doc: stored.doc,
        };
      }

      const assistantTurn: ChatTurn = {
        id: `a_${Date.now()}`,
        content: { ...result.message, actionCards: result.actionCards },
        actions,
        meetingIntake: result.meetingIntake,
        routeTrace: result.routeTrace,
        viaAgent: result.viaAgent,
        specialists: result.specialists,
        routeSource: result.routeSource,
      };

      if (result.lessonToRecord) {
        data.recordLesson({
          utterance: result.lessonToRecord.utterance,
          wrongTool: result.lessonToRecord.wrongOrAmbiguous,
          rightTool: result.lessonToRecord.resolvedTool,
          rightArgs: result.lessonToRecord.resolvedArgs,
          note: result.lessonToRecord.note,
          kind: result.lessonToRecord.kind === "clarify" ? "clarify" : "routing",
        });
      }

      setTurns((prev) => [...prev, assistantTurn]);
      chat.setConversationState((prev) =>
        nextConversationState(prev, result, {
          pinnedMessageId: pinnedRef,
          activeEmailId: askEmail?.messageId,
          lastDate: result.briefingDate,
        }),
      );
      // Keep topic email context for iterative drafting; only clear one-shot seeds.
      if (!askEmail) onClearContext?.();
      else if (seedPrompt) {
        /* seed consumed; parent may keep askEmail */
      }
    } finally {
      setBusy(false);
    }
  }

  const suggestionSet = askEmail ? EMAIL_STARTERS : STARTERS;

  const historySheet =
    historyOpen && typeof document !== "undefined"
      ? createPortal(
          <div className="iselle-history-root" role="presentation">
            <button
              type="button"
              className="iselle-history-backdrop"
              aria-label="Close chats"
              onClick={() => setHistoryOpen(false)}
            />
            <div
              id="iselle-history-sheet"
              className="iselle-history-sheet"
              role="dialog"
              aria-modal="true"
              aria-labelledby={historyTitleId}
            >
              <div className="iselle-history-handle" aria-hidden="true" />
              <header className="iselle-history-head">
                <div>
                  <p className="iselle-history-kicker">Chats</p>
                  <h2 id={historyTitleId}>History</h2>
                </div>
                <div className="iselle-history-head-actions">
                  <button
                    type="button"
                    className="iselle-history-new"
                    onClick={() => {
                      chat.newChat();
                      setSuggestionsVisible(true);
                      setHistoryOpen(false);
                    }}
                  >
                    New chat
                  </button>
                  <button
                    type="button"
                    className="iselle-icon-btn"
                    aria-label="Close chats"
                    onClick={() => setHistoryOpen(false)}
                  >
                    ×
                  </button>
                </div>
              </header>
              <ul className="iselle-history-list" aria-label="Chat history">
                {chat.sessions.map((s) => (
                  <li key={s.id} className={`iselle-history-item${s.id === chat.activeId ? " is-active" : ""}`}>
                    <button
                      type="button"
                      className="iselle-history-row"
                      onClick={() => {
                        chat.setActiveId(s.id);
                        setHistoryOpen(false);
                      }}
                    >
                      <strong>{s.title || "New chat"}</strong>
                      <span>
                        {new Date(s.updatedAt).toLocaleString(undefined, {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}{" "}
                        · {s.turns.length} msg{s.turns.length === 1 ? "" : "s"}
                      </span>
                    </button>
                    {chat.sessions.length > 1 && (
                      <button
                        type="button"
                        className="iselle-icon-btn iselle-history-delete"
                        aria-label={`Delete ${s.title || "New chat"}`}
                        title="Delete chat"
                        onClick={() => chat.deleteChat(s.id)}
                      >
                        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                          <path
                            d="M9 3h6l1 2h4v2H4V5h4l1-2zm1 6h2v9h-2V9zm4 0h2v9h-2V9zM7 9h2v9H7V9zm-1 12h12a1 1 0 0 0 1-1V7H5v13a1 1 0 0 0 1 1z"
                            fill="currentColor"
                          />
                        </svg>
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <div className={`assistant-chat${focusMode ? " is-focus" : ""}`}>
      <div className="assistant-chat-top">
        <div className="assistant-chat-top-copy">
          <p className="assistant-chat-kicker">{focusMode ? "Iselle" : "Conversation"}</p>
          <h3 className="assistant-chat-heading">{chat.active.title || "New chat"}</h3>
        </div>
        <div className="assistant-chat-top-actions">
          <button
            type="button"
            className="iselle-icon-btn"
            aria-expanded={historyOpen}
            aria-controls="iselle-history-sheet"
            aria-label={historyOpen ? "Close chats" : "Open chats"}
            title="Chats"
            onClick={() => setHistoryOpen((v) => !v)}
          >
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <path d="M4 6h16v2H4V6zm0 5h16v2H4v-2zm0 5h16v2H4v-2z" fill="currentColor" />
            </svg>
          </button>
          <button
            type="button"
            className="iselle-icon-btn iselle-new-chat"
            aria-label="New chat"
            title="New chat"
            onClick={() => {
              chat.newChat();
              setSuggestionsVisible(true);
            }}
          >
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5z" fill="currentColor" />
            </svg>
          </button>
          {onFocusModeChange && (
            <button
              type="button"
              className="iselle-icon-btn"
              aria-pressed={focusMode}
              aria-label={focusMode ? "Exit full screen" : "Open full screen"}
              title={focusMode ? "Exit full screen (Esc)" : "Open full screen"}
              onClick={() => onFocusModeChange(!focusMode)}
            >
              {focusMode ? (
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                  <path
                    d="M9 3v2H5.4L9 8.6 7.6 10 4 6.4V10H2V3h7zm6 0h7v7h-2V6.4L16.4 10 15 8.6 18.6 5H15V3zM7.6 14 9 15.4 5.4 19H9v2H2v-7h2v3.6L7.6 14zM15 15.4 16.4 14 20 17.6V14h2v7h-7v-2h3.6L15 15.4z"
                    fill="currentColor"
                  />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                  <path
                    d="M3 3h7v2H5.4L9 8.6 7.6 10 4 6.4V10H2V3h1zm11 0h7v7h-2V6.4L15.4 10 14 8.6 17.6 5H14V3zm-7 11 1.4 1.4L4 19.6V16H2v7h7v-2H5.4L10 15.4 8.6 14 4.4 18.2zm9.4 0L17 14l4.2 4.2H17v2h7v-7h-2v3.6L16.4 14z"
                    fill="currentColor"
                  />
                </svg>
              )}
            </button>
          )}
        </div>
      </div>

      {historySheet}

      <div className="assistant-chat-body">
      {contextRef && !askEmail && (
        <div className="assistant-context" role="status">
          Context: <code>{contextRef}</code>
          {onClearContext && (
            <button type="button" className="msg-move" onClick={onClearContext}>
              Clear
            </button>
          )}
        </div>
      )}

      <div className="assistant-thread" aria-live="polite" ref={threadRef}>
        {turns.length === 0 && (
          <p className="assistant-stub__bubble" data-role="assistant">
            {askEmail ? (
              <>
                Hi — I&apos;m Iselle. You opened{" "}
                <strong>{askEmail.subject}</strong> from {senderLabel(askEmail.from)}. What do you
                want to do? Pick a suggestion below, or tell me in your own words.
              </>
            ) : (
              <>
                Hi — I&apos;m Iselle. Pick a suggestion below, or type anything about today&apos;s
                schedule, mail, or meetings.
              </>
            )}
          </p>
        )}
        {turns.map((t) => (
          <div key={t.id} className="assistant-turn" data-role={t.content.role}>
            <div className="assistant-stub__bubble" data-role={t.content.role}>
              {t.content.role === "assistant" ? (
                <AssistantMessageBody text={t.content.text} />
              ) : (
                t.content.text
              )}
            </div>
            {t.content.role === "assistant" &&
              t.content.clarifyOptions &&
              t.content.clarifyOptions.length > 0 && (
                <div className="clarify-options" role="group" aria-label="Choices">
                  {t.content.clarifyOptions.map((opt) => (
                    <button
                      key={`${opt.value}-${opt.label}`}
                      type="button"
                      className="clarify-option-btn"
                      disabled={busy}
                      onClick={() => {
                        void submit(opt.value);
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            {t.content.sources && t.content.sources.length > 0 && (
              <p className="action-card-sources">
                Sources:{" "}
                {t.content.sources.map((s) => (
                  <a key={s} href={`#msg-${s}`}>
                    {s}
                  </a>
                ))}
              </p>
            )}
            {chief.settings.showRoutingTrace && t.routeTrace && t.routeTrace.length > 0 && (
              <div className="routing-trace">
                <strong>
                  Route{t.viaAgent ? ` · ${t.viaAgent}` : ""}
                  {t.specialists?.length ? ` (${t.specialists.join(" + ")})` : ""}
                </strong>
                {t.routeTrace
                  .map((s) => {
                    const head = `${s.agent}${s.tool ? `:${s.tool}` : ""} ${s.ok ? "ok" : "fail"} ${s.latencyMs}ms`;
                    if (s.tool === "turn_context" && s.note) {
                      return `${head}\n${s.note}`;
                    }
                    return s.note ? `${head} — ${s.note}` : head;
                  })
                  .join("\n")}
              </div>
            )}
            {t.meetingIntake &&
              Object.keys(t.actions).length === 0 &&
              !chat.active.conversationState?.meetingDraft &&
              !(t.content.clarifyOptions && t.content.clarifyOptions.length > 0) && (
              <MeetingIntakeCard
                intake={t.meetingIntake}
                proposeFromCard={(card) => data.approvalGate.proposeFromCard(card)}
                onProposed={(stored) => {
                  setTurns((prev) =>
                    prev.map((turn) =>
                      turn.id !== t.id
                        ? turn
                        : {
                            ...turn,
                            meetingIntake: undefined,
                            actions: {
                              ...turn.actions,
                              [stored.id]: { card: stored.card, doc: stored.doc },
                            },
                          },
                    ),
                  );
                }}
              />
            )}
            {Object.entries(t.actions).map(([actionId, { card, doc }]) => (
              <ActionCardView
                key={actionId}
                card={card}
                action={doc}
                onEdit={(payload) => {
                  if (chief.settings.rememberDecisions) {
                    const after = String(payload.body ?? payload.title ?? "");
                    const before = String(card.payload.body ?? card.summary);
                    data.recordFeedback({
                      agent: card.viaAgent ?? "iselle",
                      input: card.title,
                      output: card.summary,
                      correction: after || "edited",
                      kind: "edit",
                    });
                    if (after && after !== before) {
                      data.recordLesson({
                        utterance: card.title,
                        kind: "edit",
                        before,
                        after,
                        note: after.slice(0, 160),
                      });
                      data.recordStyleEdit({
                        before,
                        after,
                        note: after.slice(0, 120),
                      });
                    }
                  }
                  const next = data.approvalGate.updatePayload(actionId, payload);
                  setTurns((prev) =>
                    prev.map((turn) =>
                      turn.id !== t.id
                        ? turn
                        : {
                            ...turn,
                            actions: {
                              ...turn.actions,
                              [actionId]: {
                                card: {
                                  ...card,
                                  payload,
                                  summary: String(payload.body ?? payload.title ?? card.summary).slice(
                                    0,
                                    120,
                                  ),
                                },
                                doc: next,
                              },
                            },
                          },
                    ),
                  );
                }}
                onApprove={async () => {
                  data.approvalGate.transition(actionId, "approved", "Approve");
                  const { result: execResult } = await data.approvalGate.execute(actionId);
                  const next = data.approvalGate.get(actionId)!;
                  setTurns((prev) =>
                    prev.map((turn) =>
                      turn.id !== t.id
                        ? turn
                        : {
                            ...turn,
                            actions: {
                              ...turn.actions,
                              [actionId]: { card: { ...card, status: "approved" }, doc: next },
                            },
                          },
                    ),
                  );
                  // Persist created/updated event id for post-create follow-ups (“make it 1 hour”).
                  // Clear finished meetingDraft so the next “Set a meeting” starts fresh.
                  if (
                    (card.type === "create_event" || card.type === "update_event") &&
                    execResult.ok
                  ) {
                    const eventId = String(
                      (execResult.result as { eventId?: string }).eventId ??
                        next.payload.eventId ??
                        "",
                    );
                    chat.setConversationState((prev) => {
                      const created = prev?.lastCreatedEvent;
                      if (!created && card.type !== "create_event") {
                        return card.type === "create_event"
                          ? { ...prev, meetingDraft: undefined }
                          : (prev ?? {});
                      }
                      const start = String(card.payload.start ?? created?.start ?? "");
                      const end = String(card.payload.end ?? created?.end ?? "");
                      const title = String(card.payload.title ?? created?.title ?? "Meeting");
                      const durationMinutes = Number(
                        card.payload.durationMinutes ?? created?.durationMinutes ?? 30,
                      );
                      return {
                        ...prev,
                        lastCreatedEvent: {
                          id: eventId || created?.id,
                          title,
                          start: start || created?.start || new Date().toISOString(),
                          end: end || created?.end || new Date().toISOString(),
                          durationMinutes,
                          attendees: created?.attendees ?? [],
                          date:
                            created?.date ??
                            (start ? start.slice(0, 10) : new Date().toISOString().slice(0, 10)),
                          createdAt: created?.createdAt ?? new Date().toISOString(),
                          approved: true,
                        },
                        focusedEventId: eventId || prev?.focusedEventId,
                        ...(card.type === "create_event" ? { meetingDraft: undefined } : {}),
                      };
                    });
                  } else if (card.type === "create_event") {
                    chat.setConversationState((prev) => ({
                      ...prev,
                      meetingDraft: undefined,
                    }));
                  }
                  // Finished compose must not stick — store lastSent for explicit reuse only.
                  if (card.type === "send_email") {
                    const payload = next.payload ?? card.payload;
                    chat.setConversationState((prev) => ({
                      ...prev,
                      composeDraft: undefined,
                      openReplyDraft: undefined,
                      pendingClarification: undefined,
                      lastClarifyQuestion: undefined,
                      lastSentEmail: {
                        to: String(payload.to ?? ""),
                        subject: String(payload.subject ?? ""),
                        body: String(payload.body ?? ""),
                      },
                    }));
                  }
                  // Persist approved reminders on conversation state (list/cancel need them).
                  if (card.type === "create_reminder" && execResult.ok) {
                    const payload = next.payload ?? card.payload;
                    const id = String(
                      (execResult.result as { reminderId?: string; id?: string })?.reminderId ??
                        (execResult.result as { id?: string })?.id ??
                        `rem_${Date.now()}`,
                    );
                    chat.setConversationState((prev) => ({
                      ...prev,
                      reminders: [
                        ...(prev?.reminders ?? []),
                        {
                          id,
                          text: String(payload.text ?? "Reminder"),
                          when: String(payload.when ?? "soon"),
                        },
                      ],
                    }));
                  }
                  if (card.type === "cancel_reminder" && execResult.ok) {
                    const payload = next.payload ?? card.payload;
                    const rid = String(payload.reminderId ?? "");
                    chat.setConversationState((prev) => ({
                      ...prev,
                      reminders: (prev?.reminders ?? []).filter((r) => r.id !== rid),
                    }));
                  }
                }}
                onReject={() => {
                  if (card.type === "send_email") {
                    chat.setConversationState((prev) => ({
                      ...prev,
                      composeDraft: undefined,
                      openReplyDraft: undefined,
                      pendingClarification: undefined,
                      lastClarifyQuestion: undefined,
                    }));
                  }
                  if (card.type === "create_event") {
                    chat.setConversationState((prev) => ({
                      ...prev,
                      meetingDraft: undefined,
                    }));
                  }
                  setPendingReject({ turnId: t.id, actionId, card });
                  setTurns((prev) => [
                    ...prev,
                    {
                      id: `ask_${Date.now()}`,
                      content: {
                        role: "assistant",
                        text: "What should I do instead?",
                      },
                      actions: {},
                    },
                  ]);
                  window.requestAnimationFrame(() => scrollToLatest());
                }}
              />
            ))}
          </div>
        ))}
        <div ref={endRef} />
      </div>

      {/* ChatGPT full-screen: starters only on empty chat; phone tab keeps them until dismissed.
          Hide while a guided meeting draft is active so starters don’t sit next to step chips. */}
      {!chat.active.conversationState?.meetingDraft &&
      (focusMode ? turns.length === 0 : !suggestionsHidden) ? (
        <div className="iselle-suggestions">
          <div className="iselle-suggestions-head">
            <div className="iselle-suggestions-copy">
              <span className="iselle-suggestions-label">
                {askEmail ? "What do you want?" : "Try asking"}
              </span>
              <span className="iselle-suggestions-sub">
                {askEmail
                  ? "Draft, remind yourself, or dig into the thread"
                  : "Tap a prompt — I’ll answer from your day"}
              </span>
            </div>
            {!focusMode && (
              <button
                type="button"
                className="iselle-suggestions-close"
                aria-label="Hide suggestions"
                onClick={() => setSuggestionsVisible(false)}
              >
                ×
              </button>
            )}
          </div>
          <div className="iselle-suggestions-list">
            {suggestionSet.slice(0, 6).map((s) => (
              <button
                key={s.prompt}
                type="button"
                className="iselle-suggestion"
                disabled={busy}
                title={s.prompt}
                onClick={() => void submit(s.prompt, askEmail?.messageId ?? contextRef)}
              >
                <span className="iselle-suggestion-label">{s.label}</span>
                <span className="iselle-suggestion-hint">{s.hint}</span>
              </button>
            ))}
          </div>
        </div>
      ) : !focusMode ? (
        <button
          type="button"
          className="iselle-suggestions-show"
          onClick={() => setSuggestionsVisible(true)}
        >
          Show suggestions
        </button>
      ) : null}

      <form
        className="assistant-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(input, contextRef);
        }}
      >
        <textarea
          className="assistant-input"
          rows={3}
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            if (e.target.value.trim()) onComposeFocusChange?.(true);
          }}
          onFocus={() => onComposeFocusChange?.(true)}
          onBlur={() => {
            if (!input.trim()) onComposeFocusChange?.(false);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey) return;
            e.preventDefault();
            if (!busy && input.trim()) void submit(input, contextRef);
          }}
          placeholder={
            focusMode
              ? "Message Iselle…"
              : "Message Iselle… (Enter to send, Shift+Enter for a new line)"
          }
          aria-label="Message to Iselle"
          enterKeyHint="send"
          autoComplete="off"
          autoCorrect="on"
          spellCheck
          disabled={busy}
        />
        <div className="assistant-composer-foot">
          <button
            type="button"
            className={`assistant-mic${listening ? " is-listening" : ""}`}
            aria-label={listening ? "Stop listening" : "Voice input"}
            aria-pressed={listening}
            onClick={toggleVoice}
          >
            {listening ? "●" : "🎤"}
          </button>
          <button type="submit" className="assistant-send" disabled={busy || !input.trim()}>
            {busy ? "…" : "Send"}
          </button>
        </div>
      </form>
      {voiceError && <p className="empty-hint">{voiceError}</p>}
      </div>
    </div>
  );
}
