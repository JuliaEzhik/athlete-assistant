import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { ScreenId } from "@chief/core";

interface AskApi {
  contextRef?: string;
  seedPrompt?: string;
  openAsk: (opts?: { contextRef?: string; seedPrompt?: string }) => void;
  clearAsk: () => void;
  screen: ScreenId;
  setScreen: (s: ScreenId) => void;
}

const Ctx = createContext<AskApi | null>(null);

export function AskProvider({ children }: { children: ReactNode }) {
  const [screen, setScreen] = useState<ScreenId>("today");
  const [contextRef, setContextRef] = useState<string | undefined>();
  const [seedPrompt, setSeedPrompt] = useState<string | undefined>();

  const openAsk = useCallback((opts?: { contextRef?: string; seedPrompt?: string }) => {
    setContextRef(opts?.contextRef);
    setSeedPrompt(opts?.seedPrompt);
    setScreen("assistant");
  }, []);

  const clearAsk = useCallback(() => {
    setContextRef(undefined);
    setSeedPrompt(undefined);
  }, []);

  const value = useMemo(
    () => ({ contextRef, seedPrompt, openAsk, clearAsk, screen, setScreen }),
    [contextRef, seedPrompt, openAsk, clearAsk, screen],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAsk(): AskApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAsk requires AskProvider");
  return ctx;
}
