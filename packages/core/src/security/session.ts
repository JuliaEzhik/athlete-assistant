import { DEFAULT_SETTINGS } from "../model.ts";

export interface SessionLockState {
  locked: boolean;
  lastActiveAt: number;
  lockAfterMs: number;
}

export function lockAfterMs(sessionLockMinutes?: number): number {
  const mins = sessionLockMinutes ?? DEFAULT_SETTINGS.sessionLockMinutes;
  return Math.max(1, mins) * 60_000;
}

export function shouldAutoLock(lastActiveAt: number, now: number, sessionLockMinutes?: number): boolean {
  return now - lastActiveAt >= lockAfterMs(sessionLockMinutes);
}

/** Demo device fingerprint (not a crypto attestation). */
export function deviceFingerprint(): string {
  if (typeof navigator === "undefined") return "server";
  const raw = [
    navigator.userAgent,
    navigator.language,
    String(screen?.width ?? 0),
    String(screen?.height ?? 0),
  ].join("|");
  let h = 0;
  for (let i = 0; i < raw.length; i++) h = (Math.imul(31, h) + raw.charCodeAt(i)) | 0;
  return `dev_${Math.abs(h).toString(36)}`;
}

export function verifyUnlockPin(entered: string, expected?: string): boolean {
  if (!expected) return false;
  return entered.trim() === expected.trim();
}
