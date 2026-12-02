import type { ConnectedAccount } from "../../state/AccountsProvider.tsx";

const PROVIDER_LABEL: Record<string, string> = {
  google: "Google",
  microsoft: "Microsoft",
  "ics-fallback": "Forwarded invites",
};

export function AccountCard({
  account,
  onReconnect,
  onPause,
  onDisconnect,
}: {
  account: ConnectedAccount;
  onReconnect: () => void;
  onPause: () => void;
  onDisconnect: () => void;
}) {
  const status =
    account.paused ? "Paused" : account.status === "connected" ? "Connected" : account.status === "needs_reauth" ? "Needs reconnect" : "Error";

  return (
    <article className="account-card" data-provider={account.provider} data-status={account.status}>
      <header className="account-card-top">
        <div>
          <strong>{PROVIDER_LABEL[account.provider] ?? account.provider}</strong>
          <p className="account-email">{account.email}</p>
        </div>
        <span className="msg-chip" data-tone={account.paused || account.status !== "connected" ? "warn" : undefined}>
          {status}
        </span>
      </header>
      <ul className="account-perms">
        {account.permissionsPlain.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
      <p className="account-meta">
        Last sync:{" "}
        {account.lastSyncAt
          ? new Date(account.lastSyncAt).toLocaleString(undefined, {
              month: "short",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            })
          : "Never"}
      </p>
      <div className="account-actions">
        <button type="button" className="msg-move" onClick={onReconnect}>
          Reconnect
        </button>
        <button type="button" className="msg-move" onClick={onPause}>
          {account.paused ? "Resume sync" : "Pause sync"}
        </button>
        <button type="button" className="msg-move" onClick={onDisconnect}>
          Disconnect
        </button>
      </div>
    </article>
  );
}
