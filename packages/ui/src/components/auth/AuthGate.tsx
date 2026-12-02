import type { ReactNode } from "react";
import { useChief } from "../../state/ChiefProvider.tsx";
import { MfaEnrollView } from "./MfaEnrollView.tsx";
import { SessionLockOverlay } from "./SessionLockOverlay.tsx";
import { SignInView } from "./SignInView.tsx";

export function AuthGate({
  children,
  hasRealFirebase,
}: {
  children: ReactNode;
  hasRealFirebase: boolean;
}) {
  const chief = useChief();

  if (!chief.authReady) {
    return <div className="chief-loading">Loading…</div>;
  }

  if (!chief.uid) {
    return <SignInView hasRealFirebase={hasRealFirebase} />;
  }

  if (!chief.mfaSatisfied) {
    return <MfaEnrollView />;
  }

  return (
    <>
      {chief.newDeviceBanner && (
        <div className="auth-banner" role="status">
          <span>{chief.newDeviceBanner}</span>
          <button type="button" className="msg-move" onClick={chief.dismissNewDeviceBanner}>
            Dismiss
          </button>
        </div>
      )}
      {children}
      <SessionLockOverlay />
    </>
  );
}
