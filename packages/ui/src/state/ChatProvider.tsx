/**
 * Iselle chat sessions — survive tab switches + refresh (local demo / TEMP mock).
 * Shape mirrors Firestore chats/{id}/messages under users/{uid}.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type {
  ActionCard,
  ActionDoc,
  ChatMessageContent,
  ConversationFocus,
  MeetingIntake,
} from "@chief/core";
import { DEMO_UIDS } from "@chief/core";
import { useChief } from "./ChiefProvider.tsx";

export type ConversationState = ConversationFocus;

export interface ChatTurn {
  id: string;
  content: ChatMessageContent;
  actions: Record<string, { card: ActionCard; doc: ActionDoc }>;
  meetingIntake?: MeetingIntake;
  /** Optional Iselle routing trace for Settings / in-chat debug. */
  routeTrace?: Array<{
    agent: string;
    tool?: string;
    ok: boolean;
    latencyMs: number;
    note?: string;
    error?: string;
  }>;
  viaAgent?: string;
  specialists?: string[];
  routeSource?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  turns: ChatTurn[];
  draft: string;
  /** Structured focus for follow-ups (“that email”, “make it shorter”). */
  conversationState?: ConversationState;
}

interface ChatApi {
  sessions: ChatSession[];
  activeId: string;
  active: ChatSession;
  setActiveId: (id: string) => void;
  newChat: () => void;
  deleteChat: (id: string) => void;
  setDraft: (draft: string | ((prev: string) => string)) => void;
  setTurns: (updater: ChatTurn[] | ((prev: ChatTurn[]) => ChatTurn[])) => void;
  setConversationState: (
    state: ConversationState | ((prev: ConversationState | undefined) => ConversationState),
  ) => void;
  clearAll: () => void;
}

const Ctx = createContext<ChatApi | null>(null);

/** Keep chats short like Soarli — avoids huge local context growth. */
export const MAX_MESSAGES_PER_CHAT = 40;
export const MAX_CONVERSATIONS = 30;

function storageKey(uid: string): string {
  return `chief.chats.${uid}`;
}

function newSession(): ChatSession {
  const now = new Date().toISOString();
  return {
    id: `chat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    title: "New chat",
    createdAt: now,
    updatedAt: now,
    turns: [],
    draft: "",
  };
}

/** Drop stale composeDraft when no open proposed send_email card remains. */
export function sanitizeSessionComposeState(session: ChatSession): ChatSession {
  const state = session.conversationState;
  if (!state?.composeDraft) return session;
  const hasProposed = session.turns.some((t) =>
    Object.values(t.actions).some(({ card, doc }) => {
      if (card.type !== "send_email") return false;
      const status = doc.status ?? card.status;
      return status === "proposed";
    }),
  );
  // Unsent slot-ask drafts (no body yet) are OK without a card; finished bodies are not.
  if (!hasProposed && state.composeDraft.body) {
    const pending = state.pendingClarification;
    const clearPending =
      pending &&
      typeof pending !== "string" &&
      pending.forTool === "compose_email";
    return {
      ...session,
      conversationState: {
        ...state,
        composeDraft: undefined,
        pendingClarification: clearPending ? undefined : state.pendingClarification,
        lastClarifyQuestion: clearPending ? undefined : state.lastClarifyQuestion,
      },
    };
  }
  return session;
}

function titleFromTurns(turns: ChatTurn[]): string {
  const firstUser = turns.find((t) => t.content.role === "user");
  if (!firstUser) return "New chat";
  const t = firstUser.content.text.trim().replace(/\s+/g, " ");
  return t.length > 42 ? `${t.slice(0, 39)}…` : t;
}

function trimTurns(turns: ChatTurn[]): ChatTurn[] {
  if (turns.length <= MAX_MESSAGES_PER_CHAT) return turns;
  const kept = turns.slice(-MAX_MESSAGES_PER_CHAT).filter((t) => t.id !== "trimmed");
  return [
    {
      id: "trimmed",
      content: {
        role: "assistant",
        text: "Earlier messages in this chat were trimmed to keep context short.",
      },
      actions: {},
    },
    ...kept,
  ];
}

function loadState(uid: string): { sessions: ChatSession[]; activeId: string } {
  try {
    const raw = localStorage.getItem(storageKey(uid));
    if (!raw) {
      const s = newSession();
      return { sessions: [s], activeId: s.id };
    }
    const parsed = JSON.parse(raw) as { sessions?: ChatSession[]; activeId?: string };
    const sessions = (
      Array.isArray(parsed.sessions) && parsed.sessions.length ? parsed.sessions : [newSession()]
    )
      .slice(0, MAX_CONVERSATIONS)
      .map((s) =>
        sanitizeSessionComposeState({
          ...s,
          turns: trimTurns(Array.isArray(s.turns) ? s.turns : []),
        }),
      );
    const activeId =
      parsed.activeId && sessions.some((s) => s.id === parsed.activeId)
        ? parsed.activeId
        : sessions[0]!.id;
    return { sessions, activeId };
  } catch {
    const s = newSession();
    return { sessions: [s], activeId: s.id };
  }
}

export function ChatProvider({ children }: { children: ReactNode }) {
  const { uid } = useChief();
  const effectiveUid = uid ?? DEMO_UIDS.ava;
  const initial = useMemo(() => loadState(effectiveUid), [effectiveUid]);
  const [sessions, setSessions] = useState<ChatSession[]>(initial.sessions);
  const [activeId, setActiveIdState] = useState(initial.activeId);

  // Reload when uid changes (demo switch)
  useEffect(() => {
    const next = loadState(effectiveUid);
    setSessions(next.sessions);
    setActiveIdState(next.activeId);
  }, [effectiveUid]);

  useEffect(() => {
    try {
      localStorage.setItem(
        storageKey(effectiveUid),
        JSON.stringify({
          sessions: sessions.slice(0, MAX_CONVERSATIONS).map((s) => ({
            ...s,
            turns: trimTurns(s.turns),
          })),
          activeId,
        }),
      );
    } catch {
      /* ignore quota */
    }
  }, [effectiveUid, sessions, activeId]);

  const active = sessions.find((s) => s.id === activeId) ?? sessions[0] ?? newSession();

  const setActiveId = useCallback((id: string) => {
    setActiveIdState(id);
  }, []);

  const newChat = useCallback(() => {
    const s = newSession();
    setSessions((prev) => [s, ...prev].slice(0, MAX_CONVERSATIONS));
    setActiveIdState(s.id);
  }, []);

  const deleteChat = useCallback((id: string) => {
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== id);
      if (next.length === 0) {
        const s = newSession();
        setActiveIdState(s.id);
        return [s];
      }
      if (id === activeId) setActiveIdState(next[0]!.id);
      return next;
    });
  }, [activeId]);

  const setDraft = useCallback(
    (draft: string | ((prev: string) => string)) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== activeId) return s;
          const next = typeof draft === "function" ? draft(s.draft) : draft;
          return { ...s, draft: next, updatedAt: new Date().toISOString() };
        }),
      );
    },
    [activeId],
  );

  const setTurns = useCallback(
    (updater: ChatTurn[] | ((prev: ChatTurn[]) => ChatTurn[])) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== activeId) return s;
          const next = typeof updater === "function" ? updater(s.turns) : updater;
          const turns = trimTurns(next);
          return {
            ...s,
            turns,
            title: titleFromTurns(turns),
            updatedAt: new Date().toISOString(),
          };
        }),
      );
    },
    [activeId],
  );

  const setConversationState = useCallback(
    (
      state: ConversationState | ((prev: ConversationState | undefined) => ConversationState),
    ) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== activeId) return s;
          const next =
            typeof state === "function" ? state(s.conversationState) : state;
          return {
            ...s,
            conversationState: next,
            updatedAt: new Date().toISOString(),
          };
        }),
      );
    },
    [activeId],
  );

  const clearAll = useCallback(() => {
    const s = newSession();
    setSessions([s]);
    setActiveIdState(s.id);
    try {
      localStorage.removeItem(storageKey(effectiveUid));
    } catch {
      /* ignore */
    }
  }, [effectiveUid]);

  const value = useMemo<ChatApi>(
    () => ({
      sessions,
      activeId,
      active,
      setActiveId,
      newChat,
      deleteChat,
      setDraft,
      setTurns,
      setConversationState,
      clearAll,
    }),
    [
      sessions,
      activeId,
      active,
      setActiveId,
      newChat,
      deleteChat,
      setDraft,
      setTurns,
      setConversationState,
      clearAll,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useChat(): ChatApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useChat requires ChatProvider");
  return ctx;
}
