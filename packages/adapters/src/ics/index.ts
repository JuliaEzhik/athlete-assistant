import type { AdapterRegistry } from "../types.ts";
import { IcsCalendarAdapter } from "./calendar.ts";

export const ICS_ADAPTER_ID = "ics-fallback" as const;

export { IcsCalendarAdapter } from "./calendar.ts";
export {
  parseIcs,
  unfoldIcs,
  parseIcsDate,
  icsToNormalizedEvents,
  extractIcsFromMime,
  type IcsMethod,
  type ParsedIcsEvent,
} from "./parse.ts";

export function createIcsAdapters(opts?: { accountId?: string }): Pick<AdapterRegistry, "calendar"> {
  return {
    calendar: { "ics-fallback": new IcsCalendarAdapter(opts?.accountId) },
  };
}
