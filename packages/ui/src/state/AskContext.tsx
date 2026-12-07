import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { ScreenId } from "@chief/core";

export type AskEmailContext = {
  messageId: string;
  subject: string;
  from: string;
  fromName?: string;
  to?: string;
  summary?: string;
  bodyPreview?: string;
};

interface AskApi {
  contextRef?: string;
  seedPrompt?: string;
  askEmail?: AskEmailContext;
  openAsk: (opts?: {
    contextRef?: string;
    seedPrompt?: string;
    askEmail?: AskEmailContext;
  }) => void;
  clearAsk: () => void;
  screen: ScreenId;
  setScreen: (s: ScreenId) => void;
}

const Ctx = createContext<AskApi | null>(null);

export function AskProvider({ children }: { children: ReactNode }) {
  const [screen, setScreen] = useState<ScreenId>("today");
  const [contextRef, setContextRef] = useState<string | undefined>();
  const [seedPrompt, setSeedPrompt] = useState<string | undefined>();
  const [askEmail, setAskEmail] = useState<AskEmailContext | undefined>();

  const openAsk = useCallback(
    (opts?: { contextRef?: string; seedPrompt?: string; askEmail?: AskEmailContext }) => {
      setContextRef(opts?.contextRef ?? opts?.askEmail?.messageId);
      setSeedPrompt(opts?.seedPrompt);
      setAskEmail(opts?.askEmail);
      setScreen("assistant");
    },
    [],
  );

  const clearAsk = useCallback(() => {
    setContextRef(undefined);
    setSeedPrompt(undefined);
    setAskEmail(undefined);
  }, []);

  const value = useMemo(
    () => ({ contextRef, seedPrompt, askEmail, openAsk, clearAsk, screen, setScreen }),
    [contextRef, seedPrompt, askEmail, openAsk, clearAsk, screen],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAsk(): AskApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAsk requires AskProvider");
  return ctx;
}
