import {
  createAccountDraft,
  disconnectReceipt,
  type AccountDoc,
  type AdapterId,
  type DisconnectReceipt,
} from "@chief/core";
import {
  collection,
  doc,
  onSnapshot,
  updateDoc,
  type Firestore,
} from "firebase/firestore";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  callDisconnectAccount,
  callSetAccountPaused,
  callStartOAuth,
  callSyncAccounts,
} from "../services/callables.ts";
import { useChief } from "./ChiefProvider.tsx";

export interface ConnectedAccount extends AccountDoc {
  id: string;
}

interface AccountsApi {
  accounts: ConnectedAccount[];
  accountsReady: boolean;
  /** True when at least one Google/Microsoft account has a real secretRef. */
  hasLiveAccounts: boolean;
  syncing: boolean;
  lastSyncError: string | null;
  connectDemo: (provider: AdapterId, email: string) => ConnectedAccount;
  addAnother: (provider: AdapterId) => Promise<ConnectedAccount | null>;
  setPaused: (id: string, paused: boolean) => Promise<void>;
  reconnect: (id: string) => Promise<void>;
  disconnect: (id: string) => Promise<DisconnectReceipt | null>;
  setForwardFallback: (address: string) => ConnectedAccount;
  syncNow: (accountId?: string) => Promise<void>;
}

const Ctx = createContext<AccountsApi | null>(null);

function accountsStorageKey(uid: string): string {
  return `chief.accounts.${uid}`;
}

function loadLocalAccounts(uid: string): ConnectedAccount[] {
  try {
    const raw = localStorage.getItem(accountsStorageKey(uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ConnectedAccount[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalAccounts(uid: string, accounts: ConnectedAccount[]): void {
  try {
    localStorage.setItem(accountsStorageKey(uid), JSON.stringify(accounts));
  } catch {
    /* ignore */
  }
}

function demoEmail(provider: AdapterId, n: number): string {
  if (provider === "google") return n === 0 ? "ava@lindgren-sport.example" : `ava.alt${n}@gmail.example`;
  if (provider === "microsoft")
    return n === 0 ? "ava.lindgren@federation-sport.example" : `ava.ms${n}@outlook.example`;
  return `invites+${n}@chief-forward.example`;
}

function isLiveSecretRef(ref: string | undefined): boolean {
  if (!ref) return false;
  return (
    ref.startsWith("projects/") ||
    ref.startsWith("firestore://") ||
    ref.includes("/secrets/")
  );
}

export function AccountsProvider({ children }: { children: ReactNode }) {
  const chief = useChief();
  const uid = chief.uid;
  const db = chief.services?.db as Firestore | undefined;
  const app = chief.services?.app;
  const authMode = chief.authMode;
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [accountsReady, setAccountsReady] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);
  const [useFirestore, setUseFirestore] = useState(false);

  // Subscribe to Firestore accounts when signed in with Firebase
  useEffect(() => {
    if (!uid) {
      setAccounts([]);
      setAccountsReady(false);
      setUseFirestore(false);
      return;
    }

    if (authMode === "firebase" && db) {
      setAccountsReady(false);
      const unsub = onSnapshot(
        collection(db, `users/${uid}/accounts`),
        (snap) => {
          const rows: ConnectedAccount[] = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as AccountDoc),
          }));
          setAccounts(rows);
          setUseFirestore(true);
          setAccountsReady(true);
          saveLocalAccounts(uid, rows);
        },
        () => {
          // Fallback to local cache if rules/offline
          setAccounts(loadLocalAccounts(uid));
          setUseFirestore(false);
          setAccountsReady(true);
        },
      );
      return () => unsub();
    }

    setAccounts(loadLocalAccounts(uid));
    setUseFirestore(false);
    setAccountsReady(true);
  }, [uid, authMode, db]);

  useEffect(() => {
    if (!uid || !accountsReady || useFirestore) return;
    saveLocalAccounts(uid, accounts);
  }, [uid, accounts, accountsReady, useFirestore]);

  // After OAuth redirect: ?connected=1 → sync
  useEffect(() => {
    if (!uid || !app || authMode !== "firebase") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("connected") !== "1") return;
    const accountId = params.get("accountId") ?? undefined;
    params.delete("connected");
    params.delete("accountId");
    params.delete("oauth_error");
    const next = `${window.location.pathname}${params.toString() ? `?${params}` : ""}${window.location.hash}`;
    window.history.replaceState({}, "", next);
    void (async () => {
      try {
        setSyncing(true);
        setLastSyncError(null);
        await callSyncAccounts(app, accountId);
      } catch (e) {
        setLastSyncError(e instanceof Error ? e.message : String(e));
      } finally {
        setSyncing(false);
      }
    })();
  }, [uid, app, authMode]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const err = params.get("oauth_error");
    if (!err) return;
    setLastSyncError(decodeURIComponent(err));
    params.delete("oauth_error");
    const next = `${window.location.pathname}${params.toString() ? `?${params}` : ""}${window.location.hash}`;
    window.history.replaceState({}, "", next);
  }, []);

  const hasLiveAccounts = useMemo(
    () =>
      accounts.some(
        (a) =>
          (a.provider === "google" || a.provider === "microsoft") && isLiveSecretRef(a.secretRef),
      ),
    [accounts],
  );

  const connectDemo = useCallback(
    (provider: AdapterId, email: string) => {
      const id = `acc_${provider}_${Date.now().toString(36)}`;
      const docDraft = createAccountDraft({
        provider,
        email,
        secretRef: `sm://users/${uid ?? "demo"}/${provider}/${id}`,
      });
      const row: ConnectedAccount = { id, ...docDraft };
      setAccounts((prev) => [...prev, row]);
      chief.appendSecurityEvent({
        type: "account_connected",
        summary: `Connected ${provider} · ${email}`,
        accountId: id,
      });
      return row;
    },
    [chief, uid],
  );

  const addAnother = useCallback(
    async (provider: AdapterId) => {
      if (provider === "ics-fallback") {
        const n = accounts.filter((a) => a.provider === provider).length;
        return connectDemo(provider, demoEmail(provider, n));
      }
      // Production OAuth when Firebase-authenticated
      if (authMode === "firebase" && app) {
        const useEmu = import.meta.env.VITE_USE_FUNCTIONS_EMULATOR === "1";
        try {
          const { authorizeUrl } = await callStartOAuth(
            app,
            provider === "microsoft" ? "microsoft" : "google",
          );
          window.location.assign(authorizeUrl);
          return null;
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          setLastSyncError(msg);
          // Live/emulator path: surface the error (do not silently fake-connect).
          if (useEmu || hasLiveAccounts) return null;
          // Offline pitch without Functions: keep demo connect.
          const n = accounts.filter((a) => a.provider === provider).length;
          return connectDemo(provider, demoEmail(provider, n));
        }
      }
      const n = accounts.filter((a) => a.provider === provider).length;
      return connectDemo(provider, demoEmail(provider, n));
    },
    [accounts, connectDemo, authMode, app, hasLiveAccounts],
  );

  const setPaused = useCallback(
    async (id: string, paused: boolean) => {
      setAccounts((prev) =>
        prev.map((a) =>
          a.id === id ? { ...a, paused, status: paused ? a.status : "connected" } : a,
        ),
      );
      if (authMode === "firebase" && app && hasLiveAccounts) {
        try {
          await callSetAccountPaused(app, id, paused);
        } catch {
          if (db) {
            await updateDoc(doc(db, `users/${uid}/accounts/${id}`), { paused }).catch(() => undefined);
          }
        }
      } else if (db && useFirestore && uid) {
        await updateDoc(doc(db, `users/${uid}/accounts/${id}`), { paused }).catch(() => undefined);
      }
    },
    [authMode, app, hasLiveAccounts, db, useFirestore, uid],
  );

  const reconnect = useCallback(
    async (id: string) => {
      const acc = accounts.find((a) => a.id === id);
      if (!acc) return;
      if (
        (acc.provider === "google" || acc.provider === "microsoft") &&
        authMode === "firebase" &&
        app &&
        (acc.status === "needs_reauth" || isLiveSecretRef(acc.secretRef))
      ) {
        await addAnother(acc.provider);
        return;
      }
      setAccounts((prev) =>
        prev.map((a) =>
          a.id === id
            ? {
                ...a,
                status: "connected",
                paused: false,
                lastError: undefined,
                lastSyncAt: new Date().toISOString(),
              }
            : a,
        ),
      );
    },
    [accounts, authMode, app, addAnother],
  );

  const disconnect = useCallback(
    async (id: string) => {
      const acc = accounts.find((a) => a.id === id);
      if (!acc) return null;
      const receipt = disconnectReceipt(id, acc);
      if (authMode === "firebase" && app && isLiveSecretRef(acc.secretRef)) {
        try {
          await callDisconnectAccount(app, id);
        } catch (e) {
          setLastSyncError(e instanceof Error ? e.message : String(e));
          return null;
        }
      } else {
        setAccounts((prev) => prev.filter((a) => a.id !== id));
      }
      chief.appendSecurityEvent({
        type: "account_disconnected",
        summary: receipt.summary,
        accountId: id,
      });
      chief.appendSecurityEvent({
        type: "data_deleted",
        summary: `Deletion receipt for ${acc.email}`,
        accountId: id,
        meta: { receiptAt: receipt.deletedAt },
      });
      return receipt;
    },
    [accounts, chief, authMode, app],
  );

  const setForwardFallback = useCallback(
    (address: string) => connectDemo("ics-fallback", address),
    [connectDemo],
  );

  const syncNow = useCallback(
    async (accountId?: string) => {
      if (!app || authMode !== "firebase") {
        setLastSyncError("Sign in with Firebase to sync live accounts");
        return;
      }
      setSyncing(true);
      setLastSyncError(null);
      try {
        const res = await callSyncAccounts(app, accountId);
        const failed = res.results.filter((r) => !r.ok);
        if (failed.length) {
          setLastSyncError(failed.map((f) => f.error ?? f.accountId).join("; "));
        }
      } catch (e) {
        setLastSyncError(e instanceof Error ? e.message : String(e));
      } finally {
        setSyncing(false);
      }
    },
    [app, authMode],
  );

  // Pull from Google/Outlook while the app is open — edits there are not push/webhooks yet.
  useEffect(() => {
    if (!hasLiveAccounts || authMode !== "firebase" || !app) return;
    const run = () => {
      void syncNow();
    };
    run();
    const interval = window.setInterval(run, 120_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") run();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [hasLiveAccounts, authMode, app, syncNow]);

  const value = useMemo(
    () => ({
      accounts,
      accountsReady,
      hasLiveAccounts,
      syncing,
      lastSyncError,
      connectDemo,
      addAnother,
      setPaused,
      reconnect,
      disconnect,
      setForwardFallback,
      syncNow,
    }),
    [
      accounts,
      accountsReady,
      hasLiveAccounts,
      syncing,
      lastSyncError,
      connectDemo,
      addAnother,
      setPaused,
      reconnect,
      disconnect,
      setForwardFallback,
      syncNow,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAccounts(): AccountsApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAccounts requires AccountsProvider");
  return ctx;
}
