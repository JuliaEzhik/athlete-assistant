import type { AdapterRegistry } from "../types.ts";
import { createGraphApiClient, type GraphApiClient, type GraphTokenProvider } from "./client.ts";
import { MicrosoftCalendarAdapter } from "./calendar.ts";
import { MicrosoftMailAdapter } from "./mail.ts";

export const MICROSOFT_ADAPTER_ID = "microsoft" as const;
export const MICROSOFT_OAUTH_SCOPES = [
  "openid",
  "profile",
  "offline_access",
  "User.Read",
  "Mail.Read",
  "Mail.ReadWrite",
  "Mail.Send",
  "Calendars.ReadWrite",
] as const;

export { createGraphApiClient, GraphApiError } from "./client.ts";
export type { GraphApiClient, GraphTokenProvider, GraphRequest } from "./client.ts";
export { MicrosoftMailAdapter } from "./mail.ts";
export { MicrosoftCalendarAdapter } from "./calendar.ts";
export { mapGraphMailMessage, mapGraphCalendarEvent, graphDateTimeToIso, toGraphEventBody } from "./map.ts";

export function createMicrosoftAdapters(
  getAccessToken: GraphTokenProvider,
  opts?: { api?: GraphApiClient },
): Pick<AdapterRegistry, "mail" | "calendar"> {
  const api = opts?.api ?? createGraphApiClient(getAccessToken);
  return {
    mail: { microsoft: new MicrosoftMailAdapter(api) },
    calendar: { microsoft: new MicrosoftCalendarAdapter(api) },
  };
}
