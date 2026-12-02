import type { AdapterRegistry } from "../types.ts";
import { createGoogleApiClient, type GoogleApiClient, type GoogleTokenProvider } from "./client.ts";
import { GoogleCalendarAdapter } from "./calendar.ts";
import { GoogleMailAdapter } from "./mail.ts";

export const GOOGLE_ADAPTER_ID = "google" as const;
export const GOOGLE_OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.readonly",
] as const;

export { createGoogleApiClient, GoogleApiError } from "./client.ts";
export type { GoogleApiClient, GoogleTokenProvider, GoogleRequest } from "./client.ts";
export { GoogleMailAdapter } from "./mail.ts";
export { GoogleCalendarAdapter } from "./calendar.ts";
export {
  mapGmailMessage,
  mapGoogleCalendarEvent,
  extractGmailBody,
  toGoogleEventBody,
} from "./map.ts";

/** Build mail + calendar adapters for one Google account (token via secretRef resolver). */
export function createGoogleAdapters(
  getAccessToken: GoogleTokenProvider,
  opts?: { api?: GoogleApiClient; calendarId?: string },
): Pick<AdapterRegistry, "mail" | "calendar"> {
  const api = opts?.api ?? createGoogleApiClient(getAccessToken);
  return {
    mail: { google: new GoogleMailAdapter(api) },
    calendar: { google: new GoogleCalendarAdapter(api, opts?.calendarId) },
  };
}
