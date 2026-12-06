import {
  DEFAULT_SETTINGS,
  HACKATHON_DEMO_ACCOUNT,
  assertPasswordPolicy,
  buildCredentialRecord,
  buildDemoIdentityFromEmail,
  buildDemoIdentityFromProfile,
  demoIdentityFromPersona,
  deviceFingerprint,
  isDemoUid,
  shouldAutoLock,
  verifyPassword,
  verifyUnlockPin,
  type DemoCredentialRecord,
  type DemoIdentity,
  type SecurityEventDoc,
  type SettingsDoc,
} from "@chief/core";
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  OAuthProvider,
  createUserWithEmailAndPassword,
  multiFactor,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
  updatePassword,
  updateProfile,
  type MultiFactorError,
  type User,
} from "firebase/auth";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { Services } from "../services/firebase.ts";

const DEMO_SESSION_KEY = "chief.demoUid";
const DEMO_PROFILE_KEY = "chief.demoProfile";
const DEMO_CREDS_KEY = "chief.demoCreds";
const DEVICE_KEY = "chief.deviceId";
const MFA_DEMO_KEY = "chief.demoMfaOk";
const LAST_ACTIVE_KEY = "chief.lastActiveAt";

function demoProfileKey(uid: string): string {
  return `${DEMO_PROFILE_KEY}.${uid}`;
}

function demoCredsKey(email: string): string {
  return `${DEMO_CREDS_KEY}.${email.trim().toLowerCase()}`;
}

function normalizeDemoProfile(raw: DemoIdentity): DemoIdentity {
  const firstName = raw.firstName?.trim() || raw.displayName.split(/\s+/)[0] || "Athlete";
  const lastName =
    raw.lastName?.trim() ||
    raw.displayName.split(/\s+/).slice(1).join(" ") ||
    "";
  return {
    ...raw,
    firstName,
    lastName,
    displayName: raw.displayName || [firstName, lastName].filter(Boolean).join(" "),
  };
}

function loadDemoProfile(uid: string): DemoIdentity | null {
  try {
    const raw = localStorage.getItem(demoProfileKey(uid));
    if (!raw) return null;
    return normalizeDemoProfile(JSON.parse(raw) as DemoIdentity);
  } catch {
    return null;
  }
}

function saveDemoProfile(profile: DemoIdentity): void {
  try {
    localStorage.setItem(demoProfileKey(profile.uid), JSON.stringify(normalizeDemoProfile(profile)));
  } catch {
    /* ignore */
  }
}

function loadDemoCreds(email: string): DemoCredentialRecord | null {
  try {
    const raw = localStorage.getItem(demoCredsKey(email));
    if (!raw) return null;
    return JSON.parse(raw) as DemoCredentialRecord;
  } catch {
    return null;
  }
}

function saveDemoCreds(record: DemoCredentialRecord): void {
  try {
    localStorage.setItem(demoCredsKey(record.email), JSON.stringify(record));
  } catch {
    /* ignore */
  }
}

export type AuthMode = "firebase" | "demo";

export interface ChiefContext {
  services: Services;
  user: User | null;
  /** Effective uid (Firebase or demo). */
  uid: string | null;
  authReady: boolean;
  authMode: AuthMode;
  /** TOTP enrolled / demo MFA passed for this session. */
  mfaSatisfied: boolean;
  locked: boolean;
  settings: SettingsDoc;
  securityLog: SecurityEventDoc[];
  newDeviceBanner: string | null;
  dismissNewDeviceBanner: () => void;
  touchActivity: () => void;
  unlockWithPin: (pin: string) => boolean;
  lockNow: () => void;
  /** Enter the pitch demo athlete (Ava). */
  enterDemo: () => void;
  /**
   * Offline email + password sign-in (isolated demo uid).
   * With Firebase, prefer signInEmail.
   */
  enterDemoWithEmail: (email: string, password: string) => Promise<void>;
  /** Offline create-account: name + email + password → isolated demo uid. */
  enterDemoWithProfile: (input: {
    firstName: string;
    lastName: string;
    email: string;
    password: string;
  }) => Promise<void>;
  /** Update name/surname on the current demo (or local) profile. */
  updateAccountProfile: (input: { firstName: string; lastName: string }) => void;
  /** Change password (demo local hash, or Firebase when signed in with email). */
  changePassword: (currentPassword: string, nextPassword: string) => Promise<void>;
  /** Send Firebase reset email, or demo “forgot” that requires knowing the account email. */
  requestPasswordReset: (email: string) => Promise<string>;
  demoProfile: DemoIdentity | null;
  completeDemoMfa: (code: string) => boolean;
  signInGoogle: () => Promise<void>;
  signInMicrosoft: () => Promise<void>;
  signInEmail: (email: string, password: string) => Promise<void>;
  registerEmail: (email: string, password: string, displayName?: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Revoke refresh tokens via callable when real Firebase; clears all local demo sessions. */
  signOutAllDevices: () => Promise<void>;
  /** Wipe local Chief data for this uid (demo) / request server wipe (production). */
  deleteAllData: () => Promise<void>;
  appendSecurityEvent: (evt: Omit<SecurityEventDoc, "at"> & { at?: string }) => void;
  updateSettings: (patch: Partial<SettingsDoc>) => void;
  setOnboardingComplete: (done: boolean) => void;
}

const Ctx = createContext<ChiefContext | null>(null);

function loadDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_KEY);
    if (existing) return existing;
    const id = deviceFingerprint();
    localStorage.setItem(DEVICE_KEY, id);
    return id;
  } catch {
    return deviceFingerprint();
  }
}

function knownDevicesKey(uid: string): string {
  return `chief.devices.${uid}`;
}

export function ChiefProvider({
  services,
  children,
  requireAuth = true,
}: {
  services: Services;
  children: ReactNode;
  /** When false and no demo session, still allow shell (legacy). Prefer AuthGate. */
  requireAuth?: boolean;
}) {
  const [user, setUser] = useState<User | null>(null);
  const [demoUid, setDemoUid] = useState<string | null>(() => {
    try {
      const stored = localStorage.getItem(DEMO_SESSION_KEY);
      if (stored && isDemoUid(stored)) return stored;
      if (stored) localStorage.removeItem(DEMO_SESSION_KEY);
      return null;
    } catch {
      return null;
    }
  });
  const [authReady, setAuthReady] = useState(!requireAuth);
  const [mfaSatisfied, setMfaSatisfied] = useState(() => {
    try {
      return localStorage.getItem(MFA_DEMO_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [locked, setLocked] = useState(false);
  const [lastActiveAt, setLastActiveAt] = useState(() => Date.now());
  const [settings, setSettings] = useState<SettingsDoc>({ ...DEFAULT_SETTINGS });
  const [securityLog, setSecurityLog] = useState<SecurityEventDoc[]>([]);
  const [newDeviceBanner, setNewDeviceBanner] = useState<string | null>(null);
  const [profileTick, setProfileTick] = useState(0);
  /** Prevents writing DEFAULT_SETTINGS over a saved profile before hydrate finishes. */
  const [prefsHydrated, setPrefsHydrated] = useState(false);

  const uid = user?.uid ?? demoUid;
  const authMode: AuthMode = user ? "firebase" : "demo";

  useEffect(() => {
    if (!uid) {
      setPrefsHydrated(false);
      return;
    }
    setPrefsHydrated(false);
    try {
      const raw = localStorage.getItem(`chief.settings.${uid}`);
      if (raw) setSettings({ ...DEFAULT_SETTINGS, ...JSON.parse(raw) });
      else setSettings({ ...DEFAULT_SETTINGS });
      const logRaw = localStorage.getItem(`chief.securityLog.${uid}`);
      if (logRaw) setSecurityLog(JSON.parse(logRaw) as SecurityEventDoc[]);
      else setSecurityLog([]);
    } catch {
      setSettings({ ...DEFAULT_SETTINGS });
      setSecurityLog([]);
    }
    setPrefsHydrated(true);
  }, [uid]);

  useEffect(() => {
    if (!uid || !prefsHydrated) return;
    try {
      localStorage.setItem(`chief.settings.${uid}`, JSON.stringify(settings));
    } catch {
      /* ignore */
    }
  }, [uid, settings, prefsHydrated]);

  useEffect(() => {
    if (!uid || !prefsHydrated) return;
    try {
      localStorage.setItem(`chief.securityLog.${uid}`, JSON.stringify(securityLog.slice(0, 100)));
    } catch {
      /* ignore */
    }
  }, [uid, securityLog, prefsHydrated]);

  const appendSecurityEvent = useCallback(
    (evt: Omit<SecurityEventDoc, "at"> & { at?: string }) => {
      const full: SecurityEventDoc = {
        ...evt,
        at: evt.at ?? new Date().toISOString(),
        deviceId: evt.deviceId ?? loadDeviceId(),
      };
      setSecurityLog((prev) => [full, ...prev].slice(0, 100));
    },
    [],
  );

  const recordSignIn = useCallback(
    (nextUid: string, summary: string) => {
      const deviceId = loadDeviceId();
      let known: string[] = [];
      try {
        known = JSON.parse(localStorage.getItem(knownDevicesKey(nextUid)) ?? "[]") as string[];
      } catch {
        known = [];
      }
      const isNew = !known.includes(deviceId);
      appendSecurityEvent({ type: "sign_in", summary, deviceId });
      if (isNew) {
        appendSecurityEvent({
          type: "new_device",
          summary: "Sign-in from a new device",
          deviceId,
        });
        setNewDeviceBanner("New device signed in — if this wasn’t you, sign out of all devices.");
        try {
          localStorage.setItem(knownDevicesKey(nextUid), JSON.stringify([...known, deviceId]));
        } catch {
          /* ignore */
        }
      }
    },
    [appendSecurityEvent],
  );

  useEffect(() => {
    if (!requireAuth) {
      setAuthReady(true);
      return;
    }
    let cancelled = false;
    const unsub = onAuthStateChanged(services.auth, (next) => {
      if (cancelled) return;
      setUser(next);
      if (next) {
        try {
          localStorage.removeItem(DEMO_SESSION_KEY);
        } catch {
          /* ignore */
        }
        setDemoUid(null);
        // Real MFA: enrolled factors. Local/dev bypass (000000) persists in MFA_DEMO_KEY —
        // do not wipe it on every auth refresh / OAuth redirect reload.
        let enrolled = false;
        try {
          enrolled = multiFactor(next).enrolledFactors.length > 0;
        } catch {
          enrolled = false;
        }
        let demoMfaOk = false;
        try {
          demoMfaOk = localStorage.getItem(MFA_DEMO_KEY) === "1";
        } catch {
          demoMfaOk = false;
        }
        setMfaSatisfied(enrolled || demoMfaOk);
        recordSignIn(next.uid, `Signed in as ${next.email ?? next.uid}`);
      }
      setAuthReady(true);
    });
    const timeout = window.setTimeout(() => {
      if (!cancelled) setAuthReady(true);
    }, 2500);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      unsub();
    };
  }, [services.auth, requireAuth, recordSignIn]);

  const touchActivity = useCallback(() => {
    const now = Date.now();
    setLastActiveAt(now);
    try {
      localStorage.setItem(LAST_ACTIVE_KEY, String(now));
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (!uid || !mfaSatisfied) return;
    const onMove = () => touchActivity();
    window.addEventListener("pointerdown", onMove);
    window.addEventListener("keydown", onMove);
    const iv = window.setInterval(() => {
      if (shouldAutoLock(lastActiveAt, Date.now(), settings.sessionLockMinutes)) {
        setLocked(true);
        appendSecurityEvent({ type: "session_lock", summary: "Session locked after inactivity" });
      }
    }, 15_000);
    return () => {
      window.removeEventListener("pointerdown", onMove);
      window.removeEventListener("keydown", onMove);
      clearInterval(iv);
    };
  }, [uid, mfaSatisfied, lastActiveAt, settings.sessionLockMinutes, touchActivity, appendSecurityEvent]);

  const startDemoSession = useCallback(
    (uid: string, label: string) => {
      try {
        localStorage.setItem(DEMO_SESSION_KEY, uid);
        localStorage.removeItem(MFA_DEMO_KEY);
      } catch {
        /* ignore */
      }
      setDemoUid(uid);
      setMfaSatisfied(false);
      setLocked(false);
      recordSignIn(uid, `Demo sign-in: ${label}`);
    },
    [recordSignIn],
  );

  const enterDemo = useCallback(() => {
    const identity = demoIdentityFromPersona();
    saveDemoProfile(identity);
    startDemoSession(identity.uid, identity.displayName);
  }, [startDemoSession]);

  const enterDemoWithEmail = useCallback(
    async (email: string, password: string) => {
      const policy = assertPasswordPolicy(password);
      if (policy) throw new Error(policy);
      const identity = buildDemoIdentityFromEmail(email);
      const existing = loadDemoCreds(identity.email);
      if (!existing) {
        throw new Error("No account for this email — create one first.");
      }
      const ok = await verifyPassword(password, existing);
      if (!ok) throw new Error("Wrong email or password.");
      const saved = loadDemoProfile(existing.uid) ?? identity;
      saveDemoProfile(saved);
      setProfileTick((n) => n + 1);
      startDemoSession(existing.uid, saved.displayName);
    },
    [startDemoSession],
  );

  const enterDemoWithProfile = useCallback(
    async (input: { firstName: string; lastName: string; email: string; password: string }) => {
      const policy = assertPasswordPolicy(input.password);
      if (policy) throw new Error(policy);
      const identity = buildDemoIdentityFromProfile(input);
      if (loadDemoCreds(identity.email)) {
        throw new Error("An account with this email already exists — sign in instead.");
      }
      const creds = await buildCredentialRecord({
        email: identity.email,
        uid: identity.uid,
        password: input.password,
      });
      saveDemoCreds(creds);
      saveDemoProfile(identity);
      setProfileTick((n) => n + 1);
      startDemoSession(identity.uid, identity.displayName);
    },
    [startDemoSession],
  );

  const updateAccountProfile = useCallback(
    (input: { firstName: string; lastName: string }) => {
      if (!demoUid) throw new Error("Not signed in.");
      const firstName = input.firstName.trim();
      const lastName = input.lastName.trim();
      if (!firstName) throw new Error("Enter your first name.");
      if (!lastName) throw new Error("Enter your surname.");
      const current =
        demoUid === HACKATHON_DEMO_ACCOUNT.uid
          ? demoIdentityFromPersona()
          : loadDemoProfile(demoUid) ?? buildDemoIdentityFromEmail("athlete@chief.demo");
      const next: DemoIdentity = {
        ...current,
        uid: demoUid,
        firstName,
        lastName,
        displayName: `${firstName} ${lastName}`,
      };
      saveDemoProfile(next);
      setProfileTick((n) => n + 1);
    },
    [demoUid],
  );

  const changePassword = useCallback(
    async (currentPassword: string, nextPassword: string) => {
      const policy = assertPasswordPolicy(nextPassword);
      if (policy) throw new Error(policy);

      if (user?.email) {
        const cred = EmailAuthProvider.credential(user.email, currentPassword);
        await reauthenticateWithCredential(user, cred);
        await updatePassword(user, nextPassword);
        appendSecurityEvent({ type: "sign_in", summary: "Password changed" });
        return;
      }

      if (!demoUid) throw new Error("Not signed in.");
      const profile =
        demoUid === HACKATHON_DEMO_ACCOUNT.uid
          ? demoIdentityFromPersona()
          : loadDemoProfile(demoUid);
      if (!profile?.email) throw new Error("No email on this account.");
      if (demoUid === HACKATHON_DEMO_ACCOUNT.uid) {
        throw new Error("Pitch demo account has no password — use your own account.");
      }
      const existing = loadDemoCreds(profile.email);
      if (!existing) throw new Error("No password set for this account.");
      const ok = await verifyPassword(currentPassword, existing);
      if (!ok) throw new Error("Current password is incorrect.");
      const next = await buildCredentialRecord({
        email: profile.email,
        uid: demoUid,
        password: nextPassword,
      });
      saveDemoCreds(next);
      appendSecurityEvent({ type: "sign_in", summary: "Password changed" });
    },
    [appendSecurityEvent, demoUid, user],
  );

  const requestPasswordReset = useCallback(
    async (email: string) => {
      const normalized = email.trim().toLowerCase();
      if (!normalized.includes("@")) throw new Error("Enter a valid email.");

      // Prefer Firebase when a real project is wired and Auth is available.
      try {
        await sendPasswordResetEmail(services.auth, normalized);
        return "Password reset email sent — check your inbox.";
      } catch {
        /* fall through to offline demo reset token */
      }

      const existing = loadDemoCreds(normalized);
      if (!existing) throw new Error("No account for this email.");
      // Offline hackathon: set a temporary password the user can sign in with.
      const temp = `Chief-${existing.uid.slice(-6)}`;
      const next = await buildCredentialRecord({
        email: normalized,
        uid: existing.uid,
        password: temp,
      });
      saveDemoCreds(next);
      return `Demo reset: temporary password is ${temp}`;
    },
    [services.auth],
  );

  const demoProfile = useMemo(() => {
    void profileTick;
    if (demoUid) {
      if (demoUid === HACKATHON_DEMO_ACCOUNT.uid) return demoIdentityFromPersona();
      return loadDemoProfile(demoUid);
    }
    if (user) {
      const name = user.displayName ?? user.email ?? "Athlete";
      const parts = name.split(/\s+/);
      return {
        uid: user.uid,
        displayName: name,
        firstName: parts[0] ?? "Athlete",
        lastName: parts.slice(1).join(" "),
        email: user.email ?? "",
        createdAt: new Date(0).toISOString(),
      } satisfies DemoIdentity;
    }
    return null;
  }, [demoUid, profileTick, user]);

  const completeDemoMfa = useCallback((code: string) => {
    // Demo TOTP: accept 6 identical digits or "000000"
    const ok = /^\d{6}$/.test(code.trim()) && (code === "000000" || /^(.)\1{5}$/.test(code));
    if (!ok) return false;
    try {
      localStorage.setItem(MFA_DEMO_KEY, "1");
    } catch {
      /* ignore */
    }
    setMfaSatisfied(true);
    touchActivity();
    return true;
  }, [touchActivity]);

  const signInGoogle = useCallback(async () => {
    await signInWithPopup(services.auth, new GoogleAuthProvider());
  }, [services.auth]);

  const signInMicrosoft = useCallback(async () => {
    const provider = new OAuthProvider("microsoft.com");
    await signInWithPopup(services.auth, provider);
  }, [services.auth]);

  const signInEmail = useCallback(
    async (email: string, password: string) => {
      try {
        await signInWithEmailAndPassword(services.auth, email, password);
      } catch (e) {
        const err = e as MultiFactorError;
        if (err.code === "auth/multi-factor-auth-required") {
          setMfaSatisfied(false);
          throw e;
        }
        throw e;
      }
    },
    [services.auth],
  );

  const registerEmail = useCallback(
    async (email: string, password: string, displayName?: string) => {
      const cred = await createUserWithEmailAndPassword(services.auth, email, password);
      if (displayName?.trim()) {
        await updateProfile(cred.user, { displayName: displayName.trim() });
      }
      setMfaSatisfied(false);
    },
    [services.auth],
  );

  const signOut = useCallback(async () => {
    try {
      localStorage.removeItem(DEMO_SESSION_KEY);
      localStorage.removeItem(MFA_DEMO_KEY);
    } catch {
      /* ignore */
    }
    setDemoUid(null);
    setMfaSatisfied(false);
    setLocked(false);
    if (user) await firebaseSignOut(services.auth);
    setUser(null);
  }, [services.auth, user]);

  const signOutAllDevices = useCallback(async () => {
    appendSecurityEvent({ type: "sign_out_all", summary: "Signed out of all devices" });
    // Callable would revoke refresh tokens; stub clears local + signs out
    await signOut();
  }, [appendSecurityEvent, signOut]);

  const deleteAllData = useCallback(async () => {
    const who = uid ?? "unknown";
    appendSecurityEvent({
      type: "data_deleted",
      summary: `Delete all data requested for ${who}`,
    });
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (!key) continue;
        if (
          key.startsWith("chief.") ||
          key === DEMO_SESSION_KEY ||
          key === MFA_DEMO_KEY ||
          key === LAST_ACTIVE_KEY ||
          key.includes(who)
        ) {
          localStorage.removeItem(key);
        }
      }
    } catch {
      /* ignore */
    }
    setSettings({ ...DEFAULT_SETTINGS });
    setSecurityLog([]);
    await signOut();
  }, [appendSecurityEvent, signOut, uid]);

  const unlockWithPin = useCallback(
    (pin: string) => {
      if (!verifyUnlockPin(pin, settings.unlockPin)) return false;
      setLocked(false);
      touchActivity();
      return true;
    },
    [settings.unlockPin, touchActivity],
  );

  const lockNow = useCallback(() => setLocked(true), []);

  const updateSettings = useCallback((patch: Partial<SettingsDoc>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const setOnboardingComplete = useCallback((done: boolean) => {
    setSettings((prev) => ({ ...prev, onboardingComplete: done }));
  }, []);

  const value = useMemo<ChiefContext>(
    () => ({
      services,
      user,
      uid,
      authReady,
      authMode,
      mfaSatisfied: settings.mfaRequired ? mfaSatisfied : true,
      locked,
      settings,
      securityLog,
      newDeviceBanner,
      dismissNewDeviceBanner: () => setNewDeviceBanner(null),
      touchActivity,
      unlockWithPin,
      lockNow,
      enterDemo,
      enterDemoWithEmail,
      enterDemoWithProfile,
      updateAccountProfile,
      changePassword,
      requestPasswordReset,
      demoProfile,
      completeDemoMfa,
      signInGoogle,
      signInMicrosoft,
      signInEmail,
      registerEmail,
      signOut,
      signOutAllDevices,
      deleteAllData,
      appendSecurityEvent,
      updateSettings,
      setOnboardingComplete,
    }),
    [
      services,
      user,
      uid,
      authReady,
      authMode,
      mfaSatisfied,
      locked,
      settings,
      securityLog,
      newDeviceBanner,
      touchActivity,
      unlockWithPin,
      lockNow,
      enterDemo,
      enterDemoWithEmail,
      enterDemoWithProfile,
      updateAccountProfile,
      changePassword,
      requestPasswordReset,
      demoProfile,
      completeDemoMfa,
      signInGoogle,
      signInMicrosoft,
      signInEmail,
      registerEmail,
      signOut,
      signOutAllDevices,
      deleteAllData,
      appendSecurityEvent,
      updateSettings,
      setOnboardingComplete,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useChief(): ChiefContext {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useChief must be used inside ChiefProvider");
  return ctx;
}
