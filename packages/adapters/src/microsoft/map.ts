import type { NormalizedEvent, NormalizedMessage } from "@chief/core";

export interface GraphRecipient {
  emailAddress?: { address?: string; name?: string };
}

export interface GraphMailMessage {
  id: string;
  conversationId?: string;
  subject?: string;
  bodyPreview?: string;
  receivedDateTime?: string;
  from?: GraphRecipient;
  toRecipients?: GraphRecipient[];
  ccRecipients?: GraphRecipient[];
  hasAttachments?: boolean;
  isRead?: boolean;
  isDraft?: boolean;
  body?: { contentType?: string; content?: string };
  "@removed"?: { reason?: string };
}

export interface GraphDeltaPage<T> {
  value?: T[];
  "@odata.nextLink"?: string;
  "@odata.deltaLink"?: string;
}

export interface GraphCalendarEvent {
  id: string;
  iCalUId?: string;
  subject?: string;
  isCancelled?: boolean;
  isAllDay?: boolean;
  start?: { dateTime?: string; timeZone?: string };
  end?: { dateTime?: string; timeZone?: string };
  location?: { displayName?: string };
  onlineMeetingUrl?: string;
  onlineMeeting?: { joinUrl?: string };
  organizer?: GraphRecipient;
  attendees?: Array<{ emailAddress?: { address?: string } }>;
  sequence?: number;
  lastModifiedDateTime?: string;
  "@removed"?: { reason?: string };
}

function addr(r?: GraphRecipient): string {
  return r?.emailAddress?.address?.trim() ?? "";
}

function addrs(list?: GraphRecipient[]): string[] {
  return (list ?? []).map(addr).filter(Boolean);
}

/** Graph dateTime is often "2026-12-04T14:00:00.0000000" without Z — normalize to ISO. */
export function graphDateTimeToIso(dateTime?: string, timeZone = "UTC"): string {
  if (!dateTime) return new Date().toISOString();
  if (dateTime.endsWith("Z") || /[+-]\d{2}:\d{2}$/.test(dateTime)) {
    return new Date(dateTime).toISOString();
  }
  // Treat as UTC when Prefer outlook.timezone=UTC was used
  const cleaned = dateTime.replace(/(\.\d+)?$/, (m) => (m ? m.slice(0, 4) : ""));
  const iso = cleaned.endsWith("Z") ? cleaned : `${cleaned}Z`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return new Date().toISOString();
  void timeZone;
  return d.toISOString();
}

export function mapGraphMailMessage(accountId: string, msg: GraphMailMessage): NormalizedMessage {
  return {
    source: "microsoft",
    accountId,
    sourceMessageId: msg.id,
    threadId: msg.conversationId ?? msg.id,
    from: addr(msg.from) || "unknown",
    fromName: msg.from?.emailAddress?.name?.trim() || undefined,
    to: addrs(msg.toRecipients),
    cc: addrs(msg.ccRecipients),
    subject: msg.subject || "(no subject)",
    receivedAt: msg.receivedDateTime
      ? new Date(msg.receivedDateTime).toISOString()
      : new Date().toISOString(),
    snippet: msg.bodyPreview ?? "",
    hasAttachments: Boolean(msg.hasAttachments),
    labels: [
      ...(msg.isRead === false ? ["UNREAD"] : []),
      ...(msg.isDraft ? ["DRAFT"] : []),
      "INBOX",
    ],
    isDeletedAtSource: Boolean(msg["@removed"]),
  };
}

export function mapGraphCalendarEvent(accountId: string, ev: GraphCalendarEvent): NormalizedEvent {
  const cancelled = Boolean(ev.isCancelled) || Boolean(ev["@removed"]);
  const tz = ev.start?.timeZone ?? "UTC";
  return {
    source: "microsoft",
    accountId,
    sourceEventId: ev.id,
    iCalUID: ev.iCalUId ?? ev.id,
    title: ev.subject ?? "(no title)",
    start: graphDateTimeToIso(ev.start?.dateTime, tz),
    end: graphDateTimeToIso(ev.end?.dateTime, ev.end?.timeZone ?? tz),
    timeZone: tz,
    isAllDay: Boolean(ev.isAllDay),
    location: ev.location?.displayName,
    onlineMeetingUrl: ev.onlineMeetingUrl ?? ev.onlineMeeting?.joinUrl,
    organizer: addr(ev.organizer) || undefined,
    attendees: (ev.attendees ?? [])
      .map((a) => a.emailAddress?.address)
      .filter((e): e is string => Boolean(e)),
    status: cancelled ? "cancelled" : "confirmed",
    sequence: ev.sequence ?? 0,
    lastModified: ev.lastModifiedDateTime
      ? new Date(ev.lastModifiedDateTime).toISOString()
      : new Date().toISOString(),
  };
}

export function toGraphEventBody(e: {
  title: string;
  start: string;
  end: string;
  timeZone: string;
  isAllDay: boolean;
  location?: string;
  attendees: string[];
}): Record<string, unknown> {
  return {
    subject: e.title,
    isAllDay: e.isAllDay,
    start: {
      dateTime: e.isAllDay ? e.start.slice(0, 10) : e.start.replace(/\.\d{3}Z$/, ""),
      timeZone: e.timeZone,
    },
    end: {
      dateTime: e.isAllDay ? e.end.slice(0, 10) : e.end.replace(/\.\d{3}Z$/, ""),
      timeZone: e.timeZone,
    },
    location: e.location ? { displayName: e.location } : undefined,
    attendees: e.attendees.map((address) => ({
      emailAddress: { address },
      type: "required",
    })),
  };
}
