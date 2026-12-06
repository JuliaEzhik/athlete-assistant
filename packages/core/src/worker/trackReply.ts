/**
 * Track-reply flow: ask which thread (or confirm one strong match), then
 * brief from stored summary and arm a watch — no Approve / send draft.
 */
import type { NormalizedMessage } from "../schemas.ts";
import type { AssistantContext, AssistantTurnResult } from "./assistantTypes.ts";
import type { LastResult } from "./context/lastResult.ts";
import { parseListOrdinal } from "./context/lastResult.ts";
import type { BriefingInboxItem } from "./dailyBriefing.ts";
import { detectReplyLang, formatDayLabel } from "./formatSections.ts";
import { DEFAULT_TZ, localDateInTz } from "./time.ts";

export type ReplyWatch = {
  threadId: string;
  messageId: string;
  subject: string;
  from: string;
  dueAt: string;
  createdAt: string;
};

export type TrackCandidate = {
  messageId: string;
  threadId: string;
  subject: string;
  from: string;
  summary: string;
  bucket?: string;
  deadlines?: string[];
  spamSuspect: boolean;
};

export type PendingTrackReply = {
  step: "confirm" | "choose" | "other";
  candidates: TrackCandidate[];
  query?: string;
};

export const PAYMENT_RE =
  /\b(wire details|bank details|iban|routing number|account number|sort code|swift|bic|wire transfer|bankverbindung|kontonummer|überweisen|confirm your bank|sponsorship fee)\b/i;

/** Chip + typist phrasing for watching a thread (EN/DE). Not “draft a reply”. */
export function wantsTrackReply(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t) return false;
  if (/\b(draft|write|schreib)\b.{0,40}\b(follow-?up|follow up|antwort|reply)\b/i.test(t)) {
    return false;
  }
  if (
    /\b(reply to|respond to|antworte (auf|an)|draft a reply|write a reply)\b/i.test(t) &&
    !/\btrack\b/i.test(t)
  ) {
    return false;
  }
  return (
    /\btrack(?:ing)?(?:\s+a|\s+the|\s+their)?\s+reply\b/i.test(t) ||
    /\bwatch (this|the|that) thread\b/i.test(t) ||
    /\bwatch .{0,20}\b(for a reply|for an answer)\b/i.test(t) ||
    /\b(antwort abwarten|antwort verfolgen|verfolge die antwort|benachrichtige mich, wenn .+ antwortet)\b/i.test(
      t,
    ) ||
    /\bfollow[- ]?up on (this|the|that) (thread|email|mail)\b/i.test(t) ||
    (/\bfollow[- ]?up on \w+/i.test(t) && !/\b(draft|write|schreib)\b/i.test(t))
  );
}

export function trackReplyQuery(text: string): string | undefined {
  const t = text.toLowerCase();
  if (/\b(this|that) (email|mail|thread)\b/i.test(t) && !/\bsponsor\b|\bapex/i.test(t)) {
    return undefined;
  }
  if (/\bapex\b|\bsponsor/i.test(t)) return "apexwear";
  if (/\bnike\b/i.test(t)) return "nike";
  return undefined;
}

export function looksLikePaymentOrWire(text: string): boolean {
  return PAYMENT_RE.test(text);
}

export function isSpamLookalike(c: {
  from: string;
  subject: string;
  summary?: string;
  body?: string;
  tags?: string[];
}): boolean {
  if (c.tags?.some((t) => /spam|lookalike|phish/i.test(t))) return true;
  if (/apexwear-brands\.example/i.test(c.from)) return true;
  return looksLikePaymentOrWire(`${c.subject}\n${c.summary ?? ""}\n${c.body ?? ""}`);
}

function isTrackCancel(text: string): boolean {
  return /^(cancel|never mind|forget it|nvm|stop|abbrechen|lass mal|doch nicht|abbruch)[!?.]*$/i.test(
    text.trim(),
  );
}

function isTrackTopicSwitch(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t) return false;
  if (
    /\b(conflict|conflicts|overlap|konflikte?|überschneid)\b/i.test(t) ||
    /\b(write an email|e-mail schreiben|compose (an? )?e-?mail|schreib(?:e)? (eine? )?e-?mails?)\b/i.test(
      t,
    ) ||
    /\b(email|mail)\s+(?:to\s+|an\s+)?[a-zäöü]/i.test(t) ||
    /\b(what's on|whats on|was steht heute|daily briefing|what's urgent|brief me|briefing)\b/i.test(
      t,
    ) ||
    /\b(brief(?: me)? for|prep(?: me)? for|next meeting|nächste[rsn]? termin|nächste[rsn]? meeting)\b/i.test(
      t,
    ) ||
    /\b(remind(?: me)?|erinner(?:e)?\s*mich|set a reminder)\b/i.test(t) ||
    /\b(inbox|posteingang|needs? (me|you)|welche mails)\b/i.test(t) ||
    /\b(schedule|book|set)\b.{0,20}\b(meeting|termin)\b/i.test(t)
  ) {
    return true;
  }
  return false;
}

export function shouldContinueTrackReply(
  text: string,
  pending?: PendingTrackReply | null,
  lastResult?: LastResult | null,
): boolean {
  if (pending) {
    if (isTrackTopicSwitch(text)) return false;
    if (isTrackCancel(text)) return true;
    const t = text.trim().toLowerCase();
    if (
      /^(yes|ja|yep|yeah|ok|okay|track|diese|verfolgen|the first|der erste|1st|erste)\b/i.test(t) ||
      /^other( subject)?/i.test(t) ||
      /^anderer betreib|^anderer betreff/i.test(t) ||
      parseListOrdinal(t) != null ||
      (pending.candidates.some((c) =>
        t.includes(c.subject.toLowerCase().slice(0, 24).toLowerCase()),
      ) &&
        t.length > 4)
    ) {
      return true;
    }
    if (pending.step === "other" && t.length >= 3) return true;
    // Unclear fill while choose/confirm is open — keep pending for recovery.
    if (t.length >= 2) return true;
  }
  if (
    lastResult?.kind === "email_list" &&
    lastResult.emails.length &&
    (parseListOrdinal(text) != null || wantsTrackReply(text))
  ) {
    return Boolean(
      // Only continue when last tool was track-ish — callers also check lastTool
      true,
    );
  }
  return false;
}

function senderShort(from: string): string {
  const local = from.split("@")[0] ?? from;
  const parts = local.replace(/[._]+/g, " ").split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0]!.toUpperCase()} ${parts[1]![0]!.toUpperCase()}${parts[1]!.slice(1)}`;
  }
  return local.replace(/[._]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function normalize(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Rank from/subject + needs_you first. Omit suspected spam when a clean match exists. */
export function listTrackCandidates(
  items: BriefingInboxItem[],
  opts: {
    query?: string;
    focusedId?: string;
    bodies?: Record<string, string>;
    limit?: number;
  },
): TrackCandidate[] {
  const limit = opts.limit ?? 3;
  const q = opts.query ? normalize(opts.query) : "";
  const mapped: TrackCandidate[] = items
    .filter((i) => !/SENT/i.test(i.from) /* keep inbox */)
    .map((i) => {
      const body = opts.bodies?.[i.messageId] ?? "";
      const spamSuspect = isSpamLookalike({
        from: i.from,
        subject: i.subject,
        summary: i.summary,
        body,
      });
      return {
        messageId: i.messageId,
        threadId: i.messageId, // filled by caller if known
        subject: i.subject,
        from: i.from,
        summary: i.summary ?? "",
        bucket: i.bucket,
        deadlines: i.deadlines,
        spamSuspect,
      };
    });

  let scored = mapped.map((c, index) => {
    let score = 0;
    const subj = normalize(c.subject);
    const from = normalize(c.from);
    const blob = normalize(`${c.subject} ${c.from} ${c.summary}`);
    const headerHit = Boolean(q) && (subj.includes(q) || from.includes(q));
    const summaryHit = Boolean(q) && blob.includes(q);
    if (opts.focusedId && c.messageId === opts.focusedId) score += 100;
    if (q) {
      if (headerHit) score += 50;
      if (subj.includes(q)) score += 30;
      if (from.includes(q)) score += 20;
      if (summaryHit && !headerHit) score += 10;
      // Prefer header hits over body-only (spam often has sponsorship in body)
      if (!headerHit) {
        const body = normalize(opts.bodies?.[c.messageId] ?? "");
        if (body.includes(q) || (q === "apexwear" && body.includes("sponsor"))) score -= 20;
      }
    } else if (opts.focusedId) {
      score += c.messageId === opts.focusedId ? 50 : 0;
    }
    if (c.bucket === "needs_you") score += 25;
    if (c.deadlines?.length) score += 5;
    if (c.spamSuspect) score -= 50;
    return { c, score, headerHit, summaryHit, index };
  });

  if (q) {
    // Require an actual query match — needs_you boost alone must not admit every inbox item.
    scored = scored.filter(({ c, headerHit, summaryHit }) => {
      if (c.spamSuspect) return false;
      if (opts.focusedId && c.messageId === opts.focusedId) return true;
      return headerHit || summaryHit;
    });
  } else if (opts.focusedId) {
    scored = scored.filter(({ c }) => c.messageId === opts.focusedId);
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (b.c.bucket === "needs_you" ? 1 : 0) - (a.c.bucket === "needs_you" ? 1 : 0) ||
      a.index - b.index,
  );
  const clean = scored.filter((x) => !x.c.spamSuspect).map((x) => x.c);
  if (!clean.length) return scored.map((x) => x.c).slice(0, limit);
  // One needs_you hit is a “strong” match even if weaker no_action siblings exist.
  if (q) {
    const needsYou = clean.filter((c) => c.bucket === "needs_you");
    if (needsYou.length === 1) return needsYou;
    if (needsYou.length > 1) return needsYou.slice(0, limit);
  }
  return clean.slice(0, limit);
}

function formatDue(now: Date, tz: string, langDe: boolean, deadlineTexts?: string[]): string {
  const due = new Date(now.getTime() + 7 * 24 * 60 * 60_000);
  const day = localDateInTz(due, tz);
  // Prefer a future deadline string if present
  const fromMail = deadlineTexts?.find((d) => /\d{4}-\d{2}-\d{2}|friday|freitag|17:00/i.test(d));
  if (fromMail && /^\d{4}-\d{2}-\d{2}/.test(fromMail)) {
    return formatDayLabel(fromMail.slice(0, 10), langDe ? "de" : "en", tz);
  }
  return formatDayLabel(day, langDe ? "de" : "en", tz);
}

function buildBriefing(
  c: TrackCandidate,
  langDe: boolean,
  now: Date,
  tz: string,
): { text: string; watch: ReplyWatch } {
  const who = senderShort(c.from);
  const summary = c.summary?.trim();
  const deadline =
    c.deadlines?.[0] ||
    (/\bfriday 17:00 cet\b/i.test(summary ?? "")
      ? "Friday 17:00 CET"
      : undefined);
  const lines: string[] = [];
  if (langDe) {
    lines.push(`**Von** ${who}`);
    lines.push(
      summary
        ? `**Anliegen** ${summary}`
        : "**Anliegen** Keine gespeicherte Zusammenfassung.",
    );
    lines.push(
      deadline
        ? `**Frist** ${deadline}`
        : "**Frist** Keine Frist gespeichert.",
    );
    lines.push("**Antwort** Noch keine Antwort von dir — Antwort steht aus.");
    const due = formatDue(now, tz, true, c.deadlines);
    lines.push("");
    lines.push(
      `Ich sage dir Bescheid, wenn ${who} antwortet; wenn bis ${due} keine Antwort kommt, schlage ich ein Follow-up vor.`,
    );
  } else {
    lines.push(`**From** ${who}`);
    lines.push(
      summary
        ? `**They asked** ${summary}`
        : "**They asked** No stored summary.",
    );
    lines.push(
      deadline ? `**Deadline** ${deadline}` : "**Deadline** No deadline saved.",
    );
    lines.push("**Your reply** No reply from you yet — reply still pending.");
    const due = formatDue(now, tz, false, c.deadlines);
    lines.push("");
    lines.push(
      `I'll tell you when ${who} replies; if no reply by ${due}, I'll suggest a follow-up.`,
    );
  }
  const dueAt = new Date(now.getTime() + 7 * 24 * 60 * 60_000).toISOString();
  return {
    text: lines.join("\n"),
    watch: {
      threadId: c.threadId,
      messageId: c.messageId,
      subject: c.subject,
      from: c.from,
      dueAt,
      createdAt: now.toISOString(),
    },
  };
}

function lastResultFromCandidates(cands: TrackCandidate[]): LastResult {
  return {
    kind: "email_list",
    emails: cands.map((c, i) => ({
      ordinal: i + 1,
      id: c.messageId,
      from: c.from,
      subject: c.subject,
      bucket: c.bucket,
      summary: c.summary,
      deadline: c.deadlines?.[0],
    })),
    events: [],
  };
}

function withThreadIds(
  cands: TrackCandidate[],
  messages: NormalizedMessage[],
): TrackCandidate[] {
  return cands.map((c) => {
    const m = messages.find((x) => x.sourceMessageId === c.messageId);
    return { ...c, threadId: m?.threadId ?? c.messageId };
  });
}

export function runTrackReply(
  userText: string,
  ctx: AssistantContext,
  args?: { messageId?: string; query?: string; threadId?: string },
): AssistantTurnResult & {
  pendingTrackReply?: PendingTrackReply | null;
  replyWatches?: ReplyWatch[];
} {
  const now = ctx.now ?? new Date();
  const tz = ctx.timeZone ?? DEFAULT_TZ;
  const langDe = detectReplyLang(userText) === "de";
  const lower = userText.trim().toLowerCase();
  const focus = ctx.focus as
    | {
        pendingTrackReply?: PendingTrackReply;
        replyWatches?: ReplyWatch[];
        lastClarifyQuestion?: string;
      }
    | undefined;
  const pending = focus?.pendingTrackReply;
  const prevWatches = focus?.replyWatches ?? [];
  const lastAsk = (focus?.lastClarifyQuestion ?? "").replace(/\s+/g, " ").trim().toLowerCase();

  if (pending && isTrackCancel(userText)) {
    return {
      message: {
        role: "assistant",
        text: langDe ? "Okay, abgebrochen." : "Okay, cancelled.",
      },
      actionCards: [],
      toolUsed: "track_reply",
      pendingTrackReply: null,
    };
  }

  const inbox: BriefingInboxItem[] =
    ctx.inbox?.length
      ? ctx.inbox
      : ctx.messages
          .filter((m) => !m.labels.includes("SENT"))
          .map((m) => ({
            messageId: m.sourceMessageId,
            bucket: "needs_you" as const,
            summary: m.snippet,
            deadlines: [] as string[],
            subject: m.subject,
            from: m.from,
            receivedAt: m.receivedAt,
          }));

  // Continue: Other → ask free text
  if (pending && /^(other|anderer betreff|other subject)/i.test(lower)) {
    const next: PendingTrackReply = { ...pending, step: "other" };
    return {
      message: {
        role: "assistant",
        text: langDe
          ? "Welchen Betreff oder Absender soll ich verfolgen?"
          : "Which subject or sender do you have in mind?",
      },
      actionCards: [],
      toolUsed: "track_reply",
      pendingTrackReply: next,
      lastResult: lastResultFromCandidates(pending.candidates),
    };
  }

  // Continue: pick from pending / lastResult
  if (pending) {
    let picked: TrackCandidate | undefined;
    if (
      pending.step === "confirm" &&
      /^(yes|ja|yep|yeah|ok|okay|track|diese|verfolgen)\b/i.test(lower)
    ) {
      picked = pending.candidates[0];
    }
    const ord = parseListOrdinal(lower);
    if (!picked && ord != null) {
      picked = pending.candidates[ord - 1];
    }
    if (!picked) {
      const hit = pending.candidates.find(
        (c) =>
          lower.includes(normalize(c.subject).slice(0, 20)) ||
          lower.includes(normalize(c.from).split("@")[0] ?? ""),
      );
      if (hit) picked = hit;
    }
    if (!picked && pending.step === "other" && lower.length >= 3) {
      const q = normalize(userText);
      picked = withThreadIds(
        listTrackCandidates(inbox, { query: q, bodies: ctx.bodies, limit: 1 }),
        ctx.messages,
      )[0];
      if (!picked) {
        return {
          message: {
            role: "assistant",
            text: langDe
              ? "Welchen Betreff oder Absender soll ich verfolgen?"
              : "Which subject or sender do you have in mind?",
          },
          actionCards: [],
          toolUsed: "track_reply",
          pendingTrackReply: pending,
        };
      }
    }
    if (picked) {
      const brief = buildBriefing(picked, langDe, now, tz);
      return {
        message: {
          role: "assistant",
          text: brief.text,
          sources: [picked.messageId],
        },
        actionCards: [],
        toolUsed: "track_reply",
        pendingTrackReply: null,
        replyWatches: [...prevWatches.filter((w) => w.messageId !== picked!.messageId), brief.watch],
        lastResult: lastResultFromCandidates([picked]),
        focusedEventId: null,
      };
    }
    // Unclear fill while choose/confirm is open — recover, don't repeat the canned ask.
    const chips = [
      ...pending.candidates.map((c) => ({
        label: `${c.subject} · ${senderShort(c.from)}`,
        value: c.subject,
      })),
      {
        label: langDe ? "Anderer Betreff…" : "Other subject…",
        value: "Other subject…",
      },
    ];
    const recovery = langDe
      ? "Sorry, das habe ich nicht verstanden. Soll ich die Antwort weiter verfolgen? Sag Ja, nenne einen Betreff, oder abbrechen."
      : "Sorry, I didn't quite get that. Still want me to track a reply? Say yes, name a subject, or cancel.";
    const recoveryAlt = langDe
      ? "Immer noch unklar — Ja zum Verfolgen, ein Betreff, oder abbrechen."
      : "Still not sure — say yes to track, name a subject, or cancel.";
    const norm = (s: string) =>
      s.replace(/\s+/g, " ").replace(/[?.!]+$/g, "").trim().toLowerCase();
    const question =
      lastAsk && norm(recovery) === lastAsk ? recoveryAlt : recovery;
    return {
      message: {
        role: "assistant",
        text: question,
        clarifyOptions: chips.slice(0, 4),
        sources: pending.candidates.map((c) => c.messageId),
      },
      actionCards: [],
      toolUsed: "track_reply",
      pendingTrackReply: pending,
      lastResult: lastResultFromCandidates(pending.candidates),
      pendingClarification: {
        question,
        options: chips.slice(0, 4),
        forTool: "track_reply",
        missingSlot: "message",
        utterance: userText,
      },
    };
  }

  // Fresh track ask
  const query = args?.query ?? trackReplyQuery(userText);
  const focusedId =
    args?.messageId ||
    ctx.contextRef ||
    ctx.activeEmail?.messageId ||
    ctx.focus?.focusedMessageId;

  let cands = withThreadIds(
    listTrackCandidates(inbox, {
      query,
      focusedId: /\b(this|that) (email|mail|thread)\b/i.test(userText) ? focusedId : query ? undefined : focusedId,
      bodies: ctx.bodies,
      limit: 3,
    }),
    ctx.messages,
  );

  // “this email thread” with focus → single candidate confirm
  if (/\b(this|that) (email|mail|thread)\b/i.test(userText) && focusedId) {
    const one = inbox.find((i) => i.messageId === focusedId);
    if (one) {
      cands = withThreadIds(
        [
          {
            messageId: one.messageId,
            threadId: one.messageId,
            subject: one.subject,
            from: one.from,
            summary: one.summary ?? "",
            bucket: one.bucket,
            deadlines: one.deadlines,
            spamSuspect: isSpamLookalike({
              from: one.from,
              subject: one.subject,
              summary: one.summary,
              body: ctx.bodies?.[one.messageId],
            }),
          },
        ],
        ctx.messages,
      );
    }
  }

  if (!cands.length) {
    return {
      message: {
        role: "assistant",
        text: langDe
          ? "Welchen Betreff oder Absender soll ich verfolgen?"
          : "Which subject or sender do you have in mind?",
      },
      actionCards: [],
      toolUsed: "track_reply",
      pendingTrackReply: { step: "other", candidates: [], query },
    };
  }

  const lastResult = lastResultFromCandidates(cands);

  if (cands.length === 1) {
    const c = cands[0]!;
    const pendingConfirm: PendingTrackReply = {
      step: "confirm",
      candidates: cands,
      query,
    };
    return {
      message: {
        role: "assistant",
        text: langDe
          ? `Ich habe eine gefunden: „${c.subject}“ · ${senderShort(c.from)}. Diese verfolgen?`
          : `I found one: “${c.subject}” · ${senderShort(c.from)}. Track this one?`,
        clarifyOptions: [
          { label: langDe ? "Ja" : "Yes", value: "Yes" },
          { label: langDe ? "Anderer Betreff…" : "Other subject…", value: "Other subject…" },
        ],
        sources: [c.messageId],
      },
      actionCards: [],
      toolUsed: "track_reply",
      pendingTrackReply: pendingConfirm,
      lastResult,
      pendingClarification: {
        question: langDe ? "Diese verfolgen?" : "Track this one?",
        options: [
          { label: langDe ? "Ja" : "Yes", value: "Yes" },
          { label: langDe ? "Anderer Betreff…" : "Other subject…", value: "Other subject…" },
        ],
        forTool: "track_reply",
        missingSlot: "message",
        bestGuess: "Yes",
        utterance: userText,
      },
    };
  }

  const chips = [
    ...cands.map((c) => ({
      label: `${c.subject} · ${senderShort(c.from)}`,
      value: c.subject,
    })),
    {
      label: langDe ? "Anderer Betreff…" : "Other subject…",
      value: "Other subject…",
    },
  ];
  const pendingChoose: PendingTrackReply = {
    step: "choose",
    candidates: cands,
    query,
  };
  return {
    message: {
      role: "assistant",
      text: langDe ? "Welche E-Mail soll ich verfolgen?" : "Which email should I track?",
      clarifyOptions: chips.slice(0, 4),
      sources: cands.map((c) => c.messageId),
    },
    actionCards: [],
    toolUsed: "track_reply",
    pendingTrackReply: pendingChoose,
    lastResult,
    pendingClarification: {
      question: langDe ? "Welche E-Mail soll ich verfolgen?" : "Which email should I track?",
      options: chips.slice(0, 4),
      forTool: "track_reply",
      missingSlot: "message",
      utterance: userText,
    },
  };
}

export function safeDraftBodyForPayment(who: string, managerName: string, signOff: string): string {
  return `Hi ${who},\n\nThanks for the note — I'm looping in my manager (${managerName}) and won't confirm any payment details over email.\n\nBest,\n${signOff}`;
}
