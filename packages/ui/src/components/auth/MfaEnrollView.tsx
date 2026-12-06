import { useState } from "react";
import { useChief } from "../../state/ChiefProvider.tsx";

/** Demo TOTP gate — real Firebase MFA enrolls via TotpMultiFactorGenerator when configured. */
export function MfaEnrollView() {
  const chief = useChief();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);

  return (
    <section className="auth-screen" aria-label="Two-step verification">
      <header className="auth-hero">
        <span className="chief-eyebrow">Security</span>
        <h1 className="screen-title">2-step verification</h1>
        <p className="screen-sub">
          One-time local gate before the app unlocks. Firebase authenticator enroll is optional for now.
        </p>
      </header>

      <div className="auth-stack">
        <div className="auth-totp-card">
          <p className="empty-hint">
            Enter <code>000000</code> (or any 6 identical digits), then <strong>Verify & continue</strong>.
            Do not use “Back to sign in” unless you want to sign out completely.
          </p>
        </div>
        <label className="auth-field">
          Authenticator code
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            placeholder="000000"
          />
        </label>
        <button
          type="button"
          className="auth-btn auth-btn--primary"
          onClick={() => {
            if (!chief.completeDemoMfa(code)) {
              setError("Invalid code — try 000000 in demo mode.");
              return;
            }
            setError(null);
          }}
        >
          Verify & continue
        </button>
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
        <button type="button" className="auth-btn auth-btn--ghost" onClick={() => void chief.signOut()}>
          Back to sign in
        </button>
      </div>
    </section>
  );
}
