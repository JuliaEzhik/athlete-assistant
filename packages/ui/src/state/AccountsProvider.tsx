import {
  createAccountDraft,
  disconnectReceipt,
  type AccountDoc,
  type AdapterId,
  type DisconnectReceipt,
} from "@chief/core";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useChief } from "./ChiefProvider.tsx";

export interface ConnectedAccount extends AccountDoc {
  id: string;
}

interface AccountsApi {
  accounts: ConnectedAccount[];
  accountsReady: boolean;
  connectDemo: (provider: AdapterId, email: string) => ConnectedAccount;
  addAnother: (provider: AdapterId) => ConnectedAccount;
  setPaused: (id: string, paused: boolean) => void;
  reconnect: (id: string) => void;
  disconnect: (id: string) => DisconnectReceipt | null;
  setForwardFallback: (address: string) => ConnectedAccount;
}

const Ctx = createContext<AccountsApi | null>(null);

function accountsStorageKey(uid: string): string {
  return `chief.accounts.${uid}`;
}

function loadAccounts(uid: string): ConnectedAccount[] {
  try {
    const raw = localStorage.getItem(accountsStorageKey(uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ConnectedAccount[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveAccounts(uid: string, accounts: ConnectedAccount[]): void {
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

export function AccountsProvider({ children }: { children: ReactNode }) {
  const chief = useChief();
  const uid = chief.uid;
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [accountsReady, setAccountsReady] = useState(false);

  useEffect(() => {
    if (!uid) {
      setAccounts([]);
      setAccountsReady(false);
      return;
    }
    setAccountsReady(false);
    setAccounts(loadAccounts(uid));
    setAccountsReady(true);
  }, [uid]);

  useEffect(() => {
    if (!uid || !accountsReady) return;
    saveAccounts(uid, accounts);
  }, [uid, accounts, accountsReady]);

  const connectDemo = useCallback(
    (provider: AdapterId, email: string) => {
      const id = `acc_${provider}_${Date.now().toString(36)}`;
      const doc = createAccountDraft({
        provider,
        email,
        secretRef: `sm://users/${uid ?? "demo"}/${provider}/${id}`,
      });
      const row: ConnectedAccount = { id, ...doc };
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
    (provider: AdapterId) => {
      const n = accounts.filter((a) => a.provider === provider).length;
      return connectDemo(provider, demoEmail(provider, n));
    },
    [accounts, connectDemo],
  );

  const setPaused = useCallback((id: string, paused: boolean) => {
    setAccounts((prev) =>
      prev.map((a) => (a.id === id ? { ...a, paused, status: paused ? a.status : "connected" } : a)),
    );
  }, []);

  const reconnect = useCallback((id: string) => {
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
  }, []);

  const disconnect = useCallback(
    (id: string) => {
      const acc = accounts.find((a) => a.id === id);
      if (!acc) return null;
      const receipt = disconnectReceipt(id, acc);
      setAccounts((prev) => prev.filter((a) => a.id !== id));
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
    [accounts, chief],
  );

  const setForwardFallback = useCallback(
    (address: string) => connectDemo("ics-fallback", address),
    [connectDemo],
  );

  const value = useMemo(
    () => ({
      accounts,
      accountsReady,
      connectDemo,
      addAnother,
      setPaused,
      reconnect,
      disconnect,
      setForwardFallback,
    }),
    [
      accounts,
      accountsReady,
      connectDemo,
      addAnother,
      setPaused,
      reconnect,
      disconnect,
      setForwardFallback,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAccounts(): AccountsApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAccounts requires AccountsProvider");
  return ctx;
}
