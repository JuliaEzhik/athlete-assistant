/**
 * Thin wrappers around Cloud Functions callables used by dual-account flows.
 */
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";
import type { FirebaseApp } from "firebase/app";

let emulatorWired = false;

export function getChiefFunctions(app: FirebaseApp) {
  const fns = getFunctions(app, "europe-west3");
  if (import.meta.env.DEV && import.meta.env.VITE_USE_FUNCTIONS_EMULATOR === "1" && !emulatorWired) {
    connectFunctionsEmulator(fns, "127.0.0.1", 5001);
    emulatorWired = true;
  }
  return fns;
}

export async function callStartOAuth(
  app: FirebaseApp,
  provider: "google" | "microsoft",
): Promise<{ authorizeUrl: string; state: string }> {
  const callable = httpsCallable(getChiefFunctions(app), "startOAuth");
  const res = await callable({ provider });
  return res.data as { authorizeUrl: string; state: string };
}

export async function callDisconnectAccount(
  app: FirebaseApp,
  accountId: string,
): Promise<Record<string, unknown>> {
  const callable = httpsCallable(getChiefFunctions(app), "disconnectAccount");
  const res = await callable({ accountId });
  return res.data as Record<string, unknown>;
}

export async function callSetAccountPaused(
  app: FirebaseApp,
  accountId: string,
  paused: boolean,
): Promise<void> {
  const callable = httpsCallable(getChiefFunctions(app), "setAccountPaused");
  await callable({ accountId, paused });
}

export async function callSyncAccounts(
  app: FirebaseApp,
  accountId?: string,
): Promise<{ ok: boolean; results: Array<{ accountId: string; ok: boolean; error?: string }> }> {
  const callable = httpsCallable(getChiefFunctions(app), "syncAccounts");
  const res = await callable(accountId ? { accountId } : {});
  return res.data as {
    ok: boolean;
    results: Array<{ accountId: string; ok: boolean; error?: string }>;
  };
}

export async function callFetchOriginalEmail(
  app: FirebaseApp,
  accountId: string,
  messageId: string,
): Promise<string> {
  const callable = httpsCallable(getChiefFunctions(app), "fetchOriginalEmail");
  const res = await callable({ accountId, messageId });
  return String((res.data as { body?: string }).body ?? "");
}

export async function callExecuteAction(
  app: FirebaseApp,
  input: { actionId: string; action?: Record<string, unknown> },
): Promise<{ ok: boolean; result?: Record<string, unknown> }> {
  const callable = httpsCallable(getChiefFunctions(app), "executeAction");
  const res = await callable(input);
  return res.data as { ok: boolean; result?: Record<string, unknown> };
}
