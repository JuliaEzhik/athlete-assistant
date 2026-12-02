import type { NormalizedEvent } from "@chief/core";

export type IcsMethod = "REQUEST" | "CANCEL" | "REPLY" | "PUBLISH" | "COUNTER" | "ADD" | string;

export interface ParsedIcsEvent {
  method: IcsMethod;
  event: Omit<NormalizedEvent, "source" | "accountId">;
}

/** Unfold RFC5545 content lines and split into props. */
export function unfoldIcs(raw: string): string[] {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines: string[] = [];
  for (const line of normalized.split("\n")) {
    if (!line) continue;
    if ((line.startsWith(" ") || line.startsWith("\t")) && lines.length > 0) {
      lines[lines.length - 1] += line.slice(1);
    } else {
      lines.push(line);
    }
  }
  return lines;
}

function parseProp(line: string): { name: string; params: Record<string, string>; value: string } {
  const colon = line.indexOf(":");
  const left = colon >= 0 ? line.slice(0, colon) : line;
  const value = colon >= 0 ? line.slice(colon + 1) : "";
  const [name, ...paramParts] = left.split(";");
  const params: Record<string, string> = {};
  for (const p of paramParts) {
    const eq = p.indexOf("=");
    if (eq < 0) continue;
    params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1);
  }
  return { name: name.toUpperCase(), params, value };
}

/** Parse DATE or DATE-TIME values (UTC Z, floating, or TZID). */
export function parseIcsDate(value: string, params: Record<string, string>): {
  iso: string;
  isAllDay: boolean;
  timeZone: string;
} {
  const tz = params.TZID ?? (value.endsWith("Z") ? "UTC" : "UTC");
  if (/^\d{8}$/.test(value)) {
    const y = value.slice(0, 4);
    const m = value.slice(4, 6);
    const d = value.slice(6, 8);
    return { iso: `${y}-${m}-${d}T00:00:00.000Z`, isAllDay: true, timeZone: tz };
  }
  // 20261204T140000Z or 20261204T140000
  const m = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/);
  if (!m) {
    return { iso: new Date().toISOString(), isAllDay: false, timeZone: tz };
  }
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${m[7] ? ".000Z" : ".000Z"}`;
  return { iso: new Date(iso).toISOString(), isAllDay: false, timeZone: m[7] ? "UTC" : tz };
}

/**
 * Parse a .ics / text/calendar payload into events.
 * Supports METHOD:REQUEST|CANCEL and VEVENT fields used by federation invites.
 */
export function parseIcs(raw: string): ParsedIcsEvent[] {
  const lines = unfoldIcs(raw);
  let method: IcsMethod = "REQUEST";
  const out: ParsedIcsEvent[] = [];
  let cur: Record<string, { params: Record<string, string>; value: string }> | null = null;

  const flush = () => {
    if (!cur) return;
    const uid = cur.UID?.value;
    if (!uid) {
      cur = null;
      return;
    }
    const dtStart = cur.DTSTART ? parseIcsDate(cur.DTSTART.value, cur.DTSTART.params) : null;
    const dtEnd = cur.DTEND
      ? parseIcsDate(cur.DTEND.value, cur.DTEND.params)
      : dtStart
        ? { ...dtStart, iso: new Date(new Date(dtStart.iso).getTime() + 3600_000).toISOString() }
        : null;
    if (!dtStart || !dtEnd) {
      cur = null;
      return;
    }
    const seq = Number(cur.SEQUENCE?.value ?? "0");
    const status =
      method === "CANCEL" || (cur.STATUS?.value ?? "").toUpperCase() === "CANCELLED"
        ? ("cancelled" as const)
        : ("confirmed" as const);

    const attendees: string[] = [];
    for (const [key, val] of Object.entries(cur)) {
      if (!key.startsWith("ATTENDEE")) continue;
      const mailto = val.value.replace(/^mailto:/i, "");
      if (mailto.includes("@") && !attendees.includes(mailto)) attendees.push(mailto);
    }

    const organizer = cur.ORGANIZER?.value.replace(/^mailto:/i, "") || undefined;

    out.push({
      method,
      event: {
        sourceEventId: uid,
        iCalUID: uid,
        title: unescapeIcs(cur.SUMMARY?.value ?? "(no title)"),
        start: dtStart.iso,
        end: dtEnd.iso,
        timeZone: dtStart.timeZone,
        isAllDay: dtStart.isAllDay,
        location: cur.LOCATION ? unescapeIcs(cur.LOCATION.value) : undefined,
        onlineMeetingUrl: cur.URL?.value,
        organizer,
        attendees,
        status,
        sequence: Number.isFinite(seq) ? seq : 0,
        lastModified: cur.LAST_MODIFIED
          ? parseIcsDate(cur.LAST_MODIFIED.value, cur.LAST_MODIFIED.params).iso
          : cur.DTSTAMP
            ? parseIcsDate(cur.DTSTAMP.value, cur.DTSTAMP.params).iso
            : new Date().toISOString(),
      },
    });
    cur = null;
  };

  for (const line of lines) {
    const prop = parseProp(line);
    if (prop.name === "METHOD") {
      method = prop.value.toUpperCase() as IcsMethod;
      continue;
    }
    if (prop.name === "BEGIN" && prop.value === "VEVENT") {
      cur = {};
      continue;
    }
    if (prop.name === "END" && prop.value === "VEVENT") {
      flush();
      continue;
    }
    if (!cur) continue;
    // Allow repeated ATTENDEE
    if (prop.name === "ATTENDEE") {
      let i = 0;
      while (cur[`ATTENDEE_${i}`]) i += 1;
      cur[`ATTENDEE_${i}`] = { params: prop.params, value: prop.value };
    } else {
      cur[prop.name] = { params: prop.params, value: prop.value };
    }
  }

  return out;
}

function unescapeIcs(v: string): string {
  return v.replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\");
}

/** Map parsed ICS into NormalizedEvent list for an ics-fallback account. */
export function icsToNormalizedEvents(accountId: string, raw: string): NormalizedEvent[] {
  return parseIcs(raw).map(({ event }) => ({
    source: "ics-fallback" as const,
    accountId,
    ...event,
  }));
}

/** Pull the first text/calendar or .ics body from a simple MIME message. */
export function extractIcsFromMime(mime: string): string | null {
  if (mime.includes("BEGIN:VCALENDAR")) {
    const start = mime.indexOf("BEGIN:VCALENDAR");
    const end = mime.indexOf("END:VCALENDAR");
    if (start >= 0 && end > start) return mime.slice(start, end + "END:VCALENDAR".length);
  }
  return null;
}
