import type { ActionCard } from "../../schemas.ts";
import type { BriefingDoc, MeetingBriefDoc } from "../../model.ts";
import { buildDailyBriefing, type BriefingInboxItem } from "../dailyBriefing.ts";
import { DEMO_PEOPLE, findPeople } from "../demoPeople.ts";
import {
  describeDraftTone,
  detectDraftTone,
  draftReply,
  isDraftRefineRequest,
} from "../draftReply.ts";
import { buildMeetingBrief } from "../meetingBrief.ts";
import { ASSISTANT_NAME, DEFAULT_ATHLETE_PROFILE } from "../profile.ts";
import { triageMessageSync } from "../hybrid.ts";
import {
  buildMeetingIntake,
  meetingIntakeToActionCard,
  parseMeetingRequest,
} from "../scheduleMeeting.ts";
import type { AssistantContext, AssistantTurnResult } from "../assistantTypes.ts";
import {
  addDaysToIsoDate,
  DEFAULT_TZ,
  formatTimeInTz,
  localDateInTz,
  nextWeekdayIso,
  zonedLocalToUtc,
} from "../time.ts";
import type { ToolName } from "./registry.ts";
import { makeAskClarification } from "../context/buildClarifyOptions.ts";
import {
  deadlineInRecapWindow,
  formatDeadlineDay,
  resolveDeadlineTextToIso,
} from "./deadlineResolve.ts";
import type {
  AskClarificationArgsT,
  CreateMeetingArgsT,
  DailyBriefingArgsT,
  DraftReplyArgsT,
  FindContactArgsT,
  FindFreeSlotsArgsT,
  GeneralChatArgsT,
  ListConflictsArgsT,
  MoveMeetingArgsT,
  ReadEmailArgsT,
  RecapArgsT,
  SearchEmailArgsT,
  SetReminderArgsT,
  TrackReplyArgsT,
} from "./zodSchemas.ts";

function triagedInbox(ctx: AssistantContext): BriefingInboxItem[] {
  if (ctx.inbox?.length) return ctx.inbox;
  return ctx.messages
    .filter((m) => !m.labels.includes("SENT") && !m.labels.includes("CATEGORY_PROMOTIONS"))
    .map((message) => {
      const triage = triageMessageSync({ message, body: ctx.bodies?.[message.sourceMessageId] });
      return {
        messageId: message.sourceMessageId,
        bucket: triage.bucket,
        summary: triage.summary,
        deadlines: triage.deadlines,
        subject: message.subject,
        from: message.from,
        receivedAt: message.receivedAt,
      };
    });
}

/** Filler left after stripping “write/draft/email…” — never use these as search query. */
const DRAFT_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "of",
  "for",
  "to",
  "me",
  "my",
  "please",
  "pls",
  "just",
  "some",
  "any",
  "one",
  "this",
  "that",
  "it",
  "and",
  "or",
  "on",
  "in",
  "with",
  "from",
  "about",
  "can",
  "you",
  "could",
  "would",
  "write",
  "draft",
  "email",
  "mail",
  "reply",
  "antwort",
  "entwurf",
  "schreiben",
  "invite",
  "einladung",
]);

function normalizeMailText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[—–−]/g, "-")
    .replace(/[^a-z0-9@._+\s-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Prefer subject/from hits so a pasted thread title doesn’t match unrelated body text (e.g. “priorities… ApexWear”). */
function searchEmails(ctx: AssistantContext, query: string, limit = 5): BriefingInboxItem[] {
  const q = normalizeMailText(query);
  if (!q) return [];
  const inbox = triagedInbox(ctx);

  // Waiting / needs-you mailbox view
  if (
    /\b(needs[_ ]?you|waiting|owing|unanswered|haven.?t answered|needs? (me|you))\b/i.test(query)
  ) {
    return inbox.filter((i) => i.bucket === "needs_you").slice(0, limit);
  }

  const exactSubject = inbox.filter((i) => normalizeMailText(i.subject ?? "") === q);
  if (exactSubject.length) return exactSubject.slice(0, limit);

  const subjectContains = inbox.filter((i) => {
    const sub = normalizeMailText(i.subject ?? "");
    return sub.includes(q) || q.includes(sub);
  });
  if (subjectContains.length) return subjectContains.slice(0, limit);

  // Long / title-like queries: score subject tokens only (never body) so we don’t pull “weekly priorities”.
  const tokens = q.split(/\s+/).filter((t) => t.length > 2 && !DRAFT_STOPWORDS.has(t));
  if (q.length >= 12 && tokens.length >= 2) {
    const scored = inbox
      .map((i) => {
        const sub = normalizeMailText(i.subject ?? "");
        const hits = tokens.filter((t) => sub.includes(t)).length;
        return { i, hits };
      })
      .filter((x) => x.hits >= Math.min(2, tokens.length))
      .sort((a, b) => b.hits - a.hits);
    if (scored.length) return scored.slice(0, limit).map((x) => x.i);
  }

  return inbox
    .filter((i) => {
      const body = ctx.bodies?.[i.messageId] ?? "";
      const blob = normalizeMailText(`${i.subject} ${i.from} ${i.summary} ${body}`);
      return blob.includes(q) || tokens.some((t) => blob.includes(t));
    })
    .slice(0, limit);
}

/**
 * Heuristic: short 1–2 token replies without subject punctuation look like a person name.
 * Longer / punctuated / brand-y lines are treated as subject/topic search.
 */
export function looksLikePersonName(userText: string): boolean {
  const raw = userText.trim();
  if (!raw || raw.length > 48) return false;
  if (/[—–−:@/\\|#*]/.test(raw)) return false;
  if (/\b(re:|fw:|fwd:|campaign|interview|agreement|request|options|invoice|contract)\b/i.test(raw)) {
    return false;
  }
  const parts = raw.split(/\s+/).filter(Boolean);
  if (parts.length === 0 || parts.length > 3) return false;
  // "ApexWear", "Nike", "HydroFuel" — brand tokens, not surnames
  if (parts.some((p) => /[A-Z]{2,}/.test(p) && p.length > 6)) return false;
  if (parts.some((p) => /\d/.test(p) || p.includes("@"))) return false;
  return parts.every((p) => /^[\p{L}][\p{L}'’.-]*$/u.test(p));
}

export type SubjectMatch =
  | { kind: "exact"; item: BriefingInboxItem }
  | { kind: "likely"; items: BriefingInboxItem[] }
  | { kind: "none" };

/** Rank inbox subjects against what the user typed (exact → likely shortlist → none). */
export function matchSubjectsForDraft(ctx: AssistantContext, userText: string): SubjectMatch {
  const q = normalizeMailText(userText);
  if (q.length < 3) return { kind: "none" };
  const inbox = triagedInbox(ctx);

  const exact = inbox.filter((i) => normalizeMailText(i.subject ?? "") === q);
  if (exact.length === 1) return { kind: "exact", item: exact[0]! };
  if (exact.length > 1) return { kind: "likely", items: exact.slice(0, 5) };

  const contains = inbox.filter((i) => {
    const sub = normalizeMailText(i.subject ?? "");
    if (!sub) return false;
    return sub.includes(q) || (q.includes(sub) && sub.length >= 12);
  });
  if (contains.length === 1) return { kind: "exact", item: contains[0]! };
  if (contains.length > 1) return { kind: "likely", items: contains.slice(0, 5) };

  const tokens = q.split(/\s+/).filter((t) => t.length > 2 && !DRAFT_STOPWORDS.has(t));
  if (tokens.length === 0) return { kind: "none" };

  const scored = inbox
    .map((i) => {
      const sub = normalizeMailText(i.subject ?? "");
      const hits = tokens.filter((t) => sub.includes(t)).length;
      const ratio = hits / tokens.length;
      return { i, hits, ratio };
    })
    .filter((x) => x.hits > 0 && (x.ratio >= 0.6 || x.hits >= 3))
    .sort((a, b) => b.hits - a.hits || b.ratio - a.ratio);

  if (!scored.length) return { kind: "none" };
  // Single strong hit (≥80% tokens or all tokens) → treat as exact enough to draft
  if (scored.length === 1 && scored[0]!.ratio >= 0.8) {
    return { kind: "exact", item: scored[0]!.i };
  }
  if (scored[0]!.ratio >= 0.8 && scored[1] && scored[1].ratio < 0.5) {
    return { kind: "exact", item: scored[0]!.i };
  }
  return { kind: "likely", items: scored.slice(0, 5).map((x) => x.i) };
}

/** Back-compat helper: single best subject match when unambiguous. */
export function findMessageBySubject(
  ctx: AssistantContext,
  userText: string,
): BriefingInboxItem | undefined {
  const m = matchSubjectsForDraft(ctx, userText);
  return m.kind === "exact" ? m.item : undefined;
}

function formatMailChoiceList(hits: BriefingInboxItem[]): string {
  return hits
    .map((h, i) => `${i + 1}. ${h.subject} — from ${h.from}${h.summary ? ` (${h.summary})` : ""}`)
    .join("\n");
}

/** Structured help menu when intent is unclear — same visual shape as day briefing. */
export function formatHelpMenu(assistantName: string, needingYou: string[] = []): string {
  const sections: string[] = [
    `${assistantName} here`,
    "",
    "I can help with",
    "• Brief today or tomorrow",
    "• Search mail and draft replies",
    "• Track threads",
    "• Set reminders",
    "• Propose meetings",
  ];

  if (needingYou.length) {
    sections.push("", "Needs attention");
    needingYou.forEach((s, i) => sections.push(`${i + 1}. ${s}`));
  }

  sections.push(
    "",
    "Try asking",
    "• What's urgent today?",
    "• What do I have tomorrow?",
    "• Any calendar conflicts?",
  );

  return sections.join("\n");
}

function formatBriefing(b: BriefingDoc, heading: string): string {
  const emptyDay = /no fixed appointments/i.test(b.scheduleSummary);
  const scheduleItems = emptyDay
    ? [b.scheduleSummary]
    : b.scheduleSummary
        .split(/\s·\s/)
        .map((s) => s.trim())
        .filter(Boolean);

  const sections: string[] = [heading, ""];

  sections.push("Schedule");
  if (scheduleItems.length === 0) {
    sections.push("• Nothing on the calendar");
  } else if (emptyDay) {
    sections.push(`• ${scheduleItems[0]}`);
  } else {
    for (const item of scheduleItems) sections.push(`• ${item}`);
  }

  if (b.conflicts.length) {
    sections.push("", "Conflicts");
    for (const c of b.conflicts) sections.push(`• ${c.note}`);
  }

  if (b.topEmails.length) {
    sections.push("", "Needs attention");
    b.topEmails.forEach((t, i) => sections.push(`${i + 1}. ${t.summary}`));
  }

  if (b.deadlines.length) {
    sections.push("", "Deadlines");
    for (const d of b.deadlines) sections.push(`• ${d}`);
  }

  if (b.restGaps.length) {
    sections.push("", "Protect");
    sections.push(`• ${b.restGaps[0]}`);
  }

  return sections.join("\n");
}

function formatClock(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatConflicts(ctx: AssistantContext, rangeHint?: string): string {
  const eventsById = Object.fromEntries(ctx.events.map((e) => [e.sourceEventId, e]));
  const now = ctx.now ?? new Date();
  const range = (rangeHint ?? "all").toLowerCase();
  const horizonMs =
    range === "today"
      ? 24 * 60 * 60_000
      : range === "week"
        ? 7 * 24 * 60 * 60_000
        : 21 * 24 * 60 * 60_000;

  const conflicts = ctx.conflicts.filter((c) => {
    const t = new Date(c.overlapStart).getTime();
    return t >= now.getTime() - 60 * 60_000 && t <= now.getTime() + horizonMs;
  });

  if (conflicts.length === 0) {
    return "No calendar conflicts across Google and Microsoft in that window.";
  }

  const lines = conflicts.slice(0, 8).map((c, i) => {
    const a = eventsById[c.eventIdA];
    const b = eventsById[c.eventIdB];
    const aLabel = a
      ? `“${a.title}” (${a.source === "microsoft" ? "MS" : "G"})`
      : c.eventIdA;
    const bLabel = b
      ? `“${b.title}” (${b.source === "microsoft" ? "MS" : "G"})`
      : c.eventIdB;
    return `${i + 1}. ${aLabel} overlaps ${bLabel}\n   ${formatClock(c.overlapStart)} – ${formatClock(c.overlapEnd)}`;
  });

  return [
    `Found ${conflicts.length} calendar conflict${conflicts.length === 1 ? "" : "s"} across Google + Microsoft:`,
    ...lines,
    "Nothing was auto-resolved — fix them in Today → Coming up.",
  ].join("\n");
}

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

/**
 * Accept today/tomorrow/übermorgen, weekday names, or YYYY-MM-DD.
 * Anything else → null (ask — never Invalid Date / help menu).
 */
function resolveDateToken(
  token: string | undefined,
  now: Date,
  tz = "Europe/Berlin",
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

function askWhichDay(ctx: AssistantContext): AssistantTurnResult {
  return {
    message: {
      role: "assistant",
      text: "Which day do you mean?",
      sources: [],
      contextRef: ctx.contextRef,
    },
    actionCards: [],
    routeSource: "clarify",
  };
}

/** Keep only meaningful tokens for mail search (drops “for for”, “of”, etc.). */
export function cleanDraftSearchQuery(...parts: Array<string | undefined | null>): string | undefined {
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    if (!part) continue;
    for (const raw of part.toLowerCase().split(/[^a-z0-9.@_+-]+/i)) {
      const t = raw.trim();
      if (!t || t.length < 2) continue;
      if (DRAFT_STOPWORDS.has(t)) continue;
      if (seen.has(t)) continue;
      seen.add(t);
      tokens.push(t);
    }
  }
  return tokens.length ? tokens.join(" ") : undefined;
}

/** Pull who/topic hints out of casual draft asks. */
export function extractDraftHints(userText: string): {
  fromHint?: string;
  topic?: string;
  query?: string;
  intent?: string;
} {
  const text = userText.trim();
  const lower = text.toLowerCase();
  const fromRaw =
    lower.match(/\b(?:from|von|by)\s+([a-z0-9._@+-]+(?:\s+[a-z0-9._@+-]+)?)/i)?.[1] ??
    // German “an X” — don’t treat English “an email” as a recipient
    lower.match(/\b(?:to|für|reply(?:ing)?\s+to)\s+([a-z0-9._@+-]+(?:\s+[a-z0-9._@+-]+)?)/i)?.[1] ??
    lower.match(/\ban\s+(?!email\b|mail\b|reply\b)([a-z0-9._@+-]+(?:\s+[a-z0-9._@+-]+)?)/i)?.[1];
  const from =
    fromRaw && !DRAFT_STOPWORDS.has(fromRaw.toLowerCase()) ? fromRaw : undefined;
  const topic =
    lower.match(/\b(?:about|re|bezüglich|wegen|zum thema)\s+(.+)$/i)?.[1]?.trim() ??
    undefined;
  let intent: string | undefined;
  if (/\baccept|confirm|yes\b/i.test(lower)) intent = "accept";
  if (/\bdeclin|reject|can't|cannot|no thanks\b/i.test(lower)) intent = "decline";

  const stripped = text
    .replace(
      /\b(can you|could you|please|pls|write|draft|email|mail|reply|antwort|entwurf|schreiben|of an?|an?|for)\b/gi,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();

  const query = cleanDraftSearchQuery(from, topic, stripped);

  return {
    fromHint: from?.trim(),
    topic: topic?.replace(/[?.!]+$/, "").trim(),
    query,
    intent,
  };
}

function proposeDraftCard(
  ctx: AssistantContext,
  messageId: string,
  intent?: string,
): AssistantTurnResult | null {
  const message = ctx.messages.find((m) => m.sourceMessageId === messageId);
  if (!message) return null;
  const refining =
    Boolean(ctx.activeEmail?.draftBody?.trim()) &&
    (ctx.activeEmail?.messageId === messageId || !ctx.activeEmail?.messageId);
  const draft = draftReply({
    message,
    body: ctx.bodies?.[message.sourceMessageId] ?? ctx.activeEmail?.bodyPreview,
    intent,
    profile: ctx.profile,
    baseBody: refining ? ctx.activeEmail?.draftBody : undefined,
  });
  const actionCards: ActionCard[] = [
    {
      type: "send_email",
      title: refining ? "Updated reply" : "Send reply",
      summary: draft.body.slice(0, 140),
      payload: {
        to: message.from,
        subject: `Re: ${message.subject}`,
        body: draft.body,
        threadId: message.threadId,
        messageId: message.sourceMessageId,
        sources: draft.sources,
      },
      status: "proposed",
      sources: draft.sources,
    },
  ];
  // Keep chat light: first draft explains Approve once; refinements mirror what they asked.
  let text: string;
  if (refining) {
    const tone = detectDraftTone(intent);
    const label =
      tone === "default" && isDraftRefineRequest(intent)
        ? "adjusted"
        : describeDraftTone(tone === "default" ? "natural" : tone);
    text = `Made it ${label}.`;
  } else {
    text = `Draft ready for “${message.subject}”. Approve to send — nothing goes out without you.`;
  }
  return {
    message: {
      role: "assistant",
      text,
      sources: draft.sources,
      actionCards,
      contextRef: ctx.contextRef,
    },
    actionCards,
  };
}

/**
 * Draft intake: say yes → need who/topic →
 * - person name → search From
 * - not a name (subject/topic as written) → match subjects (exact draft / likely ask which)
 */
/** Show original email body — what she expects for “what was the original email about?” */
export function runReadEmailHandler(
  args: ReadEmailArgsT,
  ctx: AssistantContext,
  _userText: string,
): AssistantTurnResult {
  const messageId = args.messageId || ctx.contextRef;
  let message = messageId
    ? ctx.messages.find((m) => m.sourceMessageId === messageId)
    : undefined;

  if (!message && args.query) {
    const matched = matchSubjectsForDraft(ctx, args.query);
    if (matched.kind === "exact") {
      message = ctx.messages.find((m) => m.sourceMessageId === matched.item.messageId);
    } else if (matched.kind === "likely") {
      return {
        message: {
          role: "assistant",
          text: `A few emails could be the one:\n${formatMailChoiceList(matched.items)}\n\nWhich should I open (number or subject)?`,
          sources: matched.items.map((h) => h.messageId),
          contextRef: ctx.contextRef,
        },
        actionCards: [],
        toolUsed: "read_email",
        routeSource: "clarify",
      };
    } else {
      const hits = searchEmails(ctx, args.query, 5);
      if (hits.length === 1) {
        message = ctx.messages.find((m) => m.sourceMessageId === hits[0]!.messageId);
      } else if (hits.length > 1) {
        return {
          message: {
            role: "assistant",
            text: `A few emails fit “${args.query}”:\n${formatMailChoiceList(hits)}\n\nWhich should I open?`,
            sources: hits.map((h) => h.messageId),
            contextRef: ctx.contextRef,
          },
          actionCards: [],
          toolUsed: "read_email",
          routeSource: "clarify",
        };
      }
    }
  }

  if (!message) {
    return {
      message: {
        role: "assistant",
        text: "Which email should I open? Paste the subject, or tell me who it’s from.",
        sources: [],
        contextRef: ctx.contextRef,
      },
      actionCards: [],
      toolUsed: "read_email",
      routeSource: "clarify",
    };
  }

  const body =
    ctx.bodies?.[message.sourceMessageId]?.trim() ||
    message.snippet?.trim() ||
    "(No body text in the demo seed for this message.)";

  return {
    message: {
      role: "assistant",
      text: [
        `Here’s the original email:`,
        ``,
        `From: ${message.from}`,
        `Subject: ${message.subject}`,
        `Received: ${message.receivedAt}`,
        ``,
        body,
      ].join("\n"),
      sources: [message.sourceMessageId],
      contextRef: message.sourceMessageId,
    },
    actionCards: [],
    toolUsed: "read_email",
  };
}

export function runDraftReplyHandler(
  args: DraftReplyArgsT,
  ctx: AssistantContext,
  userText: string,
): AssistantTurnResult {
  const hints = extractDraftHints(userText);
  const messageId = args.messageId || ctx.activeEmail?.messageId || ctx.contextRef;
  const intent = args.intent || hints.intent || userText;
  const rawHint = (args.topic || args.query || args.fromHint || userText).trim();

  // Topic Ask / pinned email: always draft or refine that thread first.
  if (messageId && (ctx.activeEmail?.messageId === messageId || ctx.contextRef === messageId)) {
    const drafted = proposeDraftCard(ctx, messageId, intent);
    if (drafted) return drafted;
  }

  if (messageId) {
    const drafted = proposeDraftCard(ctx, messageId, intent);
    if (drafted) return drafted;
  }

  const cleaned = cleanDraftSearchQuery(
    args.fromHint,
    args.topic,
    args.query,
    hints.fromHint,
    hints.topic,
    hints.query,
  );

  // Bare “write a draft” / “draft of email” with no who/topic/subject yet
  const bareDraftAsk =
    /^(can you |could you )?(please )?(write|draft)\b[\w\s'-]*\b(email|mail|reply|entwurf)?\s*\??$/i.test(
      rawHint,
    ) ||
    (/^\s*(write|draft)\b/i.test(rawHint) &&
      !/\b(from|about|to)\s+\S+/i.test(rawHint) &&
      !/[—–:]/.test(rawHint) &&
      !cleaned);
  if (bareDraftAsk && matchSubjectsForDraft(ctx, rawHint).kind === "none") {
    return {
      message: {
        role: "assistant",
        text: `Yes — I can draft that. Who is the email from, and what’s the topic (or paste the subject)? Once I know, I’ll find the thread and propose a reply for your Approve.`,
        sources: [],
        contextRef: ctx.contextRef,
      },
      actionCards: [],
      toolUsed: "draft_reply",
      routeSource: "clarify",
    };
  }

  // Person name / short from-hint → search sender (and light subject fallback)
  if (looksLikePersonName(rawHint) || (hints.fromHint && looksLikePersonName(hints.fromHint))) {
    const who = hints.fromHint || args.fromHint || rawHint;
    const fromHits = triagedInbox(ctx)
      .filter((i) => normalizeMailText(`${i.from} ${i.subject ?? ""}`).includes(normalizeMailText(who)))
      .slice(0, 5);
    if (fromHits.length === 1) {
      const drafted = proposeDraftCard(ctx, fromHits[0]!.messageId, intent);
      if (drafted) return drafted;
    }
    if (fromHits.length > 1) {
      return {
        message: {
          role: "assistant",
          text: `Yes — a few emails involve “${who}”:\n${formatMailChoiceList(fromHits)}\n\nWhich one should I reply to (number or subject)?`,
          sources: fromHits.map((h) => h.messageId),
          contextRef: ctx.contextRef,
        },
        actionCards: [],
        toolUsed: "draft_reply",
        routeSource: "clarify",
      };
    }
  }

  // Not a name → treat as subject/topic as written (general: any pasted subject line)
  const subjectQuery = rawHint.length >= 3 ? rawHint : cleaned ?? rawHint;
  const matched = matchSubjectsForDraft(ctx, subjectQuery);

  if (matched.kind === "exact") {
    const drafted = proposeDraftCard(ctx, matched.item.messageId, intent);
    if (drafted) return drafted;
  }

  if (matched.kind === "likely") {
    return {
      message: {
        role: "assistant",
        text: `Yes — I couldn’t lock one thread with 100% certainty. Most likely matches for “${subjectQuery}”:\n${formatMailChoiceList(matched.items)}\n\nWhich email did you mean (number or full subject)?`,
        sources: matched.items.map((h) => h.messageId),
        contextRef: ctx.contextRef,
      },
      actionCards: [],
      toolUsed: "draft_reply",
      routeSource: "clarify",
    };
  }

  // Last resort: broader search (still prefer asking over a wrong draft)
  const hits = cleaned ? searchEmails(ctx, cleaned, 5) : [];
  if (hits.length === 1) {
    const drafted = proposeDraftCard(ctx, hits[0]!.messageId, intent);
    if (drafted) return drafted;
  }
  if (hits.length > 1) {
    return {
      message: {
        role: "assistant",
        text: `Yes — a few emails might fit “${subjectQuery}”:\n${formatMailChoiceList(hits)}\n\nWhich one should I use (number or subject)?`,
        sources: hits.map((h) => h.messageId),
        contextRef: ctx.contextRef,
      },
      actionCards: [],
      toolUsed: "draft_reply",
      routeSource: "clarify",
    };
  }

  return {
    message: {
      role: "assistant",
      text: `Yes — happy to draft. I couldn’t find a subject matching “${subjectQuery}”. Paste the subject as it appears in your inbox, or tell me who it’s from.`,
      sources: [],
      contextRef: ctx.contextRef,
    },
    actionCards: [],
    toolUsed: "draft_reply",
    routeSource: "clarify",
  };
}

export function runToolHandler(
  tool: ToolName,
  args: unknown,
  ctx: AssistantContext,
  userText: string,
): AssistantTurnResult {
  const profile = ctx.profile ?? DEFAULT_ATHLETE_PROFILE;
  const assistantName = profile.assistantName ?? ASSISTANT_NAME;
  const now = ctx.now ?? new Date();
  const sources: string[] = [];
  const actionCards: ActionCard[] = [];

  switch (tool) {
    case "find_free_slots": {
      const a = args as FindFreeSlotsArgsT;
      const tz = ctx.timeZone ?? DEFAULT_TZ;
      const dateIso = resolveDateToken(a.date, now, tz);
      if (!dateIso) return askWhichDay(ctx);
      const proposal = parseMeetingRequest({
        text: [
          userText,
          a.durationMinutes ? `${a.durationMinutes} min` : "",
          a.partOfDay ?? "",
          a.attendee ? `with ${a.attendee}` : "",
        ]
          .filter(Boolean)
          .join(" "),
        events: ctx.events,
        profile,
        now,
        targetDateIso: /^\d{4}-\d{2}-\d{2}$/.test(dateIso) ? dateIso : undefined,
      });
      if (a.durationMinutes) proposal.durationMinutes = a.durationMinutes;
      if (a.partOfDay) proposal.partOfDay = a.partOfDay;
      if (a.attendee && !proposal.withWhom) proposal.withWhom = a.attendee;
      const intake = buildMeetingIntake(proposal);
      return {
        message: {
          role: "assistant",
          text: [
            `Here are free times around ${dateIso} (Europe/Berlin).`,
            "Pick a slot, name, duration — Skip optional attendees/location — then Propose → Approve.",
          ].join("\n"),
          sources,
          contextRef: ctx.contextRef,
        },
        actionCards: [],
        meetingIntake: intake,
      };
    }
    case "create_meeting": {
      const a = args as CreateMeetingArgsT;
      const proposal = parseMeetingRequest({
        text: `${a.title} ${a.start} ${a.durationMinutes} min ${a.attendees ?? ""}`,
        events: ctx.events,
        profile,
        now,
      });
      const slot = proposal.suggestedSlots[0];
      if (!slot || !a.title || !a.durationMinutes) {
        const intake = buildMeetingIntake(proposal);
        return {
          message: {
            role: "assistant",
            text: "I still need a couple of details before proposing the event.",
            sources,
            contextRef: ctx.contextRef,
          },
          actionCards: [],
          meetingIntake: intake,
        };
      }
      const card = meetingIntakeToActionCard({
        title: a.title,
        durationMinutes: a.durationMinutes,
        start: slot.start,
        end: slot.end,
        attendees: a.attendees,
        location: a.location,
        conferenceLink: a.conferenceLink,
      });
      actionCards.push(card);
      return {
        message: {
          role: "assistant",
          text: `Proposed “${a.title}”. Approve to create in Google — nothing is written without you.`,
          sources,
          actionCards,
          contextRef: ctx.contextRef,
        },
        actionCards,
      };
    }
    case "set_reminder": {
      const a = args as SetReminderArgsT;
      actionCards.push({
        type: "create_reminder",
        title: "Create reminder",
        summary: a.text,
        payload: { when: a.when, text: a.text },
        status: "proposed",
      });
      return {
        message: {
          role: "assistant",
          text: "Reminder proposed. Approve to save it — nothing is scheduled without you.",
          sources,
          actionCards,
          contextRef: ctx.contextRef,
        },
        actionCards,
      };
    }
    case "search_email": {
      const a = args as SearchEmailArgsT;
      // Context-seeded draft reply when Ask opened on a message
      if (
        ctx.contextRef &&
        (ctx.contextRef === a.query || /reply|draft|accept/i.test(userText))
      ) {
        return runDraftReplyHandler(
          {
            messageId: ctx.contextRef,
            query: a.query,
            intent: userText,
          },
          ctx,
          userText,
        );
      }
      const hits = searchEmails(ctx, a.query, 4);
      sources.push(...hits.map((h) => h.messageId));
      const waiting =
        /\b(needs[_ ]?you|waiting|owing|unanswered|haven.?t answered|needs? (me|you))\b/i.test(
          a.query,
        );
      return {
        message: {
          role: "assistant",
          text: hits.length
            ? [
                waiting ? "Emails waiting on you:" : null,
                ...hits.map(
                  (h, i) =>
                    `${i + 1}. ${h.subject} — ${h.summary}${waiting ? ` [${h.bucket}]` : ""}`,
                ),
              ]
                .filter(Boolean)
                .join("\n")
            : waiting
              ? "Nothing in needs_you right now."
              : "No matching emails in the demo inbox.",
          sources,
          contextRef: ctx.contextRef,
        },
        actionCards,
      };
    }
    case "draft_reply": {
      const a = args as DraftReplyArgsT;
      const hasMsg =
        Boolean(a.messageId) ||
        Boolean(ctx.contextRef) ||
        Boolean(ctx.activeEmail?.messageId) ||
        Boolean(a.query) ||
        (Boolean(a.fromHint) && !/^(him|her|them|ihm|ihr)$/i.test(a.fromHint!));
      if (!hasMsg) {
        const built = makeAskClarification({
          question: /antwort/i.test(userText) ? "Welche Mail meinst du?" : "Which email do you mean?",
          slot: "message",
          ctx,
          forTool: "draft_reply",
          partialArgs: { intent: a.intent ?? userText },
          utterance: userText,
        });
        return {
          message: {
            role: "assistant",
            text: built.question,
            sources: built.options.map((o) => o.value),
            contextRef: ctx.contextRef,
            clarifyOptions: built.options,
          },
          actionCards: [],
          toolUsed: "ask_clarification",
          routeSource: "clarify",
          pendingClarification: built.pending,
        };
      }
      return runDraftReplyHandler(a, ctx, userText);
    }
    case "read_email": {
      return runReadEmailHandler(args as ReadEmailArgsT, ctx, userText);
    }
    case "find_contact": {
      const a = args as FindContactArgsT;
      const people = ctx.people?.length ? ctx.people : DEMO_PEOPLE;
      const hits = findPeople(people, a.query, 5);
      if (!hits.length) {
        return {
          message: {
            role: "assistant",
            text: `I couldn't find a contact matching “${a.query}”.`,
            sources: [],
            contextRef: ctx.contextRef,
          },
          actionCards: [],
        };
      }
      const lines = hits.map((p) => {
        const name = p.names[0] ?? p.emails[0] ?? "?";
        const recent = ctx.messages
          .filter((m) => {
            const blob = `${m.from} ${m.to.join(" ")}`.toLowerCase();
            return p.emails.some((e) => blob.includes(e.toLowerCase()));
          })
          .slice(0, 2)
          .map((m) => m.subject);
        return [
          `- ${name}${p.role ? ` · ${p.role}` : ""}${p.org ? ` @ ${p.org}` : ""}`,
          p.emails[0] ? `  email: ${p.emails[0]}` : null,
          recent.length ? `  recent: ${recent.join("; ")}` : null,
          p.facts[0] ? `  note: ${p.facts[0].text}` : null,
        ]
          .filter(Boolean)
          .join("\n");
      });
      return {
        message: {
          role: "assistant",
          text: [`Contacts for “${a.query}”:`, ...lines].join("\n"),
          sources: [],
          contextRef: ctx.contextRef,
        },
        actionCards: [],
      };
    }
    case "ask_clarification": {
      const a = args as AskClarificationArgsT;
      // Already asked once → don't ask again; act on best guess.
      if ((ctx.focus?.clarifyCount ?? 0) >= 1) {
        return runToolHandler("recap", { from: "yesterday" }, ctx, userText);
      }
      let options = (a.options ?? []).filter((o) => o?.label && o?.value).slice(0, 3);
      if (options.length < 2) {
        const built = makeAskClarification({
          question: a.question || "What would you like to do?",
          slot: a.missing_slot || "intent",
          ctx,
          forTool: a.for_tool,
          bestGuess: a.best_guess,
          utterance: userText,
        });
        options = built.options;
      }
      // Bare question with no real options → fall back to most likely read-only tool (recap).
      if (options.length < 2) {
        return runToolHandler("recap", { from: "yesterday" }, ctx, userText);
      }
      const bestGuess = a.best_guess ?? options[0]!.value;
      const ordered =
        bestGuess && options.some((o) => o.value === bestGuess)
          ? [options.find((o) => o.value === bestGuess)!, ...options.filter((o) => o.value !== bestGuess)].slice(
              0,
              3,
            )
          : options;
      const question = (a.question || "").trim() || "Which one did you mean?";
      const pending = {
        question,
        forTool: a.for_tool,
        missingSlot: a.missing_slot,
        options: ordered,
        bestGuess,
        askedAt: now.toISOString(),
        utterance: userText,
        partialArgs: {},
      };
      return {
        message: {
          role: "assistant",
          text: question,
          sources: [],
          contextRef: ctx.contextRef,
          clarifyOptions: ordered,
        },
        actionCards: [],
        toolUsed: "ask_clarification",
        routeSource: "clarify",
        pendingClarification: pending,
      };
    }
    case "move_meeting": {
      const a = args as MoveMeetingArgsT;
      const eventId = a.eventId || ctx.contextRef;
      const event = eventId
        ? ctx.events.find((e) => e.sourceEventId === eventId)
        : a.titleHint && a.titleHint !== "cancel"
          ? ctx.events.find((e) => e.title.toLowerCase().includes(a.titleHint!.toLowerCase()))
          : undefined;
      if (a.titleHint === "cancel" || /\bcancel\b|\babsagen\b/i.test(userText)) {
        const target =
          event ??
          (eventId ? ctx.events.find((e) => e.sourceEventId === eventId) : undefined);
        if (target) {
          const card: ActionCard = {
            type: "update_event",
            title: `Cancel “${target.title}”`,
            summary: "Propose cancelling this event (approve to apply).",
            payload: { eventId: target.sourceEventId, cancel: true, title: target.title },
            status: "proposed",
            sources: [target.sourceEventId],
            viaAgent: "scheduler",
          };
          return {
            message: {
              role: "assistant",
              text: `I've prepared cancelling “${target.title}” — approve to confirm.`,
              sources: [target.sourceEventId],
              contextRef: ctx.contextRef,
            },
            actionCards: [card],
            toolUsed: "move_meeting",
          };
        }
      }
      if (!event) {
        const built = makeAskClarification({
          question: /verschieb|termin/i.test(userText)
            ? "Welchen Termin meinst du?"
            : "Which meeting do you mean?",
          slot: "event",
          ctx,
          forTool: "move_meeting",
          partialArgs: { newTime: a.newTime },
          utterance: userText,
        });
        return {
          message: {
            role: "assistant",
            text: built.question,
            sources: [],
            contextRef: ctx.contextRef,
            clarifyOptions: built.options,
          },
          actionCards: [],
          toolUsed: "ask_clarification",
          routeSource: "clarify",
          pendingClarification: built.pending,
        };
      }
      if (!a.newTime) {
        const built = makeAskClarification({
          question: /montag|monday/i.test(userText)
            ? "When on Monday should I move it?"
            : "What time should I move it to?",
          slot: "new_time",
          ctx,
          forTool: "move_meeting",
          partialArgs: { eventId: event.sourceEventId },
          utterance: userText,
          lastDate: undefined,
        });
        return {
          message: {
            role: "assistant",
            text: built.question,
            sources: [event.sourceEventId],
            contextRef: ctx.contextRef,
            clarifyOptions: built.options,
          },
          actionCards: [],
          toolUsed: "ask_clarification",
          routeSource: "clarify",
          pendingClarification: built.pending,
        };
      }
      const card: ActionCard = {
        type: "update_event",
        title: `Move “${event.title}”`,
        summary: `Propose new start ${a.newTime} (approve to apply).`,
        payload: {
          eventId: event.sourceEventId,
          newStart: a.newTime,
          title: event.title,
        },
        status: "proposed",
        sources: [event.sourceEventId],
        viaAgent: "scheduler",
      };
      return {
        message: {
          role: "assistant",
          text: `I've prepared moving “${event.title}” to ${a.newTime} — approve to save.`,
          sources: [event.sourceEventId],
          contextRef: ctx.contextRef,
        },
        actionCards: [card],
        toolUsed: "move_meeting",
      };
    }
    case "daily_briefing": {
      const a = args as DailyBriefingArgsT;
      const inbox = triagedInbox(ctx);
      const tz = ctx.timeZone ?? DEFAULT_TZ;
      const dateIso = resolveDateToken(a.date, now, tz);
      if (!dateIso) return askWhichDay(ctx);
      const [y, m, d] = dateIso.split("-").map(Number);
      const day = zonedLocalToUtc(y!, m!, d!, 12, 0, tz);
      const briefing = buildDailyBriefing({
        date: day,
        events: ctx.events,
        conflicts: ctx.conflicts,
        inbox,
        profile,
        now,
        timeZone: tz,
      });
      sources.push(...briefing.sourceMessageIds);
      const weekday = day.toLocaleDateString("en-GB", {
        weekday: "short",
        day: "numeric",
        month: "short",
        timeZone: tz,
      });
      const todayIso = localDateInTz(now, tz);
      const tomorrowIso = addDaysToIsoDate(todayIso, 1);
      const rel =
        a.date?.toLowerCase() === "tomorrow" ||
        a.date?.toLowerCase() === "morgen" ||
        dateIso === tomorrowIso
          ? "Tomorrow"
          : a.date?.toLowerCase() === "today" ||
              a.date?.toLowerCase() === "heute" ||
              !a.date ||
              dateIso === todayIso
            ? "Today"
            : null;
      const heading = rel ? `${rel} · ${weekday}` : weekday;
      return {
        message: {
          role: "assistant",
          text: formatBriefing(briefing, heading),
          sources,
          contextRef: ctx.contextRef,
        },
        actionCards,
        briefingDate: dateIso,
      };
    }
    case "recap": {
      const a = args as RecapArgsT;
      const tz = ctx.timeZone ?? DEFAULT_TZ;
      const todayIso = localDateInTz(now, tz);
      const yesterdayIso = addDaysToIsoDate(todayIso, -1);
      const fromIso =
        resolveDateToken(a.from ?? "yesterday", now, tz) ?? yesterdayIso;
      const toIso = resolveDateToken(a.to ?? fromIso, now, tz) ?? fromIso;
      const rangeStart = fromIso <= toIso ? fromIso : toIso;
      const rangeEnd = fromIso <= toIso ? toIso : fromIso;
      const focusDeadlines = a.focus === "deadlines";
      const de = /\b(gestern|frist|fällig|verpasst|offen)\b/i.test(userText);

      const dayLabel = (iso: string) => {
        const [y, m, d] = iso.split("-").map(Number);
        const day = zonedLocalToUtc(y!, m!, d!, 12, 0, tz);
        return day.toLocaleDateString("en-GB", {
          weekday: "short",
          day: "numeric",
          month: "short",
          timeZone: tz,
        });
      };

      const inRange = (isoInstant: string) => {
        const d = new Date(isoInstant);
        if (Number.isNaN(d.getTime())) return false;
        const day = localDateInTz(d, tz);
        return day >= rangeStart && day <= rangeEnd;
      };
      const deadlineMentionsDay = (raw: string) => {
        if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return inRange(raw);
        return raw.includes(rangeStart);
      };

      const meetings = ctx.events
        .filter((e) => inRange(e.start) && e.status !== "cancelled")
        .sort((a, b) => a.start.localeCompare(b.start));
      const missedOrDeclined = ctx.events
        .filter((e) => inRange(e.start) && e.status === "cancelled")
        .sort((a, b) => a.start.localeCompare(b.start));

      const inbox = triagedInbox(ctx);
      const needingReply = inbox.filter((i) => {
        const msg = ctx.messages.find((m) => m.sourceMessageId === i.messageId);
        if (!msg) return i.bucket === "needs_you" || i.bucket === "needs_manager";
        if (!inRange(msg.receivedAt)) return false;
        if (msg.labels.includes("SENT")) return false;
        return (
          i.bucket === "needs_you" ||
          i.bucket === "needs_manager" ||
          i.bucket === "quick_reply" ||
          msg.labels.some((l) => /unread/i.test(l))
        );
      });

      const openItems = inbox
        .filter((i) => i.bucket === "needs_you" || i.bucket === "needs_manager")
        .filter((i) => {
          const msg = ctx.messages.find((m) => m.sourceMessageId === i.messageId);
          return msg
            ? inRange(msg.receivedAt) ||
                i.deadlines.some((d) => deadlineMentionsDay(d))
            : true;
        })
        .slice(0, 5);

      const reminderish = ctx.messages.filter(
        (m) =>
          inRange(m.receivedAt) &&
          (/remind/i.test(m.subject) || m.labels.some((l) => /remind/i.test(l))),
      );

      // Deadlines from inbox + subject/snippet cues
      const deadlineLines: string[] = [];
      const seenDeadline = new Set<string>();
      for (const i of inbox) {
        const msg = ctx.messages.find((m) => m.sourceMessageId === i.messageId);
        const body = ctx.bodies?.[i.messageId] ?? msg?.snippet ?? "";
        const blob = `${i.subject} ${i.summary} ${body}`;
        const mentionedInRange = msg ? inRange(msg.receivedAt) : false;
        const rawDeadlines = [
          ...i.deadlines,
          ...(blob.match(
            /\b(?:deadline|due|by|until|bis|frist|fällig)[^.\n]{0,40}/gi,
          ) ?? []),
        ];
        const anchor = msg ? new Date(msg.receivedAt) : now;
        for (const raw of rawDeadlines) {
          const dueIso = resolveDeadlineTextToIso(raw, anchor, tz);
          if (
            !deadlineInRecapWindow(dueIso, rangeStart, rangeEnd, mentionedInRange) &&
            !(mentionedInRange && /deadline|frist|fällig|due/i.test(blob))
          ) {
            continue;
          }
          const key = `${i.messageId}:${dueIso ?? raw}`;
          if (seenDeadline.has(key)) continue;
          seenDeadline.add(key);
          const when = dueIso ? formatDeadlineDay(dueIso, tz) : raw.slice(0, 40);
          const fromName = i.from.split("@")[0] ?? i.from;
          deadlineLines.push(`• ${when} — ${i.subject} (from ${fromName})`);
          sources.push(i.messageId);
          if (deadlineLines.length >= 8) break;
        }
        if (deadlineLines.length >= 8) break;
      }
      // Optional tasks store
      for (const task of ctx.tasks ?? []) {
        if (task.done) continue;
        const dueIso = task.due
          ? /^\d{4}-\d{2}-\d{2}/.test(task.due)
            ? task.due.slice(0, 10)
            : resolveDeadlineTextToIso(task.due, now, tz)
          : null;
        if (!deadlineInRecapWindow(dueIso, rangeStart, rangeEnd, Boolean(dueIso))) continue;
        const when = dueIso ? formatDeadlineDay(dueIso, tz) : "open";
        deadlineLines.push(`• ${when} — ${task.title}`);
      }

      const sections: string[] = [];
      const pushDeadlines = () => {
        sections.push("Deadlines");
        if (deadlineLines.length === 0) {
          sections.push(
            de
              ? "Keine offenen Fristen von gestern."
              : rangeStart === yesterdayIso && rangeEnd === yesterdayIso
                ? "No open deadlines from yesterday."
                : "No open deadlines in that range.",
          );
        } else {
          sections.push(...deadlineLines);
        }
      };

      if (focusDeadlines) pushDeadlines();

      if (meetings.length) {
        sections.push("Meetings");
        for (const e of meetings.slice(0, 8)) {
          const time = e.isAllDay ? "all-day" : formatTimeInTz(e.start, tz);
          sections.push(`• ${time} ${e.title}`);
        }
      }
      if (needingReply.length) {
        sections.push("Emails needing a reply");
        for (const i of needingReply.slice(0, 6)) {
          sections.push(`• ${i.from.split("@")[0]} — ${i.subject}`);
          sources.push(i.messageId);
        }
      }
      if (
        openItems.length &&
        openItems.some((o) => !needingReply.some((n) => n.messageId === o.messageId))
      ) {
        sections.push("Open items");
        for (const i of openItems.slice(0, 5)) {
          if (needingReply.some((n) => n.messageId === i.messageId)) continue;
          sections.push(`• ${i.summary || i.subject}`);
          sources.push(i.messageId);
        }
      }
      if (reminderish.length) {
        sections.push("Reminders that were due");
        for (const m of reminderish.slice(0, 4)) {
          sections.push(`• ${m.subject}`);
          sources.push(m.sourceMessageId);
        }
      }
      if (missedOrDeclined.length) {
        sections.push("Missed or declined");
        for (const e of missedOrDeclined.slice(0, 5)) {
          sections.push(`• ${e.title}`);
        }
      }
      if (!focusDeadlines && deadlineLines.length > 0) {
        pushDeadlines();
      }

      const singleDay = rangeStart === rangeEnd;
      const assumedYesterday =
        (!a.from || a.from === "yesterday" || a.from === "gestern") &&
        singleDay &&
        rangeStart === yesterdayIso;
      const assumePrefix =
        (ctx.focus?.clarifyCount ?? 0) >= 1
          ? de
            ? "Ich bin davon ausgegangen, dass du gestern meinst:\n\n"
            : "I assumed you meant yesterday — here's what I found:\n\n"
          : "";
      const heading = singleDay
        ? assumedYesterday
          ? `Here's yesterday, ${dayLabel(rangeStart)}:`
          : `Here's ${dayLabel(rangeStart)}:`
        : `Here's ${dayLabel(rangeStart)} → ${dayLabel(rangeEnd)}:`;

      const body =
        sections.length === 0
          ? "Nothing important – you're all caught up."
          : sections.join("\n");

      return {
        message: {
          role: "assistant",
          text: `${assumePrefix}${heading}\n\n${body}`,
          sources: [...new Set(sources)],
          contextRef: ctx.contextRef,
        },
        actionCards: [],
        toolUsed: "recap",
        briefingDate: rangeEnd,
      };
    }
    case "track_reply": {
      const a = args as TrackReplyArgsT;
      const fromContext = a.messageId
        ? ctx.messages.find((m) => m.sourceMessageId === a.messageId)
        : ctx.contextRef
          ? ctx.messages.find((m) => m.sourceMessageId === ctx.contextRef)
          : undefined;
      const byThread = a.threadId
        ? ctx.messages.find((m) => m.threadId === a.threadId)
        : undefined;
      const byQuery = a.query ? searchEmails(ctx, a.query, 1)[0] : undefined;
      const message =
        fromContext ??
        byThread ??
        (byQuery ? ctx.messages.find((m) => m.sourceMessageId === byQuery.messageId) : undefined);
      if (!message) {
        return {
          message: {
            role: "assistant",
            text: "Which thread should I watch? Open an email and tap Ask, or name the sender.",
            sources,
            contextRef: ctx.contextRef,
          },
          actionCards: [],
        };
      }
      sources.push(message.sourceMessageId);
      actionCards.push({
        type: "track_reply",
        title: "Track reply",
        summary: `Watch “${message.subject}” for an answer`,
        payload: { threadId: message.threadId, messageId: message.sourceMessageId },
        status: "proposed",
        sources: [message.sourceMessageId],
      });
      return {
        message: {
          role: "assistant",
          text: "I can watch that thread and nudge you if it goes quiet. Approve to start tracking.",
          sources,
          actionCards,
          contextRef: ctx.contextRef,
        },
        actionCards,
      };
    }
    case "list_conflicts": {
      const a = args as ListConflictsArgsT;
      return {
        message: {
          role: "assistant",
          text: formatConflicts(ctx, a.range),
          sources: [],
          contextRef: ctx.contextRef,
        },
        actionCards: [],
        toolUsed: "list_conflicts",
      };
    }
    case "general_chat": {
      const a = args as GeneralChatArgsT;
      if (
        /\b(conflict|conflicts|overlap|overlaps|double[- ]?book)\b/i.test(userText) ||
        a.replyHint === "conflicts"
      ) {
        return {
          message: {
            role: "assistant",
            text: formatConflicts(ctx, "all"),
            sources: [],
            contextRef: ctx.contextRef,
          },
          actionCards: [],
          toolUsed: "list_conflicts",
        };
      }
      if (
        a.replyHint === "thanks" ||
        /^(thanks|thank you|thx|cool|nice|ok|okay|great|perfect|danke|dankeschön|super)[!?.]*$/i.test(
          userText.trim(),
        )
      ) {
        const de = /\b(danke|dankeschön|super)\b/i.test(userText);
        return {
          message: {
            role: "assistant",
            text: de ? "Gern — melde dich einfach." : "Anytime — just say the word.",
            sources: [],
            contextRef: ctx.contextRef,
          },
          actionCards: [],
        };
      }
      if (
        a.replyHint === "greeting" ||
        /\b(hi|hello|hey|hallo|moin)\b|\bwho are you\b/i.test(userText)
      ) {
        return {
          message: {
            role: "assistant",
            text: `I'm ${assistantName} — your chief of staff. I triage mail, brief meetings, and draft actions; you approve anything outbound.`,
            sources: [],
            contextRef: ctx.contextRef,
          },
          actionCards: [],
        };
      }
      if (
        /\b(plan|agenda|what's on|whats on|what do i have|schedule for|briefing|terminplan|was steht)\b/i.test(
          userText,
        )
      ) {
        return runToolHandler(
          "daily_briefing",
          {
            date:
              /\btomorrow\b|\bmorgen\b/i.test(userText) ? "tomorrow" : "today",
          },
          ctx,
          userText,
        );
      }
      if (
        a.replyHint === "meeting_prep" ||
        a.eventName ||
        /meeting brief|prep(?: me)? for|who is|brief me for/i.test(userText)
      ) {
        const named = userText.match(
          /\b(?:prep(?: me)? for|brief(?:ing)?(?: me)? for|meeting brief(?: for)?)\s+(?:the\s+)?(.+?)(?:\s+interview)?\s*$/i,
        );
        const needle = (a.eventName ?? named?.[1] ?? "").trim().toLowerCase();
        const active = ctx.events.filter((e) => e.status !== "cancelled");
        const event =
          (needle
            ? active.find((e) => e.title.toLowerCase().includes(needle))
            : undefined) ??
          (needle ? undefined : active[0]) ??
          (needle ? undefined : ctx.events[0]);
        if (event) {
          const brief: MeetingBriefDoc = buildMeetingBrief({
            event,
            messages: ctx.messages.map((message) => ({
              message,
              body: ctx.bodies?.[message.sourceMessageId],
              summary: message.snippet,
            })),
            profile,
            now,
          });
          sources.push(...brief.pastEmailIds);
          return {
            message: {
              role: "assistant",
              text: [
                `Brief for “${event.title}”`,
                `Who: ${brief.who.join(", ") || "unknown"}`,
                `Open: ${brief.openPoints.join("; ")}`,
                `Goal: ${brief.goal}`,
              ].join("\n"),
              sources,
              contextRef: ctx.contextRef,
            },
            actionCards,
          };
        }
      }
      // Explicit help only — never dump the menu for unsure intents.
      if (
        a.replyHint === "help" ||
        /\b(what can you do|was kannst du|help|capabilities|was kannst du alles)\b/i.test(userText)
      ) {
        return {
          message: {
            role: "assistant",
            text: formatHelpMenu(assistantName),
            sources: [],
            contextRef: ctx.contextRef,
          },
          actionCards,
        };
      }
      // Past / catch-up / deadlines — never land on a bare “what would you like…”
      const RECAP_CUES =
        /\b(miss|missed|catch me up|recap|what happened|anything important|open (deadlines?|tasks?|items?)|deadlines?|due|overdue|verpasst|zusammenfassung|fristen?|fällig(e|en)?|offen(e|en)? (fristen|aufgaben)|was war)\b/i;
      if (RECAP_CUES.test(userText)) {
        return runToolHandler(
          "recap",
          {
            from: "yesterday",
            focus: /\bdeadline|frist|fällig|due\b/i.test(userText) ? "deadlines" : undefined,
          },
          ctx,
          userText,
        );
      }
      // Already asked once for this request → act on best guess (never loop).
      if ((ctx.focus?.clarifyCount ?? 0) >= 1) {
        return runToolHandler("recap", { from: "yesterday" }, ctx, userText);
      }
      const built = makeAskClarification({
        question: /^(hmm|hm+|äh+|eh+)\s*$/i.test(userText.trim())
          ? "What would you like to do?"
          : /\b(de|der|die|und|was|wie)\b/i.test(userText)
            ? "Was möchtest du tun?"
            : "What would you like to do?",
        slot: "intent",
        ctx,
        forTool: "general_chat",
        utterance: userText,
      });
      // Never return a bare question without options — fall back to recap if options empty.
      if (built.options.length < 2) {
        return runToolHandler("recap", { from: "yesterday" }, ctx, userText);
      }
      return {
        message: {
          role: "assistant",
          text: built.question,
          sources: [],
          contextRef: ctx.contextRef,
          clarifyOptions: built.options,
        },
        actionCards: [],
        toolUsed: "ask_clarification",
        routeSource: "clarify",
        pendingClarification: {
          ...built.pending,
          bestGuess: built.best_guess ?? built.options[0]?.value,
        },
      };
    }
    default: {
      const _exhaustive: never = tool;
      void _exhaustive;
      return runToolHandler("general_chat", {}, ctx, userText);
    }
  }
}

/** One short clarifying question when required tool args are missing. */
export function clarifyingQuestion(tool: ToolName, missing: string[]): string {
  const field = missing[0] ?? "details";
  switch (tool) {
    case "find_free_slots":
      return "Which day should I look for free times?";
    case "list_conflicts":
      return "Should I list conflicts for today, this week, or everything upcoming?";
    case "create_meeting":
      if (field.includes("title")) return "What should we call the meeting?";
      if (field.includes("start")) return "When should it start?";
      if (field.includes("duration")) return "How long should it be?";
      return "What is missing for the meeting — title, start, or duration?";
    case "set_reminder":
      return field.includes("when") ? "When should I remind you?" : "What should I remind you about?";
    case "search_email":
      return "What should I search for in your mail?";
    case "draft_reply":
      return "Yes — I can draft that. Who is the email from, and what’s the topic?";
    case "read_email":
      return "Which email should I open — paste the subject or say who it’s from?";
    case "track_reply":
      return "Which thread should I watch?";
    case "find_contact":
      return "Who should I look up — a name or organisation?";
    default:
      return "Can you say that another way?";
  }
}
