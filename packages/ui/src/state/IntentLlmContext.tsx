import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import type { IntentLlm } from "@chief/core";
import { useChief } from "./ChiefProvider.tsx";
import { createFirebaseIntentLlm } from "../services/firebaseAiIntentLlm.ts";

const Ctx = createContext<IntentLlm | null>(null);

/**
 * Provides Gemini intent LLM when Firebase app is available.
 * Demo / offline → null → assistant uses regex fallback.
 */
export function IntentLlmProvider({
  children,
  enabled = true,
}: {
  children: ReactNode;
  /** Set false to force regex fallback (tests / demos without AI). */
  enabled?: boolean;
}) {
  const { services, authMode } = useChief();
  const llm = useMemo<IntentLlm | null>(() => {
    if (!enabled) return null;
    // Real Firebase project → try Gemini; demo-only stays on regex until keys exist
    try {
      if (!services?.app) return null;
      // Always construct; generateContent will fail closed → regex in router
      void authMode;
      return createFirebaseIntentLlm(services.app);
    } catch {
      return null;
    }
  }, [services, authMode, enabled]);

  const logged = useRef(false);
  useEffect(() => {
    if (logged.current) return;
    logged.current = true;
    if (import.meta.env?.DEV) {
      console.log("[firebase] intentLlm=", llm ? "ready (not null)" : null, "enabled=", enabled);
    }
  }, [llm, enabled]);

  return <Ctx.Provider value={llm}>{children}</Ctx.Provider>;
}

export function useIntentLlm(): IntentLlm | null {
  return useContext(Ctx);
}
