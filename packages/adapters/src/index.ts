export type {
  Account,
  MailChangePage,
  CalendarChangePage,
  CreateDraftInput,
  CreateDraftResult,
  SendMailInput,
  SendMailResult,
  MailAdapter,
  CalendarAdapter,
  AdapterRegistry,
} from "./types.ts";

/** Re-export normalized types for adapter consumers. */
export type {
  AdapterId,
  NormalizedMessage,
  NormalizedEvent,
  NewEvent,
  BusyBlock,
  TimeRange,
} from "@chief/core";

export {
  GOOGLE_ADAPTER_ID,
  GOOGLE_OAUTH_SCOPES,
  createGoogleApiClient,
  createGoogleAdapters,
  GoogleApiError,
  GoogleMailAdapter,
  GoogleCalendarAdapter,
  mapGmailMessage,
  mapGoogleCalendarEvent,
  extractGmailBody,
  toGoogleEventBody,
} from "./google/index.ts";
export type { GoogleApiClient, GoogleTokenProvider, GoogleRequest } from "./google/index.ts";

export {
  MICROSOFT_ADAPTER_ID,
  MICROSOFT_OAUTH_SCOPES,
  createGraphApiClient,
  createMicrosoftAdapters,
  GraphApiError,
  MicrosoftMailAdapter,
  MicrosoftCalendarAdapter,
  mapGraphMailMessage,
  mapGraphCalendarEvent,
  graphDateTimeToIso,
  toGraphEventBody,
} from "./microsoft/index.ts";
export type { GraphApiClient, GraphTokenProvider, GraphRequest } from "./microsoft/index.ts";

export {
  ICS_ADAPTER_ID,
  createIcsAdapters,
  IcsCalendarAdapter,
  parseIcs,
  unfoldIcs,
  parseIcsDate,
  icsToNormalizedEvents,
  extractIcsFromMime,
} from "./ics/index.ts";
export type { IcsMethod, ParsedIcsEvent } from "./ics/index.ts";

/** Merge adapter factories into one registry (OAuth tokens still injected per account). */
export function mergeAdapterRegistries(
  ...parts: Array<Partial<import("./types.ts").AdapterRegistry>>
): import("./types.ts").AdapterRegistry {
  const mail: import("./types.ts").AdapterRegistry["mail"] = {};
  const calendar: import("./types.ts").AdapterRegistry["calendar"] = {};
  for (const p of parts) {
    Object.assign(mail, p.mail);
    Object.assign(calendar, p.calendar);
  }
  return { mail, calendar };
}
