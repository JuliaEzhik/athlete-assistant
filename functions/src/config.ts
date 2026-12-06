/**
 * OAuth / sync configuration from Functions secrets or process.env.
 * Never expose these via Vite.
 */

export type OAuthProvider = "google" | "microsoft";

export function requireEnv(name: string): string {
  const v = (process.env[name] ?? "").trim();
  if (!v) {
    throw new Error(`Missing required env/secret: ${name}`);
  }
  return v;
}

export function optionalEnv(name: string, fallback = ""): string {
  return (process.env[name] ?? fallback).trim();
}

export function oauthRedirectUri(): string {
  const fromEnv =
    optionalEnv("OAUTH_REDIRECT_URI") || optionalEnv("FUNCTION_OAUTH_CALLBACK_URL");
  if (fromEnv) return fromEnv;
  if (process.env.FUNCTIONS_EMULATOR === "true") {
    // Microsoft App Registration requires http://localhost (not 127.0.0.1).
    return `http://localhost:5001/${gcpProjectId()}/europe-west3/oauthCallback`;
  }
  return requireEnv("OAUTH_REDIRECT_URI");
}

export function appOrigin(): string {
  return optionalEnv("APP_ORIGIN", "http://localhost:5173").replace(/\/$/, "");
}

export function googleClientId(): string {
  return requireEnv("GOOGLE_OAUTH_CLIENT_ID");
}

export function googleClientSecret(): string {
  return requireEnv("GOOGLE_OAUTH_CLIENT_SECRET");
}

export function microsoftClientId(): string {
  return requireEnv("MICROSOFT_OAUTH_CLIENT_ID");
}

export function microsoftClientSecret(): string {
  return requireEnv("MICROSOFT_OAUTH_CLIENT_SECRET");
}

export const GOOGLE_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.readonly",
] as const;

export const MICROSOFT_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "User.Read",
  "Mail.Read",
  "Mail.ReadWrite",
  "Mail.Send",
  "Calendars.ReadWrite",
] as const;

/** When true, store refresh tokens in Firestore admin-only path (emulator / local). */
export function useFirestoreSecretFallback(): boolean {
  return (
    process.env.FUNCTIONS_EMULATOR === "true" ||
    process.env.OAUTH_DEV_STORE === "1" ||
    optionalEnv("SECRET_MANAGER_MODE") === "firestore"
  );
}

export function gcpProjectId(): string {
  return (
    optionalEnv("GCLOUD_PROJECT") ||
    optionalEnv("GCP_PROJECT") ||
    optionalEnv("GOOGLE_CLOUD_PROJECT") ||
    "iselle-5339"
  );
}
