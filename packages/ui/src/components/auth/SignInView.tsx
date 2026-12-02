import { HACKATHON_DEMO_ACCOUNT } from "@chief/core";
import { useState } from "react";
import { useChief } from "../../state/ChiefProvider.tsx";

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

type AuthPanel = "sign-in" | "create" | "forgot";

export function SignInView({ hasRealFirebase }: { hasRealFirebase: boolean }) {
  const chief = useChief();
  const [panel, setPanel] = useState<AuthPanel>("sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  function clearMessages() {
    if (error) setError(null);
    if (info) setInfo(null);
  }

  function switchPanel(next: AuthPanel) {
    setPanel(next);
    setError(null);
    setInfo(null);
  }

  function signInWithEmailFlow() {
    const trimmed = email.trim();
    if (!isValidEmail(trimmed)) {
      setError("Enter a valid email address.");
      return;
    }
    if (password.length < 6) {
      setError("Enter your password (at least 6 characters).");
      return;
    }

    if (hasRealFirebase) {
      void run(() => chief.signInEmail(trimmed, password));
      return;
    }

    void run(() => chief.enterDemoWithEmail(trimmed, password));
  }

  function createAccountFlow() {
    const first = firstName.trim();
    const last = lastName.trim();
    const trimmed = email.trim();

    if (first.length < 1) {
      setError("Enter your first name.");
      return;
    }
    if (last.length < 1) {
      setError("Enter your surname.");
      return;
    }
    if (!isValidEmail(trimmed)) {
      setError("Enter a valid email address.");
      return;
    }
    if (password.length < 6) {
      setError("Choose a password with at least 6 characters.");
      return;
    }

    if (hasRealFirebase) {
      void run(() => chief.registerEmail(trimmed, password, `${first} ${last}`));
      return;
    }

    void run(() =>
      chief.enterDemoWithProfile({
        firstName: first,
        lastName: last,
        email: trimmed,
        password,
      }),
    );
  }

  function forgotPasswordFlow() {
    const trimmed = email.trim();
    if (!isValidEmail(trimmed)) {
      setError("Enter the email for your account.");
      return;
    }
    void run(async () => {
      const message = await chief.requestPasswordReset(trimmed);
      setInfo(message);
    });
  }

  if (panel === "forgot") {
    return (
      <section className="auth-screen" aria-label="Reset password">
        <header className="auth-hero">
          <span className="chief-eyebrow">Chief</span>
          <h1 className="screen-title">Reset password</h1>
          <p className="screen-sub">We’ll help you get back into your account.</p>
        </header>
        <div className="auth-stack">
          <label className="auth-field">
            Email
            <input
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                clearMessages();
              }}
              placeholder="you@example.com"
            />
          </label>
          <button
            type="button"
            className="auth-btn auth-btn--primary"
            disabled={busy}
            onClick={forgotPasswordFlow}
          >
            Reset password
          </button>
          <p className="auth-switch">
            <button type="button" className="auth-text-link" disabled={busy} onClick={() => switchPanel("sign-in")}>
              Back to sign in
            </button>
          </p>
        </div>
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
        {info && (
          <p className="auth-info" role="status">
            {info}
          </p>
        )}
      </section>
    );
  }

  if (panel === "create") {
    return (
      <section className="auth-screen" aria-label="Create account">
        <header className="auth-hero">
          <span className="chief-eyebrow">Chief</span>
          <h1 className="screen-title">Create account</h1>
          <p className="screen-sub">Your data stays isolated under your own account.</p>
        </header>

        <div className="auth-stack">
          <label className="auth-field">
            First name
            <input
              type="text"
              autoComplete="given-name"
              value={firstName}
              onChange={(e) => {
                setFirstName(e.target.value);
                clearMessages();
              }}
              placeholder="Jordan"
            />
          </label>
          <label className="auth-field">
            Surname
            <input
              type="text"
              autoComplete="family-name"
              value={lastName}
              onChange={(e) => {
                setLastName(e.target.value);
                clearMessages();
              }}
              placeholder="Lee"
            />
          </label>
          <label className="auth-field">
            Email
            <input
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                clearMessages();
              }}
              placeholder="you@example.com"
            />
          </label>
          <label className="auth-field">
            Password
            <input
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                clearMessages();
              }}
              placeholder="At least 6 characters"
            />
          </label>
          <button
            type="button"
            className="auth-btn auth-btn--primary"
            disabled={busy}
            onClick={createAccountFlow}
          >
            Create account
          </button>
          <p className="auth-switch">
            Already have an account?{" "}
            <button type="button" className="auth-text-link" disabled={busy} onClick={() => switchPanel("sign-in")}>
              Sign in
            </button>
          </p>
        </div>

        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
      </section>
    );
  }

  return (
    <section className="auth-screen" aria-label="Sign in">
      <header className="auth-hero">
        <span className="chief-eyebrow">Chief</span>
        <h1 className="screen-title">Sign in</h1>
        <p className="screen-sub">
          Each athlete gets an isolated account and connects their own mail. Use the demo athlete, or
          sign in with your email.
        </p>
      </header>

      <div className="auth-stack">
        <p className="auth-demo-label">Pitch demo</p>
        <button
          type="button"
          className="auth-btn auth-btn--primary"
          disabled={busy}
          onClick={() => chief.enterDemo()}
        >
          Continue as {HACKATHON_DEMO_ACCOUNT.label}
        </button>
      </div>

      <div className="auth-stack">
        <p className="auth-demo-label">Your account</p>
        {hasRealFirebase && (
          <>
            <button
              type="button"
              className="auth-btn"
              disabled={busy}
              onClick={() => run(() => chief.signInGoogle())}
            >
              Sign in with Google
            </button>
            <button
              type="button"
              className="auth-btn"
              disabled={busy}
              onClick={() => run(() => chief.signInMicrosoft())}
            >
              Sign in with Microsoft
            </button>
            <div className="auth-divider">or email</div>
          </>
        )}
        <label className="auth-field">
          Email
          <input
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              clearMessages();
            }}
            placeholder="you@example.com"
          />
        </label>
        <label className="auth-field">
          Password
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              clearMessages();
            }}
          />
        </label>
        <button
          type="button"
          className="auth-btn auth-btn--primary"
          disabled={busy}
          onClick={signInWithEmailFlow}
        >
          Sign in with email
        </button>
        <p className="auth-switch">
          <button type="button" className="auth-text-link" disabled={busy} onClick={() => switchPanel("forgot")}>
            Forgot password?
          </button>
        </p>
        <p className="auth-switch">
          Don&apos;t have an account yet?{" "}
          <button type="button" className="auth-text-link" disabled={busy} onClick={() => switchPanel("create")}>
            Create
          </button>
        </p>
      </div>

      {error && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}
      {info && (
        <p className="auth-info" role="status">
          {info}
        </p>
      )}
    </section>
  );
}
