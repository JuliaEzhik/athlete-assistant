import { useState } from "react";
import { useChief } from "../../state/ChiefProvider.tsx";

export function SessionLockOverlay() {
  const chief = useChief();
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (!chief.locked) return null;

  return (
    <div className="session-lock" role="dialog" aria-modal="true" aria-label="Session locked">
      <div className="session-lock-card">
        <h2>Locked</h2>
        <p>Re-enter your PIN (biometric unlock when the browser supports WebAuthn).</p>
        <label className="auth-field">
          PIN
          <input
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                if (!chief.unlockWithPin(pin)) setError("Wrong PIN");
                else setError(null);
              }
            }}
          />
        </label>
        <button
          type="button"
          className="auth-btn auth-btn--primary"
          onClick={() => {
            if (!chief.unlockWithPin(pin)) setError("Wrong PIN");
            else {
              setError(null);
              setPin("");
            }
          }}
        >
          Unlock
        </button>
        {error && <p className="auth-error">{error}</p>}
        <button type="button" className="auth-btn auth-btn--ghost" onClick={() => void chief.signOut()}>
          Sign out
        </button>
      </div>
    </div>
  );
}
