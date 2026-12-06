import { useState } from "react";
import { useAccounts } from "../../state/AccountsProvider.tsx";
import { useChief } from "../../state/ChiefProvider.tsx";
import { AccountCard } from "./AccountCard.tsx";

const STEPS = ["Google", "Microsoft", "Forwarded invites", "Briefing"] as const;

export function OnboardingView({ onDone }: { onDone: () => void }) {
  const accounts = useAccounts();
  const chief = useChief();
  const [step, setStep] = useState(0);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const google = accounts.accounts.filter((a) => a.provider === "google");
  const microsoft = accounts.accounts.filter((a) => a.provider === "microsoft");
  const ics = accounts.accounts.filter((a) => a.provider === "ics-fallback");

  return (
    <section className="screen" aria-label="Connect accounts">
      <header className="screen-head">
        <span className="chief-eyebrow">
          Step {step + 1} of {STEPS.length}
        </span>
        <h1 className="screen-title">Connect accounts</h1>
        <p className="screen-sub">OAuth tokens stay on the server. The phone never sees refresh tokens.</p>
      </header>

      <div className="onboard-steps" role="list">
        {STEPS.map((label, i) => (
          <span key={label} className={`onboard-step${i === step ? " is-active" : ""}${i < step ? " is-done" : ""}`}>
            {label}
          </span>
        ))}
      </div>

      {step === 0 && (
        <div className="stack">
          <p className="empty-hint">Connect Gmail + Google Calendar (read mail, read/write calendar).</p>
          {google.map((a) => (
            <AccountCard
              key={a.id}
              account={a}
              onReconnect={() => void accounts.reconnect(a.id)}
              onPause={() => void accounts.setPaused(a.id, !a.paused)}
              onDisconnect={() => {
                void accounts.disconnect(a.id).then((r) => {
                  if (r) setReceipt(r.summary);
                });
              }}
            />
          ))}
          <button
            type="button"
            className="auth-btn auth-btn--primary"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void accounts.addAnother("google").finally(() => setBusy(false));
            }}
          >
            {google.length ? "Add another Google account" : "Connect Google"}
          </button>
        </div>
      )}

      {step === 1 && (
        <div className="stack">
          <p className="empty-hint">Connect Outlook mail + calendar (or skip if IT blocks admin consent).</p>
          {microsoft.map((a) => (
            <AccountCard
              key={a.id}
              account={a}
              onReconnect={() => void accounts.reconnect(a.id)}
              onPause={() => void accounts.setPaused(a.id, !a.paused)}
              onDisconnect={() => {
                void accounts.disconnect(a.id).then((r) => {
                  if (r) setReceipt(r.summary);
                });
              }}
            />
          ))}
          <button
            type="button"
            className="auth-btn auth-btn--primary"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void accounts.addAnother("microsoft").finally(() => setBusy(false));
            }}
          >
            {microsoft.length ? "Add another Microsoft account" : "Connect Microsoft"}
          </button>
        </div>
      )}

      {step === 2 && (
        <div className="stack">
          <p className="empty-hint">
            Fallback: forward invites to a dedicated address. We parse `.ics` the same way as Graph.
          </p>
          {ics.map((a) => (
            <AccountCard
              key={a.id}
              account={a}
              onReconnect={() => void accounts.reconnect(a.id)}
              onPause={() => void accounts.setPaused(a.id, !a.paused)}
              onDisconnect={() => {
                void accounts.disconnect(a.id).then((r) => {
                  if (r) setReceipt(r.summary);
                });
              }}
            />
          ))}
          <button
            type="button"
            className="auth-btn auth-btn--primary"
            onClick={() => accounts.setForwardFallback(`invites+${chief.uid}@chief-forward.example`)}
          >
            {ics.length ? "Add another fallback address" : "Set up forwarded-invites address"}
          </button>
        </div>
      )}

      {step === 3 && (
        <div className="stack">
          <p className="empty-hint">Where should morning briefings land?</p>
          <button
            type="button"
            className={`auth-btn${chief.settings.briefingChannel === "app" ? " auth-btn--primary" : ""}`}
            onClick={() => chief.updateSettings({ briefingChannel: "app" })}
          >
            App push
          </button>
          <button
            type="button"
            className={`auth-btn${chief.settings.briefingChannel === "telegram" ? " auth-btn--primary" : ""}`}
            onClick={() => chief.updateSettings({ briefingChannel: "telegram" })}
          >
            Telegram (optional later)
          </button>
        </div>
      )}

      {(receipt || accounts.lastSyncError) && (
        <p className="auth-error" role="status">
          {receipt ?? accounts.lastSyncError}
        </p>
      )}

      <div className="onboard-nav">
        <button type="button" className="auth-btn auth-btn--ghost" disabled={step === 0} onClick={() => setStep((s) => s - 1)}>
          Back
        </button>
        {step < STEPS.length - 1 ? (
          <button type="button" className="auth-btn auth-btn--primary" onClick={() => setStep((s) => s + 1)}>
            Continue
          </button>
        ) : (
          <button
            type="button"
            className="auth-btn auth-btn--primary"
            onClick={() => {
              chief.setOnboardingComplete(true);
              onDone();
            }}
          >
            Finish
          </button>
        )}
      </div>
    </section>
  );
}
