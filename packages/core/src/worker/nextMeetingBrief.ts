/**
 * Next-meeting brief: resolve the next upcoming calendar event and
 * compose a deterministic EN/DE briefing (Gemini can polish the same facts).
 *
 * Source of facts — never invent a topic, never fetch full email bodies:
 *   (a) the Google Calendar event itself: description/notes (incl. agenda
 *       saved by meetingFlow as payload.description), title, attendees,
 *       location, Meet/hangout link;
 *   (b) stored email *briefings* already in the app, matched by attendee
 *       address or title keywords — BriefingInboxItem.summary, not bodies.
 *
 * Where those briefings live (repo paths on 754ad0e7 / local extracts):
 *   - Type: packages/core/src/worker/dailyBriefing.ts  (BriefingInboxItem:
 *     messageId, bucket, summary, deadlines, subject, from, receivedAt)
 *   - Built: packages/core/src/worker/triageLocal.ts  buildSummary() ~L290
 *     (short text from snippet / first useful line; used by triageMessageSync)
 *   - On each turn: handlers.ts  triagedInbox() ~L76 prefers ctx.inbox, else
 *     maps ctx.messages through triage (still using summary, not a body dump)
 *   - UI hands them in: AssistantChat.tsx ~L396  data.inbox → ctx.inbox
 *     (LocalInboxStore / users/{uid}/messages stand-in, MockInboxItem.summary)
 *   - lastResult: lastResult.ts  LastResultEmail.summary; filled by
 *     lastResultEmailsFromInbox() in handlers.ts ~L109
 *   - Gemini context lines: buildTurnContext.ts  resolveInbox() ~L225 uses
 *     inbox.summary (fallback: message.snippet, never ctx.bodies)
 *
 * Calendar description gap to close when wiring: NormalizedEvent and
 * mapGoogleCalendarEvent / toGoogleEventBody (packages/adapters/.../google/map.ts)
 * currently omit `description`. meetingFlow confirmCreate already sets
 * card.payload.description = draft.agenda. Add description? to NormalizedEvent
 * and map it both ways so agenda/notes survive a sync and show up here.
 */
import { formatDayLabel } from "./formatSections.ts";
import {
  addDaysToIsoDate,
  DEFAULT_TZ,
  formatTimeInTz,
  localDateInTz,
} from "./time.ts";

/** Athlete identities to omit from attendee lists (never list Ava as a guest). */
const DEFAULT_SELF_HINTS = [
  "ava lindgren",
  "ava",
  "ava@lindgren-sport.example",
  "ava.lindgren@federation-sport.example",
];

const SOLO_TITLE =
  /\b(training|rest|focus|recovery|protected rest|race sim|training block|ruhe|regeneration|fokus)\b/i;

/** Merge demo defaults with the signed-in athlete name / mailbox addresses. */
export function buildSelfHints(input?: {
  name?: string;
  emails?: string[];
  extra?: string[];
}): string[] {
  const hints = [...DEFAULT_SELF_HINTS, ...(input?.extra ?? [])];
  const name = input?.name?.trim();
  if (name) {
    hints.push(name);
    for (const part of name.toLowerCase().split(/\s+/)) {
      if (part.length > 1) hints.push(part);
    }
  }
  for (const email of input?.emails ?? []) {
    const e = email.trim().toLowerCase();
    if (!e) continue;
    hints.push(e);
    const local = e.split("@")[0];
    if (local) {
      hints.push(local);
      hints.push(local.replace(/[._]+/g, " "));
    }
  }
  return [...new Set(hints.map((h) => h.toLowerCase()).filter(Boolean))];
}

export type BriefEvent = {
  sourceEventId: string;
  title: string;
  start: string;
  end: string;
  isAllDay?: boolean;
  status?: string;
  attendees?: string[];
  organizer?: string;
  location?: string;
  /** Meet / hangout link (NormalizedEvent.onlineMeetingUrl). */
  onlineMeetingUrl?: string;
  /**
   * Calendar description / notes, including agenda saved by the meeting
   * flow. Optional until NormalizedEvent + the Google mapper gain the field.
   */
  description?: string;
};

/** Stored Mail-agent briefing / inbox summary — never a full email body. */
export type StoredEmailBriefing = {
  messageId: string;
  from: string;
  to?: string[];
  cc?: string[];
  subject: string;
  /** BriefingInboxItem.summary / LastResultEmail.summary / snippet fallback. */
  summary: string;
  receivedAt: string;
};

/** @deprecated Use StoredEmailBriefing. Kept so older tests can pass messages. */
export type BriefMessage = {
  sourceMessageId: string;
  from: string;
  to?: string[];
  cc?: string[];
  subject: string;
  snippet?: string;
  receivedAt: string;
};

export function briefingsFromMessages(messages: BriefMessage[]): StoredEmailBriefing[] {
  return messages.map((m) => ({
    messageId: m.sourceMessageId,
    from: m.from,
    to: m.to,
    cc: m.cc,
    subject: m.subject,
    summary: (m.snippet ?? "").trim(),
    receivedAt: m.receivedAt,
  }));
}

export const NO_EVENT_NOTES_EN = "No notes saved in the event.";
export const NO_EVENT_NOTES_DE = "Keine Notizen im Termin gespeichert.";

export type NextMeetingResolution =
  | { kind: "none"; horizonDays: number }
  | {
      kind: "found";
      event: BriefEvent;
      /** Timed event currently in progress, mentioned then skipped. */
      ongoing?: BriefEvent;
      /** True when the next event is not on the same local day as `now`. */
      noneLeftToday: boolean;
      nextDayIsTomorrow: boolean;
    };

const HOLIDAY_TITLE =
  /\b(holiday|feiertag|public holiday|bank holiday|national holiday|geschlossen)\b/i;

export function wantsNextMeetingBrief(text: string): boolean {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/^(good\s+)?(morning|evening|afternoon|hi|hello|hey|hallo|moin)[,!—\s-]*/i, "");
  if (!t) return false;

  // "what's my first meeting tomorrow?", "erstes Meeting morgen"
  if (
    /\b(first|erstes?|nächste[rsn]?)\b/.test(t) &&
    /\b(meeting|call|termin|event)\b/.test(t) &&
    /\b(tomorrow|morgen)\b/.test(t)
  ) {
    return true;
  }

  // "brief me for my next meeting", "prep me for the next call"
  if (
    /\b(brief(?:ing)?(?: me)?(?: for)?|prep(?:are)?(?: me)?(?: for)?)\b/.test(t) &&
    /\b(next|upcoming|folgenden?|nächste[rsn]?)\b/.test(t) &&
    /\b(meeting|call|event|termin)\b/.test(t)
  ) {
    return true;
  }

  // "what should i know about next meeting?", "what do I need to know about the upcoming call"
  if (
    (/\b(what should i know|what do i (need to |have to )?know|what do i need to prep|what should i prep)\b/.test(t) ||
      /\b(worüber sollte ich|was sollte ich|was muss ich wissen)\b/.test(t)) &&
    /\b(next|upcoming|folgenden?|nächste[rsn]?)\b/.test(t)
  ) {
    return true;
  }

  // "what's next?", "was steht als nächstes an?", "was kommt als nächstes?"
  if (
    /\b(what'?s next|whats next|what is next|was steht als nächstes|was steht nächstes|was kommt als nächstes|als nächstes an)\b/.test(
      t,
    )
  ) {
    return true;
  }

  // Bare "next meeting" / "nächster Termin" / "upcoming meeting"
  if (
    /^(the |my |der |die |das |mein[e]? )?(next|upcoming|nächste[rsn]?) (meeting|call|event|termin)[?.!]*$/i.test(
      t,
    )
  ) {
    return true;
  }

  // "wann ist mein nächstes Meeting?", "when is my next meeting?"
  if (
    /\b(wann ist|when('?s| is))\b/.test(t) &&
    /\b(nächste[rsn]?|next)\b/.test(t) &&
    /\b(meeting|call|termin|event)\b/.test(t)
  ) {
    return true;
  }

  return false;
}

function isTimedMeeting(e: BriefEvent): boolean {
  if (e.status === "cancelled") return false;
  if (e.isAllDay) return false;
  if (HOLIDAY_TITLE.test(e.title)) return false;
  return true;
}

function normalizePersonKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/[._]+/g, " ");
}

function isSelfIdentity(raw: string, selfHints: string[]): boolean {
  const key = normalizePersonKey(raw);
  if (!key) return false;
  const emailLocal = key.includes("@") ? key.split("@")[0]! : key;
  return selfHints.some((h) => {
    const hint = normalizePersonKey(h);
    if (!hint) return false;
    if (key === hint || emailLocal === hint) return true;
    if (hint.includes("@") && key === hint) return true;
    // "ava lindgren" ↔ "ava"
    if (key.startsWith(hint + " ") || hint.startsWith(key + " ")) return true;
    if (emailLocal === hint.split("@")[0]) return true;
    return false;
  });
}

/** External guests only — organizer/self identities removed. */
export function externalAttendees(
  event: BriefEvent,
  selfHints: string[] = DEFAULT_SELF_HINTS,
): string[] {
  return [...(event.attendees ?? []), event.organizer].filter(
    (x): x is string => Boolean(x) && !isSelfIdentity(x, selfHints),
  );
}

/** True when the calendar hold has no external guests (self-booked slot). */
export function isSelfBookedSlot(
  event: BriefEvent,
  selfHints: string[] = DEFAULT_SELF_HINTS,
): boolean {
  const people = [...(event.attendees ?? []), event.organizer].filter(
    (x): x is string => Boolean(x),
  );
  if (people.length === 0) return true;
  return externalAttendees(event, selfHints).length === 0;
}

/** Training/rest/focus blocks that only involve the athlete (no external guests). */
export function isSelfOnlyBlock(
  event: BriefEvent,
  selfHints: string[] = DEFAULT_SELF_HINTS,
): boolean {
  if (!SOLO_TITLE.test(event.title)) return false;
  return isSelfBookedSlot(event, selfHints);
}

/** Role / shared mailboxes — never treat the local-part as a person name. */
const ROLE_MAILBOX_LOCAL =
  /^(office|info|noreply|no-?reply|team|admin|hello|mail|kontakt|contact|support|helpdesk)$/i;

function emailLocalPart(raw: string): string {
  const v = raw.trim().toLowerCase();
  return v.includes("@") ? (v.split("@")[0] ?? v) : v;
}

function isRoleMailbox(raw: string): boolean {
  return ROLE_MAILBOX_LOCAL.test(emailLocalPart(raw));
}

/** "office@federation-sport.example" → Federation / Verband. */
function orgBrandFromAddress(raw: string, lang: "de" | "en" = "en"): string {
  const domain = (raw.includes("@") ? raw.split("@")[1] : raw)?.toLowerCase() ?? "";
  const root = (domain.split(".")[0] ?? "").replace(/-/g, " ").trim();
  if (/federation|verband|verbandssport/i.test(root) || /federation|verband/i.test(domain)) {
    return lang === "de" ? "Verbandsbüro" : "Federation office";
  }
  if (!root) return lang === "de" ? "Büro" : "office";
  const brand = root
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
  return lang === "de" ? `${brand}-Büro` : `${brand} office`;
}

/** Nominative label for Who section (“das Verbandsbüro”). */
function attendeeLabel(raw: string, lang: "de" | "en" = "en"): string {
  const v = raw.trim();
  if (!v) return v;
  if (isRoleMailbox(v)) {
    const org = orgBrandFromAddress(v, lang);
    if (lang === "de") {
      return /^das\s/i.test(org) ? org : `das ${org}`;
    }
    return /^the\s/i.test(org) ? org : `the ${org}`;
  }
  if (v.includes("@")) {
    const local = v.split("@")[0] ?? v;
    return local.replace(/[._]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return v;
}

/** Dative for “mit dem Verbandsbüro”. */
function attendeeLabelMit(raw: string, lang: "de" | "en" = "en"): string {
  const nom = attendeeLabel(raw, lang);
  if (lang === "de") return nom.replace(/^das\s/i, "dem ");
  return nom;
}

export function formatAttendees(
  event: BriefEvent,
  selfHints: string[] = DEFAULT_SELF_HINTS,
  lang: "de" | "en" = "en",
): string {
  if (isSelfOnlyBlock(event, selfHints)) {
    return SOLO_TITLE.test(event.title) && /training|race sim/i.test(event.title)
      ? "Training (solo)"
      : "Solo";
  }
  const external = externalAttendees(event, selfHints);
  if (external.length === 0) {
    return lang === "de" ? "Ich" : "Me";
  }
  const names = external.map((x) => attendeeLabel(x, lang));
  return [...new Set(names)].join(", ");
}

function formatAttendeesMit(
  event: BriefEvent,
  selfHints: string[] = DEFAULT_SELF_HINTS,
  lang: "de" | "en" = "en",
): string {
  if (isSelfOnlyBlock(event, selfHints) || isSelfBookedSlot(event, selfHints)) {
    return "";
  }
  const names = externalAttendees(event, selfHints).map((x) => attendeeLabelMit(x, lang));
  return [...new Set(names)].join(", ");
}

/** 2–3 sentences from a stored email preview/summary for the About section. */
export function aboutBlurbFromEmail(summary: string | undefined, maxSentences = 3): string | undefined {
  const text = (summary ?? "").replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  const parts = text
    .split(/(?<=[.!?…])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 12);
  if (parts.length === 0) return text.slice(0, 280);
  return parts.slice(0, maxSentences).join(" ").slice(0, 420);
}

/** Event description/notes only. Undefined when empty — never inferred from mail. */
export function eventDescription(event: BriefEvent): string | undefined {
  const d = event.description?.trim();
  if (!d) return undefined;
  return d.replace(/\s+/g, " ").slice(0, 180);
}

/**
 * Topic for the About section: description when present, otherwise the title
 * only. Never invent a topic from related email subjects or summaries.
 */
export function eventTopic(event: BriefEvent): string {
  return eventDescription(event) ?? event.title;
}

/** Next timed event in (now, now+horizon], skipping an in-progress one (exposed separately). */
export function resolveNextMeeting(
  events: BriefEvent[],
  now: Date,
  tz = DEFAULT_TZ,
  horizonDays = 7,
  opts?: { selfHints?: string[]; includeSelfOnly?: boolean },
): NextMeetingResolution {
  const nowMs = now.getTime();
  const today = localDateInTz(now, tz);
  // Filter by local date <= today+horizon
  const horizonDate = addDaysToIsoDate(today, horizonDays);
  const selfHints = opts?.selfHints ?? DEFAULT_SELF_HINTS;
  const includeSelfOnly = opts?.includeSelfOnly === true;

  const timed = events
    .filter(isTimedMeeting)
    .filter((e) => includeSelfOnly || !isSelfOnlyBlock(e, selfHints))
    .sort((a, b) => a.start.localeCompare(b.start));

  const ongoing = timed.find((e) => {
    const s = new Date(e.start).getTime();
    const en = new Date(e.end).getTime();
    return s <= nowMs && nowMs < en;
  });

  const upcoming = timed.filter((e) => {
    const s = new Date(e.start).getTime();
    if (s <= nowMs) return false; // past or the ongoing event (start already passed)
    const day = localDateInTz(new Date(e.start), tz);
    return day <= horizonDate;
  });

  const event = upcoming[0];
  if (!event) return { kind: "none", horizonDays };

  const eventDay = localDateInTz(new Date(event.start), tz);
  const tomorrow = addDaysToIsoDate(today, 1);
  return {
    kind: "found",
    event,
    ongoing,
    noneLeftToday: eventDay !== today,
    nextDayIsTomorrow: eventDay === tomorrow,
  };
}

export type RelatedEmail = {
  id: string;
  from: string;
  subject: string;
  receivedAt: string;
  /** Stored briefing text (not a body). */
  summary?: string;
  /** When set, render as “+N similar …” instead of a normal email line. */
  similarCount?: number;
};

/** Expand title tokens with EN↔DE synonyms for related-mail matching. */
function titleMatchKeywords(title: string): string[] {
  const bits = title
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length > 3);
  const out = new Set<string>(bits);
  for (const b of bits) {
    if (/select|committee|nomin|auswahl|komitee/.test(b)) {
      out.add("selection");
      out.add("committee");
      out.add("nominierung");
      out.add("nominierungsfragebogen");
      out.add("auswahl");
      out.add("komitee");
    }
    if (/squad|logistic|verband|federation/.test(b)) {
      out.add("squad");
      out.add("verband");
      out.add("federation");
      out.add("verbandsinfo");
    }
    if (/physio|medical|keller|therapie|therapy|check/.test(b)) {
      out.add("physio");
      out.add("medical");
      out.add("therapie");
      out.add("check-up");
      out.add("checkup");
    }
  }
  return [...out];
}

function briefingMatchesTitleKeywords(
  m: StoredEmailBriefing,
  keywords: string[],
): boolean {
  if (!keywords.length) return false;
  const blob = `${m.subject} ${m.summary ?? ""} ${m.from}`.toLowerCase();
  return keywords.some((k) => blob.includes(k));
}

function briefingMatchesSender(
  m: StoredEmailBriefing,
  keys: string[],
): boolean {
  if (!keys.length) return false;
  const hay = [m.from, ...(m.to ?? []), ...(m.cc ?? [])].map((e) => e.toLowerCase());
  return keys.some((k) =>
    hay.some(
      (h) => h === k || h.includes(k.split("@")[0]!) || k.includes(h.split("@")[0]!),
    ),
  );
}

function similarSubjectKey(subject: string): string {
  return subject
    .toLowerCase()
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Match stored inbox/lastResult briefings by title keywords first, then at most
 * 2 sender-only hits. Collapse repeated federation updates into one “+N similar” line.
 * Cap at 3 display lines. Do not pass or search full email bodies.
 */
export function relatedEmailsForEvent(
  event: BriefEvent,
  briefings: StoredEmailBriefing[],
  limit = 3,
  lang: "de" | "en" = "en",
  selfHints: string[] = DEFAULT_SELF_HINTS,
): RelatedEmail[] {
  // Never match “related mail” by the athlete’s own address — that floods the list.
  const keys = [...(event.attendees ?? []), event.organizer]
    .filter((x): x is string => Boolean(x) && !isSelfIdentity(x, selfHints))
    .map((e) => e.toLowerCase());
  const keywords = titleMatchKeywords(event.title);
  const orgishKeys = keys.some((k) => isRoleMailbox(k));

  const titleHits = briefings
    .filter((m) => briefingMatchesTitleKeywords(m, keywords))
    .sort((a, b) => {
      // Prefer Nominierungsfragebogen / exact selection asks over generic updates.
      const score = (m: StoredEmailBriefing) =>
        /nominierungsfragebogen|selection|nominierung|committee/i.test(
          `${m.subject} ${m.summary ?? ""}`,
        )
          ? 2
          : 1;
      return score(b) - score(a) || b.receivedAt.localeCompare(a.receivedAt);
    });

  const titleIds = new Set(titleHits.map((m) => m.messageId));
  const senderOnly = briefings
    .filter((m) => !titleIds.has(m.messageId) && briefingMatchesSender(m, keys))
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));

  const out: RelatedEmail[] = [];

  for (const m of titleHits) {
    if (out.length >= limit) break;
    out.push({
      id: m.messageId,
      from: m.from,
      subject: m.subject,
      receivedAt: m.receivedAt,
      summary: m.summary || undefined,
    });
  }

  // At most 2 concrete sender-only matches; collapse a repeated series.
  const senderSlots = Math.min(2, Math.max(0, limit - out.length));
  if (senderSlots > 0 && senderOnly.length > 0) {
    const first = senderOnly[0]!;
    const seriesKey = similarSubjectKey(first.subject);
    const series = senderOnly.filter((m) => similarSubjectKey(m.subject) === seriesKey);
    const otherSender = senderOnly.filter((m) => similarSubjectKey(m.subject) !== seriesKey);

    out.push({
      id: first.messageId,
      from: first.from,
      subject: first.subject,
      receivedAt: first.receivedAt,
      summary: first.summary || undefined,
    });

    const similarLeft = series.length - 1;
    if (similarLeft > 0 && out.length < limit) {
      const orgish =
        orgishKeys ||
        /verband|federation|office|info@/i.test(first.from + first.subject);
      out.push({
        id: `similar:${first.messageId}`,
        from: first.from,
        subject: orgish
          ? lang === "de"
            ? `+${similarLeft} ähnliche Verbands-Updates`
            : `+${similarLeft} similar federation updates`
          : lang === "de"
            ? `+${similarLeft} ähnliche Updates`
            : `+${similarLeft} similar updates`,
        receivedAt: first.receivedAt,
        similarCount: similarLeft,
      });
    } else if (otherSender[0] && out.length < limit && senderSlots >= 2) {
      const second = otherSender[0];
      out.push({
        id: second.messageId,
        from: second.from,
        subject: second.subject,
        receivedAt: second.receivedAt,
        summary: second.summary || undefined,
      });
    }
  }

  return out.slice(0, limit);
}

export type NextMeetingLastResult = {
  kind: "calendar";
  date: string;
  emails: Array<{ ordinal: number; id: string; from: string; subject: string; summary?: string }>;
  events: Array<{
    ordinal: number;
    id: string;
    title: string;
    start: string;
    end: string;
    attendees?: string[];
  }>;
};

export function lastResultFromNextMeeting(
  event: BriefEvent,
  emails: RelatedEmail[],
  tz = DEFAULT_TZ,
): NextMeetingLastResult {
  return {
    kind: "calendar",
    date: localDateInTz(new Date(event.start), tz),
    emails: emails.map((e, i) => ({
      ordinal: i + 1,
      id: e.id,
      from: e.from,
      subject: e.subject,
      ...(e.summary ? { summary: e.summary } : {}),
    })),
    events: [
      {
        ordinal: 1,
        id: event.sourceEventId,
        title: event.title,
        start: event.start,
        end: event.end,
        attendees: event.attendees,
      },
    ],
  };
}

function dayLabel(iso: string, langDe: boolean, now: Date, tz: string): string {
  const today = localDateInTz(now, tz);
  if (iso === today) return langDe ? "heute" : "today";
  if (iso === addDaysToIsoDate(today, 1)) return langDe ? "morgen" : "tomorrow";
  return formatDayLabel(iso, langDe ? "de" : "en", tz);
}

export function detectBriefLang(text: string): "de" | "en" {
  return /\b(der|die|das|und|ich|heute|morgen|gestern|bitte|welche|was|wie|für|nicht|einen|eine|termin|frist|nächstes|nächster|steht|an)\b/i.test(
    text,
  )
    ? "de"
    : "en";
}

/** Generic-menu fallback (including Gemini's "What would you like to do?."). */
export function isGenericFallbackText(text: string): boolean {
  return /^\s*what would you like to do\??\.?\s*$/i.test(text.trim()) ||
    /^\s*was möchtest du tun\??\.?\s*$/i.test(text.trim());
}

export function fallbackWithSuggestions(lang: "de" | "en"): {
  text: string;
  chips: Array<{ label: string; value: string }>;
} {
  if (lang === "de") {
    return {
      text: "Das habe ich nicht verstanden — ich helfe bei Kalender, Mail oder einem Briefing. Was brauchst du?",
      chips: [
        { label: "Nächstes Meeting briefen", value: "Was sollte ich über den nächsten Termin wissen?" },
        { label: "Was ist heute wichtig?", value: "Was ist heute wichtig?" },
        { label: "E-Mail schreiben", value: "E-Mail schreiben" },
      ],
    };
  }
  return {
    text: "I didn't catch that — I can help with calendar, mail, or a briefing. What do you need?",
    chips: [
      { label: "Next meeting brief", value: "what should i know about next meeting?" },
      { label: "What's urgent today?", value: "What's urgent today?" },
      { label: "Write an email", value: "Write an email" },
    ],
  };
}

export function formatNextMeetingBrief(input: {
  resolution: NextMeetingResolution;
  emails: RelatedEmail[];
  lang: "de" | "en";
  now: Date;
  tz?: string;
  /** User asked specifically for tomorrow's first meeting. */
  askedTomorrow?: boolean;
  /** Athlete identities so self-booked slots don't list "with Me". */
  selfHints?: string[];
}): string {
  const tz = input.tz ?? DEFAULT_TZ;
  const de = input.lang === "de";
  const selfHints = input.selfHints?.length ? input.selfHints : DEFAULT_SELF_HINTS;
  if (input.resolution.kind === "none") {
    return de
      ? `Du hast in den nächsten ${input.resolution.horizonDays} Tagen keine Meetings.`
      : `You have no meetings in the next ${input.resolution.horizonDays} days.`;
  }
  const { event, ongoing, noneLeftToday, nextDayIsTomorrow } = input.resolution;
  const dayIso = localDateInTz(new Date(event.start), tz);
  const day = dayLabel(dayIso, de, input.now, tz);
  const time = formatTimeInTz(event.start, tz);
  const end = formatTimeInTz(event.end, tz);
  const solo = isSelfOnlyBlock(event, selfHints);
  const selfBooked = isSelfBookedSlot(event, selfHints);
  const who = formatAttendees(event, selfHints, input.lang);
  const whoMit = formatAttendeesMit(event, selfHints, input.lang);
  const notes = eventDescription(event);
  const emailAbout = aboutBlurbFromEmail(
    input.emails.find((e) => e.summary?.trim())?.summary,
  );
  // Lead "about …" only from calendar notes. Self-booked / solo: never "with <self>".
  const whoBit = whoMit
    ? de
      ? ` mit ${whoMit}`
      : ` with ${whoMit}`
    : solo
      ? ` (${who})`
      : "";
  const aboutBit = notes ? (de ? `, es geht um ${notes}` : `, about ${notes}`) : "";
  const askedTomorrow = Boolean(input.askedTomorrow);
  const eventIsTomorrow = Boolean(input.resolution.nextDayIsTomorrow);

  const lines: string[] = [];
  if (ongoing) {
    const until = formatTimeInTz(ongoing.end, tz);
    lines.push(
      de
        ? `Du bist gerade in „${ongoing.title}“ (bis ${until}).`
        : `You're in “${ongoing.title}” until ${until}.`,
    );
    lines.push("");
  }
  if (askedTomorrow && !eventIsTomorrow) {
    lines.push(
      de
        ? `Morgen nichts — dein nächstes Meeting ist „${event.title}“ ${day} um ${time}${whoBit}${aboutBit}.`
        : `Nothing tomorrow — your next meeting is “${event.title}” ${day} at ${time}${whoBit}${aboutBit}.`,
    );
  } else if (noneLeftToday && nextDayIsTomorrow) {
    lines.push(
      de
        ? `Heute stehen keine weiteren Meetings an. Dein erstes Meeting morgen ist „${event.title}“ um ${time}${whoBit}${aboutBit}.`
        : `No more meetings today. Your first meeting tomorrow is “${event.title}” at ${time}${whoBit}${aboutBit}.`,
    );
  } else if (noneLeftToday) {
    lines.push(
      de
        ? `Heute stehen keine weiteren Meetings an. Als Nächstes: „${event.title}“ ${day} um ${time}${whoBit}${aboutBit}.`
        : `No more meetings today. Next up: “${event.title}” ${day} at ${time}${whoBit}${aboutBit}.`,
    );
  } else {
    lines.push(
      de
        ? `Als Nächstes: „${event.title}“ heute um ${time}–${end}${whoBit}${aboutBit}.`
        : `Next up: “${event.title}” today at ${time}–${end}${whoBit}${aboutBit}.`,
    );
  }

  lines.push("");
  lines.push(de ? "**Wer**" : "**Who**");
  lines.push("");
  lines.push(`- ${who || (de ? "Keine Gäste eingetragen" : "No attendees listed")}`);
  lines.push("");
  lines.push(de ? "**Worum geht's**" : "**About**");
  lines.push("");
  if (notes) {
    lines.push(`- ${notes}`);
  } else if (emailAbout) {
    // Prefer 2–3 sentences from the related stored email preview/summary.
    lines.push(`- ${emailAbout}`);
  } else if (input.emails.length === 0) {
    lines.push(`- ${de ? NO_EVENT_NOTES_DE : NO_EVENT_NOTES_EN}`);
  } else {
    lines.push(`- ${event.title}`);
  }
  if (event.location) {
    lines.push("");
    lines.push(de ? "**Ort**" : "**Location**");
    lines.push("");
    lines.push(`- ${event.location}`);
  }
  if (event.onlineMeetingUrl) {
    lines.push("");
    lines.push(de ? "**Meeting-Link**" : "**Meeting link**");
    lines.push("");
    lines.push(`- ${event.onlineMeetingUrl}`);
  }
  lines.push("");
  lines.push(de ? "**E-Mails**" : "**Emails**");
  lines.push("");
  if (input.emails.length) {
    for (const e of input.emails) {
      if (e.similarCount && e.similarCount > 0) {
        lines.push(`- ${e.subject}`);
        continue;
      }
      const fromLabel = isSelfIdentity(e.from, selfHints)
        ? de
          ? "Ich"
          : "Me"
        : attendeeLabel(e.from, input.lang);
      const brief = e.summary?.trim();
      lines.push(
        brief
          ? `- ${fromLabel} — ${e.subject}: ${brief}`
          : `- ${fromLabel} — ${e.subject}`,
      );
    }
  } else {
    lines.push(
      de
        ? "- Keine passenden gespeicherten E-Mail-Briefings gefunden."
        : "- No matching stored email briefings found.",
    );
  }
  if (notes || input.emails.length) {
    lines.push("");
    lines.push(de ? "**Zum Vorbereiten**" : "**Prep**");
    lines.push("");
    lines.push(
      notes
        ? de
          ? "- Die Notizen im Termin und, falls vorhanden, die gespeicherten Briefings überfliegen und eine klare nächste Aktion festlegen."
          : "- Review the event notes and any stored briefings, and walk out with one clear next step."
        : de
          ? "- Die gespeicherten Briefings überfliegen und eine klare nächste Aktion festlegen."
          : "- Skim the stored briefings and walk out with one clear next step.",
    );
  }
  return lines.join("\n");
}

/** One-shot handler used by tests and as the tool implementation sketch. */
export function runNextMeetingBrief(input: {
  userText: string;
  events: BriefEvent[];
  /** Preferred: BriefingInboxItem / lastResult email summaries (no bodies). */
  briefings?: StoredEmailBriefing[];
  /** Fallback only: mapped via briefingsFromMessages (snippet → summary). */
  messages?: BriefMessage[];
  now: Date;
  tz?: string;
  selfHints?: string[];
}): {
  text: string;
  lastResult?: NextMeetingLastResult;
  focusedEventId?: string;
  toolUsed: "prep_next_meeting";
} {
  const tz = input.tz ?? DEFAULT_TZ;
  const lang = detectBriefLang(input.userText);
  const selfHints = input.selfHints?.length ? input.selfHints : DEFAULT_SELF_HINTS;
  const askedTomorrow = /\b(tomorrow|morgen)\b/i.test(input.userText);
  const resolution = resolveNextMeeting(input.events, input.now, tz, 7, { selfHints });
  const stored = input.briefings ?? briefingsFromMessages(input.messages ?? []);
  const emails =
    resolution.kind === "found"
      ? relatedEmailsForEvent(resolution.event, stored, 3, lang, selfHints)
      : [];
  const text = formatNextMeetingBrief({
    resolution,
    emails,
    lang,
    now: input.now,
    tz,
    askedTomorrow,
    selfHints,
  });
  if (resolution.kind === "none") {
    return { text, toolUsed: "prep_next_meeting" };
  }
  return {
    text,
    lastResult: lastResultFromNextMeeting(resolution.event, emails, tz),
    focusedEventId: resolution.event.sourceEventId,
    toolUsed: "prep_next_meeting",
  };
}
