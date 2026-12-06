/**
 * Deterministic calendar event resolver (v4 §1.2).
 * Gemini/regex supply hints; this module owns truth against ctx.events.
 */

import type { NormalizedEvent } from "../../schemas.ts";
import type { AssistantContext } from "../assistantTypes.ts";
import {
  DEFAULT_TZ,
  addDaysToIsoDate,
  localDateInTz,
  nextWeekdayIso,
} from "../time.ts";
import { resolveOrdinalTarget } from "../context/lastResult.ts";
import { extractTemporalSlots } from "./extractTemporalSlots.ts";

const CLOSE_MATCH_GAP = 3;
/** Events that started more than this before now are past (unless allowPast). */
const PAST_GRACE_MS = 15 * 60 * 1000;

const WEEKDAY_TOKEN =
  "today|tomorrow|heute|morgen|monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag";

const DATE_TOKEN_WEEKDAY: Record<string, number> = {
  sunday: 0,
  sun: 0,
  sonntag: 0,
  monday: 1,
  mon: 1,
  montag: 1,
  tuesday: 2,
  tue: 2,
  dienstag: 2,
  wednesday: 3,
  wed: 3,
  mittwoch: 3,
  thursday: 4,
  thu: 4,
  donnerstag: 4,
  friday: 5,
  fri: 5,
  freitag: 5,
  saturday: 6,
  sat: 6,
  samstag: 6,
};

/** DE ↔ EN title stems used when scoring hints against event titles. */
const EVENT_TITLE_ALIASES: Record<string, string[]> = {
  medizincheck: ["medical", "medical check", "medizincheck", "medizin"],
  medizin: ["medical", "medical check", "medizincheck", "medizin"],
  medical: ["medizincheck", "medical", "medizin", "medical check"],
  gespräch: ["call", "gespräch", "gesprach", "meeting"],
  gesprach: ["call", "gespräch", "gesprach", "meeting"],
  call: ["gespräch", "gesprach", "call", "meeting"],
  training: ["training"],
};

export type ResolveEventRefInput = {
  text: string;
  titleHint?: string;
  eventId?: string;
  ctx: AssistantContext;
};

export type ResolveEventRefResult =
  | { kind: "exact"; event: NormalizedEvent }
  | { kind: "clarify"; candidates: NormalizedEvent[] }
  | { kind: "none" };

function resolveDateToken(
  token: string | undefined,
  now: Date,
  tz = DEFAULT_TZ,
): string | null {
  const t = (token ?? "today").toLowerCase().trim();
  if (t === "today" || t === "heute") return localDateInTz(now, tz);
  if (t === "tomorrow" || t === "morgen") {
    return addDaysToIsoDate(localDateInTz(now, tz), 1);
  }
  if (t === "übermorgen" || t === "uebermorgen" || t === "day after tomorrow") {
    return addDaysToIsoDate(localDateInTz(now, tz), 2);
  }
  if (t === "yesterday" || t === "gestern") {
    return addDaysToIsoDate(localDateInTz(now, tz), -1);
  }
  if (t === "vorgestern") {
    return addDaysToIsoDate(localDateInTz(now, tz), -2);
  }
  if (t === "next week") {
    return addDaysToIsoDate(localDateInTz(now, tz), 7);
  }
  if (t in DATE_TOKEN_WEEKDAY) {
    return nextWeekdayIso(now, DATE_TOKEN_WEEKDAY[t]!, tz);
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  return null;
}

/** Expand a hint token with DE↔EN aliases for title matching. */
function expandEventHintTokens(hint: string): string[] {
  const h = hint.toLowerCase().trim();
  const out = new Set<string>();
  if (h) out.add(h);
  const parts = h.split(/[^a-z0-9äöüß]+/).filter((t) => t.length >= 3);
  for (const p of parts) {
    out.add(p);
    for (const syn of EVENT_TITLE_ALIASES[p] ?? []) out.add(syn);
  }
  for (const [key, syns] of Object.entries(EVENT_TITLE_ALIASES)) {
    if (h.includes(key) || key.includes(h)) {
      out.add(key);
      for (const syn of syns) out.add(syn);
    }
  }
  return [...out];
}

function titleStem(t: string): string {
  return t.toLowerCase().replace(/\s+\d+$/, "").trim();
}

/** True when the user is explicitly asking about a past event. */
export function wantsPastEvent(userText: string): boolean {
  return /\b(last|yesterday|letzte[rn]?|gestern|vergangen)\b/i.test(userText);
}

/** Pronoun / ellipsis references to the focused or last-touched event. */
export function isPronounEventRef(userText: string): boolean {
  const t = userText.trim().toLowerCase();
  return (
    /^(cancel that|cancel it|absagen|sag ab|move it|rename it|verschieb (ihn|es|das|den)|nenn (ihn|das)|umbenennen)\b/i.test(
      t,
    ) ||
    /\b(move|push|shift|cancel|rename|verschieb(?:en|e)?|absagen|umbenennen|nenn(?:e)?|schieb)\s+(it|that|this|ihn|ihm|es|das|den|die|sie)\b/i.test(
      t,
    ) ||
    /\b(move|push|shift|verschieb(?:en|e)?|schieb)\s+(it|es|das|ihn)\s+(to|auf|nach)\b/i.test(t)
  );
}

/** True when the utterance names a concrete event (not just “cancel that”). */
export function hasNamedEventCue(titleHint: string | undefined, userText: string): boolean {
  const hint = (titleHint ?? "").trim().toLowerCase();
  if (hint && hint !== "cancel" && hint !== "meeting" && hint !== "event" && hint !== "termin") {
    return true;
  }
  return /\b(physio|squad|medical|medizincheck|medizin|apex(?:wear)?|hydro|training|selection|camp|committee|nike|gespräch|gesprach|call)\b/i.test(
    userText,
  );
}

/** Day mentioned as the event's current day (“on Wednesday” / “friday's”), not the move target. */
export function sourceDayIsoFromText(
  userText: string,
  now: Date,
  tz: string,
): string | undefined {
  const lower = userText.toLowerCase();
  // Prefer “on/am <day>” before “to/auf <day>”
  const onMatch = lower.match(
    new RegExp(`\\b(?:on|am)\\s+(${WEEKDAY_TOKEN})\\b`, "i"),
  );
  if (onMatch?.[1]) {
    return resolveDateToken(onMatch[1], now, tz) ?? undefined;
  }
  // “cancel the squad meeting on Thursday” — day after title
  const after = lower.match(
    new RegExp(
      `\\b(meeting|call|termin|physio|squad|event|logistics|training|check|medizincheck|gespräch|gesprach)\\s+(?:on|am)\\s+(${WEEKDAY_TOKEN})\\b`,
      "i",
    ),
  );
  if (after?.[2]) {
    return resolveDateToken(after[2], now, tz) ?? undefined;
  }
  // Possessive / suffix / “the Friday …” via shared temporal extractor
  const slots = extractTemporalSlots(userText, now, tz);
  const toDayTarget = /\b(?:to|auf|nach)\s+(today|tomorrow|heute|morgen|monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i.test(
    lower,
  );
  // Possessive / “the Friday squad” / “training tomorrow to the afternoon” (tomorrow = source)
  const possessiveOrThe = new RegExp(
    `\\b(?:the\\s+)?(${WEEKDAY_TOKEN})(?:['']s|s)?\\b`,
    "i",
  ).test(lower);
  const relativeSource =
    /\b(today|tomorrow|heute|morgen)\b/i.test(lower) &&
    !/\b(?:to|auf|nach)\s+(today|tomorrow|heute|morgen)\b/i.test(lower);
  if (slots.dayIso && (possessiveOrThe || relativeSource) && !toDayTarget) {
    return slots.dayIso;
  }
  // Leading possessive day before title (“friday's squad logistics”, “Freitags Training”)
  const possessive = lower.match(
    new RegExp(`\\b(?:the\\s+)?(${WEEKDAY_TOKEN})(?:['']s|s)?\\b`, "i"),
  );
  if (possessive?.[1]) {
    const beforeTo = !new RegExp(`\\b(?:to|auf|nach)\\s+${possessive[1]}\\b`, "i").test(lower);
    if (
      beforeTo ||
      /['']s|freitags|montags|dienstags|mittwochs|donnerstags|samstags|sonntags/i.test(possessive[0])
    ) {
      return resolveDateToken(possessive[1], now, tz) ?? undefined;
    }
  }
  return undefined;
}

export type RankEventsOpts = {
  dayIso?: string;
  tz?: string;
  now?: Date;
  allowPast?: boolean;
};

/** Rank calendar events by title/attendee hint; optional day ISO hard filter. */
export function rankEventsByHint(
  events: NormalizedEvent[],
  hint: string,
  opts?: RankEventsOpts,
): Array<{ e: NormalizedEvent; score: number }> {
  const h = hint.toLowerCase().trim();
  if (!h || h === "cancel" || h === "meeting") {
    return [];
  }
  const tz = opts?.tz ?? DEFAULT_TZ;
  const now = opts?.now ?? new Date();
  const nowMs = now.getTime();
  const allowPast = opts?.allowPast === true;
  const pastCutoff = nowMs - PAST_GRACE_MS;
  const expanded = expandEventHintTokens(h);
  const tokens = expanded.filter((t) => t.length >= 3);

  return events
    .filter((e) => e.status !== "cancelled")
    .map((e) => {
      const endMs = new Date(e.end).getTime();
      const title = e.title.toLowerCase();
      let score = 0;
      let titleHit = false;

      if (title.includes(h) || expanded.some((t) => t.length >= 4 && title.includes(t))) {
        score += 10;
        titleHit = true;
      }
      for (const t of tokens) {
        if (title.includes(t)) {
          score += t.length >= 5 ? 4 : 2;
          titleHit = true;
        }
      }
      for (const a of e.attendees ?? []) {
        const blob = a.toLowerCase();
        if (blob.includes(h) || tokens.some((t) => blob.includes(t))) {
          score += 3;
          titleHit = true;
        }
      }

      // Day / upcoming only boost real title/attendee hits — never match by day alone.
      if (titleHit) {
        if (opts?.dayIso) {
          const day = localDateInTz(new Date(e.start), tz);
          // Weekday/date HARD filter: mismatch → exclude
          if (day !== opts.dayIso) {
            return { e, score: 0 };
          }
          score += 8;
        }
        // Future-preferred: soft-penalize ended events unless allowPast / past words.
        // Keep same-day finished blocks eligible (e.g. “no training tomorrow → today’s block”).
        if (!allowPast && endMs < pastCutoff) {
          score -= 10;
        } else if (endMs >= nowMs) {
          score += 2;
        }
      }
      return { e, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      // Ties → nearest upcoming start
      const aStart = new Date(a.e.start).getTime();
      const bStart = new Date(b.e.start).getTime();
      const aDist = aStart >= nowMs ? aStart - nowMs : Number.POSITIVE_INFINITY;
      const bDist = bStart >= nowMs ? bStart - nowMs : Number.POSITIVE_INFINITY;
      if (aDist !== bDist) return aDist - bDist;
      return a.e.start.localeCompare(b.e.start);
    });
}

/** Score calendar events by title/attendee hint; optional day ISO filter. */
export function scoreEventsByHint(
  events: NormalizedEvent[],
  hint: string,
  opts?: RankEventsOpts,
): NormalizedEvent[] {
  return rankEventsByHint(events, hint, opts).map((x) => x.e);
}

function pickFromRanked(
  ranked: Array<{ e: NormalizedEvent; score: number }>,
  limit = 3,
): ResolveEventRefResult {
  if (ranked.length === 0) return { kind: "none" };
  if (ranked.length === 1) return { kind: "exact", event: ranked[0]!.e };

  if (ranked[0]!.score - ranked[1]!.score < CLOSE_MATCH_GAP) {
    // Same title series (Selection committee 1/2/…) → nearest upcoming, already first
    if (titleStem(ranked[0]!.e.title) === titleStem(ranked[1]!.e.title)) {
      return { kind: "exact", event: ranked[0]!.e };
    }
    return {
      kind: "clarify",
      candidates: ranked.slice(0, limit).map((x) => x.e),
    };
  }
  return { kind: "exact", event: ranked[0]!.e };
}

/** Top 2–3 title matches for clarify chips. */
export function bestEventMatches(
  ctx: AssistantContext,
  hint: string | undefined,
  userText: string,
  limit = 3,
): NormalizedEvent[] {
  const tz = ctx.timeZone ?? DEFAULT_TZ;
  const now = ctx.now ?? new Date();
  const allowPast = wantsPastEvent(userText);
  if (hint && hint !== "cancel") {
    const dayIso = sourceDayIsoFromText(userText, now, tz);
    const ranked = scoreEventsByHint(ctx.events, hint, { dayIso, tz, now, allowPast });
    if (ranked.length) return ranked.slice(0, limit);
  }
  return [...ctx.events]
    .filter((e) => e.status !== "cancelled")
    .filter((e) => {
      if (allowPast) return true;
      // Prefer upcoming / in-progress; keep soft room for same-day finished blocks via ranked path.
      return new Date(e.end).getTime() >= now.getTime() - PAST_GRACE_MS;
    })
    .sort((a, b) => a.start.localeCompare(b.start))
    .slice(0, limit);
}

/**
 * Resolve a calendar event from text + optional title/id hints.
 * Future-only by default; weekday/date is a hard filter; pronouns use focus.
 */
export function resolveEventRef(input: ResolveEventRefInput): ResolveEventRefResult {
  const { text, titleHint, eventId, ctx } = input;
  const tz = ctx.timeZone ?? DEFAULT_TZ;
  const now = ctx.now ?? new Date();
  const allowPast = wantsPastEvent(text);
  const scoreOpts: RankEventsOpts = { tz, now, allowPast };

  if (eventId) {
    const byId = ctx.events.find((e) => e.sourceEventId === eventId);
    if (byId) return { kind: "exact", event: byId };
  }

  const target = resolveOrdinalTarget(text, ctx.focus?.lastResult);
  if (target.kind === "event") {
    const byOrd = ctx.events.find((e) => e.sourceEventId === target.event.id);
    if (byOrd) return { kind: "exact", event: byOrd };
  }

  const named = hasNamedEventCue(titleHint, text);
  const pronoun = isPronounEventRef(text);

  if (named && !pronoun) {
    const hintRaw =
      titleHint && titleHint !== "cancel"
        ? titleHint
        : text.match(
            /\b(physio|squad|medical|medizincheck|medizin|apex(?:wear)?|hydro|training|selection|camp|committee|logistics|gespräch|gesprach|call)\b/i,
          )?.[1];
    if (hintRaw) {
      const dayIso = sourceDayIsoFromText(text, now, tz);
      const ranked = rankEventsByHint(ctx.events, hintRaw, { ...scoreOpts, dayIso });
      return pickFromRanked(ranked);
    }
    // Named but no match — do not fall back to sticky focus (caller clarifies).
    return { kind: "none" };
  }

  // Pronoun / ellipsis → focusedEventId, then lastCreatedEvent
  if (pronoun || !named) {
    if (ctx.focus?.focusedEventId) {
      const byFocus = ctx.events.find((e) => e.sourceEventId === ctx.focus!.focusedEventId);
      if (byFocus) return { kind: "exact", event: byFocus };
    }
    const created = ctx.focus?.lastCreatedEvent;
    if (created?.id) {
      const byCreated = ctx.events.find((e) => e.sourceEventId === created.id);
      if (byCreated) return { kind: "exact", event: byCreated };
    }
  }

  // Never treat an email contextRef as an event id.
  if (eventId && !ctx.messages.some((m) => m.sourceMessageId === eventId)) {
    const byRef = ctx.events.find((e) => e.sourceEventId === eventId);
    if (byRef) return { kind: "exact", event: byRef };
  }

  if (titleHint && titleHint !== "cancel") {
    const dayIso = sourceDayIsoFromText(text, now, tz);
    const ranked = rankEventsByHint(ctx.events, titleHint, { ...scoreOpts, dayIso });
    return pickFromRanked(ranked);
  }

  return { kind: "none" };
}

/** Thin wrapper for legacy call sites that expect a single event or undefined. */
export function resolveCalendarEventId(
  ctx: AssistantContext,
  opts: { eventId?: string; titleHint?: string; userText: string },
): NormalizedEvent | undefined {
  const r = resolveEventRef({
    text: opts.userText,
    titleHint: opts.titleHint,
    eventId: opts.eventId,
    ctx,
  });
  return r.kind === "exact" ? r.event : undefined;
}
