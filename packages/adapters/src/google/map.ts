import type { NormalizedEvent, NormalizedMessage } from "@chief/core";

/** Minimal Gmail message resource (metadata / full). */
export interface GmailMessageResource {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: {
    mimeType?: string;
    headers?: Array<{ name: string; value: string }>;
    body?: { data?: string; size?: number };
    parts?: GmailMessageResource["payload"][];
  };
}

export interface GmailHistoryList {
  history?: Array<{
    id: string;
    messagesAdded?: Array<{ message: { id: string; threadId: string } }>;
    messagesDeleted?: Array<{ message: { id: string } }>;
  }>;
  historyId?: string;
  nextPageToken?: string;
}

export interface GmailProfile {
  emailAddress?: string;
  historyId?: string;
}

export interface GoogleCalendarEventResource {
  id: string;
  iCalUID?: string;
  summary?: string;
  description?: string;
  status?: string;
  start?: { dateTime?: string; date?: string; timeZone?: string };
  end?: { dateTime?: string; date?: string; timeZone?: string };
  location?: string;
  hangoutLink?: string;
  organizer?: { email?: string };
  attendees?: Array<{ email?: string }>;
  sequence?: number;
  updated?: string;
  extendedProperties?: { private?: Record<string, string> };
}

export interface GoogleEventsList {
  items?: GoogleCalendarEventResource[];
  nextSyncToken?: string;
  nextPageToken?: string;
}

function header(msg: GmailMessageResource, name: string): string {
  const h = msg.payload?.headers?.find((x) => x.name.toLowerCase() === name.toLowerCase());
  return h?.value?.trim() ?? "";
}

function decodeMimeHeader(value: string): string {
  return value.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (_word, charset: string, encoding: string, data: string) => {
    try {
      let bytes: Uint8Array;
      if (encoding.toLowerCase() === "b") {
        const binary = atob(data.replace(/-/g, "+").replace(/_/g, "/"));
        bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      } else {
        const binary = data.replace(/_/g, " ").replace(/=([\da-f]{2})/gi, (_match, hex: string) =>
          String.fromCharCode(parseInt(hex, 16)),
        );
        bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      }
      return new TextDecoder(charset).decode(bytes);
    } catch {
      return data;
    }
  }).replace(/\?=\s+=\?/g, "");
}

function splitAddresses(raw: string): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function decodeBodyData(data?: string): string {
  if (!data) return "";
  const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
  try {
    if (typeof atob === "function") {
      const binary = atob(normalized);
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      return new TextDecoder("utf-8").decode(bytes);
    }
    // Node without DOM atob
    const { Buffer: NodeBuffer } = globalThis as unknown as { Buffer?: { from(s: string, enc: string): { toString(enc: string): string } } };
    if (NodeBuffer) return NodeBuffer.from(normalized, "base64").toString("utf8");
    return "";
  } catch {
    return "";
  }
}

/** Encode UTF-8 string to base64url (Gmail raw). */
export function encodeBase64Url(text: string): string {
  if (typeof btoa === "function") {
    return btoa(unescape(encodeURIComponent(text)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  }
  const { Buffer: NodeBuffer } = globalThis as unknown as {
    Buffer?: { from(s: string, enc: string): { toString(enc: string): string } };
  };
  if (!NodeBuffer) return "";
  return NodeBuffer.from(text, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function walkParts(
  part: NonNullable<GmailMessageResource["payload"]> | undefined,
  prefer: string,
): string {
  if (!part) return "";
  if (part.mimeType === prefer && part.body?.data) return decodeBodyData(part.body.data);
  for (const child of part.parts ?? []) {
    const found = walkParts(child, prefer);
    if (found) return found;
  }
  if (part.body?.data && (!part.mimeType || part.mimeType.startsWith("text/"))) {
    return decodeBodyData(part.body.data);
  }
  return "";
}

export function extractGmailBody(msg: GmailMessageResource): string {
  const plain = walkParts(msg.payload, "text/plain");
  if (plain) return plain;
  return walkParts(msg.payload, "text/html");
}

export function mapGmailMessage(accountId: string, msg: GmailMessageResource): NormalizedMessage {
  const labels = msg.labelIds ?? [];
  const internalMs = msg.internalDate ? Number(msg.internalDate) : Date.now();
  return {
    source: "google",
    accountId,
    sourceMessageId: msg.id,
    threadId: msg.threadId,
    from: decodeMimeHeader(header(msg, "From")) || "unknown",
    to: splitAddresses(header(msg, "To")),
    cc: splitAddresses(header(msg, "Cc")),
    subject: decodeMimeHeader(header(msg, "Subject")) || "(no subject)",
    receivedAt: new Date(internalMs).toISOString(),
    snippet: msg.snippet ?? "",
    hasAttachments: Boolean(
      msg.payload?.parts?.some((p) => {
        const mt = p?.mimeType ?? "";
        return Boolean(mt) && mt !== "text/plain" && mt !== "text/html";
      }),
    ),
    labels,
    isDeletedAtSource: labels.includes("TRASH") || labels.includes("SPAM"),
  };
}

export function mapGoogleCalendarEvent(
  accountId: string,
  ev: GoogleCalendarEventResource,
): NormalizedEvent {
  const isAllDay = Boolean(ev.start?.date && !ev.start?.dateTime);
  const start = ev.start?.dateTime ?? (ev.start?.date ? `${ev.start.date}T00:00:00.000Z` : "");
  const end = ev.end?.dateTime ?? (ev.end?.date ? `${ev.end.date}T00:00:00.000Z` : "");
  const cancelled = ev.status === "cancelled";
  return {
    source: "google",
    accountId,
    sourceEventId: ev.id,
    iCalUID: ev.iCalUID ?? ev.id,
    title: ev.summary ?? "(no title)",
    start,
    end,
    timeZone: ev.start?.timeZone ?? ev.end?.timeZone ?? "UTC",
    isAllDay,
    location: ev.location,
    onlineMeetingUrl: ev.hangoutLink,
    description: ev.description,
    organizer: ev.organizer?.email,
    attendees: (ev.attendees ?? []).map((a) => a.email).filter((e): e is string => Boolean(e)),
    status: cancelled ? "cancelled" : "confirmed",
    sequence: ev.sequence ?? 0,
    lastModified: ev.updated ?? new Date().toISOString(),
  };
}

export function toGoogleEventBody(e: {
  title: string;
  start: string;
  end: string;
  timeZone: string;
  isAllDay: boolean;
  location?: string;
  onlineMeetingUrl?: string;
  description?: string;
  organizer?: string;
  attendees: string[];
  iCalUID: string;
  status: "confirmed" | "cancelled";
  sequence: number;
  extendedPrivate?: Record<string, string>;
}): Record<string, unknown> {
  const start = e.isAllDay
    ? { date: e.start.slice(0, 10) }
    : { dateTime: e.start, timeZone: e.timeZone };
  const end = e.isAllDay ? { date: e.end.slice(0, 10) } : { dateTime: e.end, timeZone: e.timeZone };
  return {
    summary: e.title,
    description: e.description,
    start,
    end,
    location: e.location,
    iCalUID: e.iCalUID,
    status: e.status === "cancelled" ? "cancelled" : "confirmed",
    sequence: e.sequence,
    attendees: e.attendees.map((email) => ({ email })),
    ...(e.extendedPrivate
      ? { extendedProperties: { private: e.extendedPrivate } }
      : {}),
  };
}
