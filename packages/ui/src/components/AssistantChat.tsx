import { DEFAULT_ATHLETE_PROFILE, runAssistantTurn } from "@chief/core";
import { useEffect, useRef, useState } from "react";
import { useChat, type ChatTurn } from "../state/ChatProvider.tsx";
import { useChief } from "../state/ChiefProvider.tsx";
import { useIntentLlm } from "../state/IntentLlmContext.tsx";
import { useMockData } from "../state/MockDataProvider.tsx";
import { ActionCardView } from "./ActionCardView.tsx";
import { MeetingIntakeCard } from "./MeetingIntakeCard.tsx";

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
  onClearContext,
}: {
  contextRef?: string;
  seedPrompt?: string;
  onClearContext?: () => void;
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
  const endRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns, chat.activeId]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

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

  async function submit(text: string, ref?: string) {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setBusy(true);

    const userTurn: ChatTurn = {
      id: `u_${Date.now()}`,
      content: { role: "user", text: trimmed, contextRef: ref },
      actions: {},
    };
    setTurns((prev) => [...prev, userTurn]);
    setInput("");

    try {
      const displayName =
        chief.demoProfile?.displayName ?? chief.user?.displayName ?? undefined;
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
          contextRef: ref,
          timeZone: "Europe/Berlin",
          profile: {
            ...DEFAULT_ATHLETE_PROFILE,
            name: displayName || DEFAULT_ATHLETE_PROFILE.name,
          },
        },
        { intentLlm },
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
      };

      setTurns((prev) => [...prev, assistantTurn]);
      onClearContext?.();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="assistant-chat">
      <div className="assistant-chat-toolbar">
        <button type="button" className="msg-move" onClick={() => setHistoryOpen((o) => !o)}>
          {historyOpen ? "Hide chats" : "Chats"}
        </button>
        <button type="button" className="msg-move" onClick={() => chat.newChat()}>
          New chat
        </button>
      </div>

      {historyOpen && (
        <ul className="assistant-chat-list" aria-label="Chat history">
          {chat.sessions.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                className={`assistant-chat-list-item${s.id === chat.activeId ? " is-active" : ""}`}
                onClick={() => {
                  chat.setActiveId(s.id);
                  setHistoryOpen(false);
                }}
              >
                <strong>{s.title}</strong>
                <span>{new Date(s.updatedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
              </button>
              {chat.sessions.length > 1 && (
                <button
                  type="button"
                  className="msg-move"
                  aria-label={`Delete ${s.title}`}
                  onClick={() => chat.deleteChat(s.id)}
                >
                  ✕
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {contextRef && (
        <div className="assistant-context" role="status">
          Context: <code>{contextRef}</code>
          {onClearContext && (
            <button type="button" className="msg-move" onClick={onClearContext}>
              Clear
            </button>
          )}
        </div>
      )}

      <div className="assistant-thread" aria-live="polite">
        {turns.length === 0 && (
          <p className="assistant-stub__bubble" data-role="assistant">
            Hi — I&apos;m Iselle. Try: “What&apos;s urgent today?”, “Set a meeting with my manager
            Tuesday afternoon”, or “Track reply on the sponsor email.”
          </p>
        )}
        {turns.map((t) => (
          <div key={t.id} className="assistant-turn" data-role={t.content.role}>
            <p className="assistant-stub__bubble" data-role={t.content.role}>
              {t.content.text}
            </p>
            {t.content.role === "assistant" && (
              <span className="model-badge" data-model="local" title="Hybrid AI routing">
                LOCAL
              </span>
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
            {t.meetingIntake && Object.keys(t.actions).length === 0 && (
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
                  await data.approvalGate.execute(actionId);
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
                }}
                onReject={() => {
                  const next = data.approvalGate.transition(actionId, "rejected");
                  setTurns((prev) =>
                    prev.map((turn) =>
                      turn.id !== t.id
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
                }}
              />
            ))}
          </div>
        ))}
        <div ref={endRef} />
      </div>

      <form
        className="assistant-composer"
        onSubmit={(e) => {
          e.preventDefault();
          submit(input, contextRef);
        }}
      >
        <button
          type="button"
          className={`assistant-mic${listening ? " is-listening" : ""}`}
          aria-label={listening ? "Stop listening" : "Voice input"}
          aria-pressed={listening}
          onClick={toggleVoice}
        >
          {listening ? "●" : "🎤"}
        </button>
        <input
          className="assistant-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask Iselle…"
          aria-label="Message to Iselle"
        />
        <button type="submit" className="assistant-send" disabled={busy}>
          {busy ? "…" : "Send"}
        </button>
      </form>
      {voiceError && <p className="empty-hint">{voiceError}</p>}
    </div>
  );
}
