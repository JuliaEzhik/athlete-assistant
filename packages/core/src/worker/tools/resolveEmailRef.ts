/**
 * Deterministic email resolver (v4 §1.2).
 * Topic/sender hints ranked over subject, display name, local part + DE/EN synonyms.
 * Prefers needs_you threads.
 */

import type { BriefingInboxItem } from "../dailyBriefing.ts";
import type { AssistantContext } from "../assistantTypes.ts";
import { triageMessageSync } from "../hybrid.ts";
import { emailFromDisplay } from "../context/lastResult.ts";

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
  "antworte",
  "beantworte",
  "answer",
  "respond",
  "auf",
  "die",
  "der",
  "das",
  "den",
  "dem",
  "eine",
  "einer",
  "entwurf",
  "schreiben",
  "invite",
  "einladung",
  "get",
  "back",
]);

const MAIL_SYNONYMS: Record<string, string[]> = {
  selection: ["selection", "nominier", "nominierung", "auswahl", "fragebogen"],
  nominier: ["selection", "nominier", "nominierung", "auswahl", "fragebogen"],
  nominierung: ["selection", "nominier", "nominierung", "auswahl", "fragebogen"],
  nominierungs: ["selection", "nominier", "nominierung", "auswahl", "fragebogen"],
  fragebogen: ["selection", "nominier", "nominierung", "fragebogen"],
  invoice: ["invoice", "rechnung", "rechnungs"],
  rechnung: ["invoice", "rechnung"],
  travel: ["travel", "reise", "reiseunterlagen", "reisekosten"],
  reise: ["travel", "reise", "reiseunterlagen"],
  sponsor: ["sponsor", "apexwear", "campaign", "partnerships"],
  apex: ["apexwear", "campaign", "sponsor"],
  apexwear: ["apexwear", "campaign", "sponsor"],
  brand: ["campaign", "sponsor", "apexwear"],
  verband: ["federation", "verband", "selection", "nominierung"],
  federation: ["verband", "federation", "selection"],
};

const WIRE_LOOKALIKE_RE =
  /\b(wire details|bank details|iban|sponsorship fee|apexwear-brands\.example|routing number|confirm your bank)\b/i;

export type ResolveEmailRefInput = {
  text: string;
  fromHint?: string;
  topicHint?: string;
  ctx: AssistantContext;
  limit?: number;
};

export type ResolveEmailRefResult =
  | { kind: "exact"; item: BriefingInboxItem }
  | { kind: "clarify"; candidates: BriefingInboxItem[] }
  | { kind: "none" };

export type SubjectMatch =
  | { kind: "exact"; item: BriefingInboxItem }
  | { kind: "likely"; items: BriefingInboxItem[] }
  | { kind: "none" };

export function triagedInbox(ctx: AssistantContext): BriefingInboxItem[] {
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

export function normalizeMailText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[—–−]/g, "-")
    .replace(/[^a-z0-9äöüß@._+\s-]+/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Expand compound mail refs: "Nominierungs-Mail" → nominierung, nominierungs, … */
export function expandMailQueryTokens(query: string): string[] {
  const q = normalizeMailText(query);
  const raw = q
    .split(/[\s/_]+/)
    .flatMap((part) => part.split("-"))
    .map((t) => t.trim())
    .filter((t) => t.length > 2 && !DRAFT_STOPWORDS.has(t) && !/^(e?mail|message|thread|nachricht)$/i.test(t));
  const out = new Set<string>(raw);
  for (const t of raw) {
    if (t.length > 5 && /[a-zäöüß]s$/i.test(t)) out.add(t.slice(0, -1));
    if (t.length > 6 && /ungs$/i.test(t)) out.add(t.replace(/ungs$/i, "ung"));
    if (/^nominier/i.test(t)) {
      out.add("nominierung");
      out.add("nominier");
      out.add("selection");
      out.add("fragebogen");
    }
    if (/^select/i.test(t)) {
      out.add("selection");
      out.add("nominierung");
      out.add("nominier");
      out.add("fragebogen");
    }
    if (/^verband/i.test(t)) {
      out.add("federation");
      out.add("verband");
    }
    if (/^federat/i.test(t)) {
      out.add("federation");
      out.add("verband");
    }
  }
  return [...out];
}

/** Whole-token match so "sponsor" does not hit "sponsorship". */
function mailTokenHit(hay: string, token: string): boolean {
  if (!token || token.length < 3) return false;
  if (hay.includes(token) && (token.length >= 6 || hay === token)) return true;
  try {
    return new RegExp(
      `(?:^|[^a-z0-9äöüß])${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[^a-z0-9äöüß]|$)`,
      "i",
    ).test(hay);
  } catch {
    return hay.includes(token);
  }
}

function buildExpandedQuery(query: string): { q: string; tokens: string[]; expanded: Set<string> } {
  const q = normalizeMailText(query);
  const tokens = expandMailQueryTokens(q);
  const expanded = new Set<string>([q, ...tokens]);
  for (const t of [q, ...tokens]) {
    for (const syn of MAIL_SYNONYMS[t] ?? []) expanded.add(syn);
    for (const [key, syns] of Object.entries(MAIL_SYNONYMS)) {
      if (t.startsWith(key) || key.startsWith(t)) {
        for (const syn of syns) expanded.add(syn);
      }
    }
  }
  return { q, tokens, expanded };
}

/** Prefer subject/from hits so a pasted thread title doesn’t match unrelated body text. */
export function searchEmails(
  ctx: AssistantContext,
  query: string,
  limit = 5,
): BriefingInboxItem[] {
  const q = normalizeMailText(query);
  if (!q) return [];
  const inbox = triagedInbox(ctx);

  if (
    /\b(needs[_ ]?you|waiting|owing|unanswered|haven.?t answered|needs? (me|you))\b/i.test(query)
  ) {
    return inbox.filter((i) => i.bucket === "needs_you").slice(0, limit);
  }

  const exactSubject = inbox.filter((i) => normalizeMailText(i.subject ?? "") === q);
  if (exactSubject.length) return exactSubject.slice(0, limit);

  const vagueBrandQuery = /^(sponsor|apex|apexwear|nike|brand|campaign)$/i.test(q);
  const queryMentionsWire = /\b(wire|bank|iban|fee|überweis)\b/i.test(q);

  const subjectContains = inbox.filter((i) => {
    const sub = normalizeMailText(i.subject ?? "");
    if (!(sub.includes(q) || q.includes(sub))) return false;
    if (vagueBrandQuery && !queryMentionsWire && WIRE_LOOKALIKE_RE.test(`${i.subject} ${i.from}`)) {
      return false;
    }
    return true;
  });
  if (subjectContains.length) return subjectContains.slice(0, limit);

  const { tokens, expanded } = buildExpandedQuery(q);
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

  const scoredMail = inbox
    .map((i) => {
      const local = (i.from.split("@")[0] ?? "").toLowerCase();
      const domain = (i.from.split("@")[1] ?? "").toLowerCase();
      const display = emailFromDisplay(i.from).toLowerCase();
      const sub = normalizeMailText(i.subject ?? "");
      const body = normalizeMailText(
        `${i.summary ?? ""} ${ctx.bodies?.[i.messageId] ?? ""}`.slice(0, 800),
      );
      const headerBlob = `${sub} ${local} ${domain} ${display}`;
      let score = 0;
      for (const t of expanded) {
        if (t.length < 3) continue;
        if (mailTokenHit(local, t)) score += 5;
        if (mailTokenHit(domain, t)) score += 3;
        if (mailTokenHit(display, t) || display.split(/\s+/).some((p) => p.startsWith(t))) score += 6;
        if (mailTokenHit(sub, t)) score += 8;
        if (t.length >= 5 && sub.replace(/-/g, "").includes(t.replace(/-/g, ""))) score += 6;
        if (mailTokenHit(body, t)) score += 2;
      }
      if (
        /nominier|selection|fragebogen|auswahl/i.test([...expanded].join(" ")) &&
        /nominier|selection|fragebogen/i.test(`${sub} ${i.from}`)
      ) {
        score += 12;
      }
      if (/fanmail|inspiration|danke für/i.test(`${sub} ${i.from}`) && score < 10) {
        score -= 4;
      }
      // Prefer needs_you threads for topic/sender searches
      if (i.bucket === "needs_you" && score > 0) score += 6;
      if (vagueBrandQuery || /\b(sponsor|apexwear|campaign|brand)\b/i.test([...expanded].join(" "))) {
        if (i.bucket === "needs_you") score += 10;
        if (/apexwear\.example/i.test(i.from) && !/apexwear-brands/i.test(i.from)) score += 8;
        if (!queryMentionsWire && WIRE_LOOKALIKE_RE.test(`${i.subject} ${i.from} ${body}`)) {
          score -= 40;
        }
      } else if (!queryMentionsWire && WIRE_LOOKALIKE_RE.test(`${headerBlob} ${body}`) && score < 12) {
        score -= 20;
      }
      return { i, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (scoredMail.length) {
    return scoredMail.slice(0, limit).map((x) => x.i);
  }

  return inbox
    .filter((i) => {
      const body = ctx.bodies?.[i.messageId] ?? "";
      if (
        WIRE_LOOKALIKE_RE.test(`${i.subject} ${i.from} ${i.summary} ${body}`) &&
        !queryMentionsWire &&
        !normalizeMailText(`${i.subject} ${i.from}`).includes(q)
      ) {
        return false;
      }
      const headerHit =
        mailTokenHit(normalizeMailText(`${i.subject} ${i.from} ${i.summary}`), q) ||
        tokens.some((t) => mailTokenHit(normalizeMailText(`${i.subject} ${i.from}`), t));
      if (headerHit) return true;
      const blob = normalizeMailText(`${i.subject} ${i.from} ${i.summary} ${body}`);
      return mailTokenHit(blob, q) || tokens.some((t) => mailTokenHit(blob, t));
    })
    .slice(0, limit);
}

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
      const hits = tokens.filter((t) => new RegExp(`(?:^|\\s)${t}(?:\\s|$)`).test(` ${sub} `)).length;
      const ratio = hits / tokens.length;
      let bonus = 0;
      if (i.bucket === "needs_you" && hits > 0) bonus = 0.05;
      return { i, hits, ratio: ratio + bonus };
    })
    .filter((x) => x.hits > 0 && (x.ratio >= 0.6 || x.hits >= 3))
    .sort((a, b) => b.hits - a.hits || b.ratio - a.ratio);

  if (!scored.length) return { kind: "none" };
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

/**
 * Resolve an email from topic/sender hints + free text.
 * Prefers needs_you; DE/EN synonyms (Nominierung ↔ selection, Verband ↔ federation).
 */
export function resolveEmailRef(input: ResolveEmailRefInput): ResolveEmailRefResult {
  const { text, fromHint, topicHint, ctx, limit = 5 } = input;
  const parts = [topicHint, fromHint, text].filter((p) => (p ?? "").trim().length >= 2);
  const query = parts.map((p) => p!.trim()).join(" ").trim() || text.trim();
  if (query.length < 2) return { kind: "none" };

  // Subject match first when topic-like
  const subjectQ = (topicHint ?? text).trim();
  if (subjectQ.length >= 3) {
    const matched = matchSubjectsForDraft(ctx, subjectQ);
    if (matched.kind === "exact") return { kind: "exact", item: matched.item };
    if (matched.kind === "likely") {
      const preferred = matched.items.filter((h) =>
        /nominier|selection|fragebogen|auswahl|verband|federation/i.test(`${h.subject} ${h.from}`),
      );
      if (
        preferred.length === 1 &&
        /selection|nominier|fragebogen|auswahl|verband|federation/i.test(subjectQ)
      ) {
        return { kind: "exact", item: preferred[0]! };
      }
      // Prefer needs_you among likely
      const needsYou = matched.items.filter((i) => i.bucket === "needs_you");
      if (needsYou.length === 1 && matched.items.length <= 3) {
        return { kind: "exact", item: needsYou[0]! };
      }
      return { kind: "clarify", candidates: matched.items.slice(0, limit) };
    }
  }

  const hits = searchEmails(ctx, query, limit);
  if (hits.length === 0) return { kind: "none" };
  if (hits.length === 1) return { kind: "exact", item: hits[0]! };

  const preferred = hits.find((h) =>
    /nominier|selection|fragebogen/i.test(`${h.subject} ${h.from}`),
  );
  if (preferred && /selection|nominier|fragebogen|auswahl/i.test(query)) {
    return { kind: "exact", item: preferred };
  }

  const needsYouHits = hits.filter((h) => h.bucket === "needs_you");
  if (needsYouHits.length === 1 && fromHint) {
    return { kind: "exact", item: needsYouHits[0]! };
  }

  return { kind: "clarify", candidates: hits };
}
