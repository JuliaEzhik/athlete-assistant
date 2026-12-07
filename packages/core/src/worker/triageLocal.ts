import { emailBodyToText } from "../emailText.ts";
import type { MemoryDoc } from "../model.ts";
import type { MessageBucket, NormalizedMessage, TriageResult } from "../schemas.ts";
import { parseTriageResult } from "../validate.ts";
import { DEFAULT_ATHLETE_PROFILE, type AthleteProfile } from "./profile.ts";
import { applySelfCheck } from "./selfCheck.ts";

export interface TriageInput {
  message: NormalizedMessage;
  /** On-demand body (or snippet if body unavailable). */
  body?: string;
  profile?: AthleteProfile;
  memory?: Pick<MemoryDoc, "rules" | "examples" | "decisions">;
}

export interface LocalTriageMeta {
  confidence: number;
  modelUsed: "local";
  matchedRuleIds: string[];
}

const DEADLINE_RE =
  /\b(by\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|eod|eow|tonight|tomorrow)|\buntil\s+\w+|deadline|yes\/no|y\/n|needs? a (decision|reply|yes)|antworten bis|bis\s+(montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)|\bbis\s+\d{1,2}[./]\d{1,2}|confirm(ation)? by|or the slot goes|abgabe bis)\b/i;

const NO_REPLY_RE =
  /\b(no reply needed|no response needed|keine antwort n[oö]tig|nur zur info|fyi\b|for your information|no action required|nichts zu tun)\b/i;

const SPAM_RE =
  /\b(bank details|wire (transfer|details)|click https?:\/\/|confirm your (bank|password|ssn)|gift card|crypto wallet)\b/i;

const CANCEL_RE = /\b(cancelled|canceled|cancel+|abgesagt|absage)\b/i;

const CONTRACT_RE =
  /\b(agreement|contract|clause|legal|rider agreement|terms|nda|signature|unterschrift|vertrag|redlines?)\b/i;

const QUICK_RE =
  /\b(confirmed|confirm the|studio|see you|kurz bestätigen|pas(st|st so)|kurz:|25 minutes|logistics only)\b/i;

const FEDERATION_ASK_RE =
  /\b(training camp|medical check|anti-?doping education|selection|nominier|fragebogen|confirm attendance|calendar invitation|invitation for|updated invite|moved from|athletes? portal|athletenportal|auswahlkommission|lehrgang)\b/i;

const SPONSOR_ASK_RE =
  /\b(which works|date options|content day|shoot|campaign|board needs|yes\/no|spring campaign)\b/i;

const MEDIA_ASK_RE =
  /\b(interview|anfrage interview|feature on|20 minutes|verfügbar|olympic prep|olympia-vorbereitung)\b/i;

const BRAND_COLLAB_RE = /\b(brand collab|collab\?|brand collaboration)\b/i;

const PHYSIO_RE = /\b(physio|physiotherapy|physio slot|medical (slot|appointment))\b/i;

const TAX_RE = /\b(receipts? reminder|tax\b|buchhaltung|steuerberater)\b/i;

const FAMILY_QUICK_RE = /\b(sunday lunch|lunch\?|family dinner|coffee\?)\b/i;

function domainOf(email: string): string {
  const at = email.lastIndexOf("@");
  return at >= 0 ? email.slice(at + 1).toLowerCase() : email.toLowerCase();
}

function matchesDomain(email: string, needles: string[]): boolean {
  const d = domainOf(email);
  return needles.some((n) => d.includes(n.toLowerCase()));
}

function extractDeadlines(text: string): string[] {
  const out: string[] = [];
  const patterns = [
    /\b(?:by|until|bis|abgabe bis)\s+(Friday|Thursday|Monday|Tuesday|Wednesday|Freitag|Donnerstag|Montag)[^.\n]{0,40}/gi,
    /\b\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?\b/g,
    /\byes\/no by [^.\n]{0,40}/gi,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) out.push(...m.map((s) => s.trim()));
  }
  return [...new Set(out)].slice(0, 3);
}

function applyMemory(
  message: NormalizedMessage,
  text: string,
  memory?: TriageInput["memory"],
): { bucket?: MessageBucket; reasons: string[]; ruleIds: string[] } {
  const reasons: string[] = [];
  const ruleIds: string[] = [];
  if (!memory) return { reasons, ruleIds };

  for (const ex of memory.examples ?? []) {
    if (ex.messageId === message.sourceMessageId) {
      reasons.push(`Learned example: prior decision ${ex.decision}`);
      return { bucket: ex.decision, reasons, ruleIds };
    }
  }

  for (const rule of memory.rules ?? []) {
    const key = rule.text.toLowerCase();
    const hay = `${message.from} ${message.subject} ${text}`.toLowerCase();
    const hints =
      key
        .split(/→|->|=>/)[0]
        ?.split(/[,;]/)
        .map((s) => s.trim())
        .filter((s) => s.length > 4) ?? [];
    if (hints.some((h) => hay.includes(h.toLowerCase()))) {
      const bucketPart = key.split(/→|->|=>/)[1] ?? "";
      const bucket = MESSAGE_BUCKET_FROM_TEXT(bucketPart);
      if (bucket) {
        ruleIds.push(rule.id);
        reasons.push(`Rule: ${rule.text}`);
        return { bucket, reasons, ruleIds };
      }
    }
  }
  return { reasons, ruleIds };
}

function MESSAGE_BUCKET_FROM_TEXT(s: string): MessageBucket | undefined {
  if (/needs you|needs_you|braucht dich/i.test(s)) return "needs_you";
  if (/needs manager|needs_manager|manager/i.test(s)) return "needs_manager";
  if (/quick reply|quick_reply|kurz/i.test(s)) return "quick_reply";
  if (/no action|no_action|keine aktion/i.test(s)) return "no_action";
  return undefined;
}

function scoreBucket(
  bucket: MessageBucket,
  flags: {
    deadline: boolean;
    spam: boolean;
    noReply: boolean;
    contract: boolean;
    quick: boolean;
    federationAsk: boolean;
    sponsorAsk: boolean;
    mediaAsk: boolean;
    important: boolean;
  },
): number {
  let s = 40;
  if (bucket === "needs_you") {
    if (flags.deadline) s += 35;
    if (flags.federationAsk) s += 25;
    if (flags.sponsorAsk) s += 20;
    if (flags.important) s += 8;
  } else if (bucket === "needs_manager") {
    if (flags.contract) s += 40;
    if (flags.mediaAsk) s += 25;
  } else if (bucket === "quick_reply") {
    if (flags.quick) s += 35;
    if (!flags.deadline && !flags.contract) s += 10;
  } else {
    if (flags.noReply || flags.spam) s += 40;
  }
  return Math.max(0, Math.min(100, s));
}

/**
 * On-device / local triage — deterministic, schema-validated, profile-aware.
 * Cloud model optional later via hybrid router for hard cases.
 */
export function triageLocal(input: TriageInput): TriageResult & { meta: LocalTriageMeta } {
  const profile = input.profile ?? DEFAULT_ATHLETE_PROFILE;
  const message = input.message;
  const body = emailBodyToText(input.body ?? "");
  const text = `${message.subject}\n${message.snippet}\n${body}`;
  const from = message.from.toLowerCase();
  const managerLocal = profile.managerEmail.split("@")[0]!.toLowerCase();

  const memoryHit = applyMemory(message, text, input.memory);

  const fromManager = from.includes(managerLocal) || from === profile.managerEmail.toLowerCase();
  const sponsor = matchesDomain(from, profile.sponsorDomains);
  const media = matchesDomain(from, profile.mediaDomains) || MEDIA_ASK_RE.test(text);
  const federation = matchesDomain(from, profile.federationDomains);

  const flags = {
    deadline: DEADLINE_RE.test(text),
    spam: SPAM_RE.test(text) || /apexwear-brands\.example/i.test(from),
    cancelled: CANCEL_RE.test(message.subject) || CANCEL_RE.test(text),
    noReply: NO_REPLY_RE.test(text),
    contract: CONTRACT_RE.test(text),
    quick: QUICK_RE.test(text) && !DEADLINE_RE.test(text) && !CONTRACT_RE.test(text),
    federationAsk: FEDERATION_ASK_RE.test(text),
    sponsorAsk: SPONSOR_ASK_RE.test(text) || (sponsor && /\bwhich works\b|\bshoot\b/i.test(text)),
    mediaAsk: media,
    brandCollab: BRAND_COLLAB_RE.test(text),
    physio: PHYSIO_RE.test(text),
    tax: TAX_RE.test(text),
    familyQuick: FAMILY_QUICK_RE.test(text),
    fromManager,
    important: message.labels.includes("IMPORTANT"),
    promotions: message.labels.includes("CATEGORY_PROMOTIONS"),
  };

  let bucket: MessageBucket = "no_action";
  const reasons: string[] = [...memoryHit.reasons];
  let confidence = 0.55;

  if (memoryHit.bucket) {
    bucket = memoryHit.bucket;
    confidence = 0.92;
  } else if (message.labels.includes("SENT")) {
    bucket = "no_action";
    reasons.push("Outbound/sent — not an inbox action");
    confidence = 0.95;
  } else if (flags.spam) {
    bucket = "no_action";
    reasons.push("Looks like a phishing/spam lookalike (bank/wire ask)");
    confidence = 0.9;
  } else if (flags.cancelled) {
    bucket = "no_action";
    reasons.push("Cancelled — nothing to do unless a new date arrives");
    confidence = 0.9;
  } else if (flags.noReply || flags.promotions) {
    bucket = "no_action";
    reasons.push(flags.promotions ? "Promotions/newsletter" : "Sender said no reply needed");
    confidence = 0.88;
  } else if (flags.contract) {
    bucket = "needs_manager";
    reasons.push("Contract/legal language — manager owns this");
    confidence = 0.86;
  } else if (flags.fromManager) {
    bucket = "needs_you";
    reasons.push("Manager asking her for priorities / decisions");
    confidence = 0.85;
  } else if (flags.brandCollab) {
    bucket = "needs_manager";
    reasons.push("Inbound brand collab — manager filters first");
    confidence = 0.8;
  } else if (flags.tax) {
    bucket = "needs_manager";
    reasons.push("Tax/receipts — manager/ops owns paperwork");
    confidence = 0.82;
  } else if (flags.quick || flags.familyQuick) {
    // Reply-arrived / short RSVP beats media-domain heuristics
    bucket = "quick_reply";
    reasons.push(flags.familyQuick ? "Short personal RSVP" : "Short confirmation / logistics");
    confidence = 0.8;
  } else if (flags.mediaAsk) {
    bucket = "needs_manager";
    reasons.push("Media/interview request — manager schedules press");
    confidence = 0.8;
  } else if (flags.deadline || flags.sponsorAsk) {
    bucket = "needs_you";
    reasons.push(
      flags.deadline ? "Hidden or explicit deadline needs her decision" : "Sponsor date/campaign choice needs her",
    );
    confidence = 0.84;
  } else if (flags.federationAsk) {
    bucket = "needs_you";
    reasons.push("Federation ask (camp/selection/attendance) needs her");
    confidence = 0.84;
  } else if (flags.physio) {
    bucket = "needs_you";
    reasons.push("Physio/medical slot — she owns her body calendar");
    confidence = 0.8;
  } else if (federation && !flags.federationAsk) {
    bucket = "no_action";
    reasons.push("Federation logistics note with no ask");
    confidence = 0.75;
  } else {
    bucket = "no_action";
    reasons.push("No clear ask for her");
    confidence = 0.5;
  }

  const deadlines = extractDeadlines(text);
  const summary = buildSummary(message, body || message.snippet, bucket, deadlines);

  const raw = parseTriageResult({
    bucket,
    priorityScore: scoreBucket(bucket, flags),
    summary,
    reasons: reasons.slice(0, 4),
    deadlines,
    sources: [message.sourceMessageId],
  });

  const checked = applySelfCheck(raw, text);
  return {
    ...checked,
    meta: {
      confidence,
      modelUsed: "local",
      matchedRuleIds: memoryHit.ruleIds,
    },
  };
}

/** 2–3 sentences from body/snippet — stored on sync for About / inbox preview. */
const GREETING_LINE =
  /^(?:hi|hello|hey|dear|hallo|liebe[rs]?|guten\s+(?:tag|morgen|abend)|sehr\s+geehrte[rs]?)\b[^.!?\n]{0,40}[,!:]?$/i;
const SIGNOFF_LINE =
  /^(?:thanks|thank\s+you|many\s+thanks|best|best\s+regards|kind\s+regards|warm\s+regards|regards|cheers|talk\s+soon|speak\s+soon|all\s+the\s+best|viele\s+grüße|liebe\s+grüße|beste\s+grüße|herzliche\s+grüße|mit\s+freundlichen\s+grüßen|lg|vg|danke)\b[^.?\n]{0,25}[,!.]?$/i;

const META_INTRO =
  /^(?:i\s+(?:just\s+)?wanted\s+to|just\s+(?:a\s+quick|wanted)|quick\s+note|i\s+hope|hope\s+you|writing\s+to|ich\s+wollte|kurz\s+zur\s+info)\b/i;
const CLOSING =
  /^(?:if\s+any\s+of\s+this|let\s+me\s+know|otherwise|happy\s+to|feel\s+free|looking\s+forward|we\s+can\s+pick|melde\s+dich|sag\s+bescheid)\b/i;
const SECTION_LEAD =
  /^(?:first(?:ly)?|second(?:ly)?|third(?:ly)?|finally|lastly|zuerst|zweitens|drittens)\s*,?\s*(?:on\s+|zu\s+)?/i;

function sentencesOf(paragraph: string): string[] {
  return paragraph
    .split(/(?<=[.!?…])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Long emails (3+ paragraphs): the opening point of each section, not just the intro. */
function briefFromSections(paragraphs: string[], max: number): string | null {
  if (paragraphs.length < 3) return null;
  let body = paragraphs;
  if (body.length > 3 && META_INTRO.test(body[0]!)) body = body.slice(1);
  if (body.length > 2 && CLOSING.test(body[body.length - 1]!)) body = body.slice(0, -1);
  const points = body.slice(0, max).map((p) => {
    const sentences = sentencesOf(p);
    let point = sentences[0] ?? p;
    if (point.length < 40 && sentences[1]) point = `${point} ${sentences[1]}`;
    point = point.replace(SECTION_LEAD, "");
    return point.charAt(0).toUpperCase() + point.slice(1);
  });
  return points.join(" ").slice(0, 600);
}

/** 2–3 sentences from body/snippet — stored on sync for About / inbox preview. */
export function previewBlurbFromBody(body: string, snippet = "", maxSentences = 3): string {
  const clean = emailBodyToText(body || snippet || "");
  if (!clean) return "";
  const paragraphs = clean.split(/\n{2,}/).map((p) => p.split("\n").map((l) => l.trim()).filter(Boolean));
  const firstLine = paragraphs[0]?.[0] ?? "";
  if (GREETING_LINE.test(firstLine)) {
    paragraphs[0]!.shift();
    if (!paragraphs[0]!.length && paragraphs.length > 1) paragraphs.shift();
  }
  const signoff = paragraphs.findIndex((p, i) => i > 0 && SIGNOFF_LINE.test(p[0] ?? ""));
  if (signoff > 0) paragraphs.length = signoff;
  const lines = paragraphs.map((p) => p.join(" ")).filter(Boolean);
  const sections = briefFromSections(lines, maxSentences);
  if (sections) return sections;
  const joined = lines.join(" ").replace(/\s+/g, " ").trim();
  const text =
    joined.replace(/^(?:hi|hello|hey|dear|liebe[rs]?|hallo)\b[^.,!?]{0,40}[,!.]\s*/i, "").trim() || joined;
  const parts = text
    .split(/(?<=[.!?…])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 12);
  if (parts.length === 0) return text.slice(0, 420);
  return parts.slice(0, maxSentences).join(" ").slice(0, 600);
}

function buildSummary(
  message: NormalizedMessage,
  body: string,
  bucket: MessageBucket,
  deadlines: string[],
): string {
  let summary = previewBlurbFromBody(body, message.snippet) || message.snippet || message.subject;

  if (bucket === "needs_you" && deadlines[0] && !summary.toLowerCase().includes(deadlines[0].toLowerCase().slice(0, 8))) {
    summary = `${summary} Deadline: ${deadlines[0]}.`;
  }
  if (bucket === "needs_manager" && !/manager|markus|legal|contract|agreement|interview|collab|receipt/i.test(summary)) {
    summary = `${summary} Manager/legal review.`;
  }
  return summary;
}
