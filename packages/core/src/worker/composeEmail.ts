/**
 * Compose a *new* outgoing email (not a reply to a thread).
 * Approval-gated via the same send_email card as draft_reply.
 */
import type { ActionCard } from "../schemas.ts";
import type { PersonDoc } from "../model.ts";
import type { AssistantContext, AssistantTurnResult } from "./assistantTypes.ts";
import { DEMO_PEOPLE, findPeople } from "./demoPeople.ts";
import { detectReplyLang } from "./formatSections.ts";
import {
  DEFAULT_ATHLETE_PROFILE,
  type AthleteProfile,
} from "./profile.ts";
import { detectDraftTone, isDraftRefineRequest } from "./draftReply.ts";
import {
  rewriteComposeEmail,
  type ComposeRewriteInput,
} from "./composeRewrite.ts";
import {
  resolvePerson,
  resolvePersonBest,
  type ResolvedPerson,
} from "./tools/resolvePerson.ts";

export type ComposeDraft = {
  to?: string;
  toName?: string;
  subject?: string;
  body?: string;
  intent?: string;
  recipientHint?: string;
};

/** Last approved outgoing compose — only read via explicit reuse. */
export type LastSentEmail = {
  to: string;
  toName?: string;
  subject: string;
  body: string;
};

/** Chip / typist: new compose, not a reply to a thread. */
export function wantsComposeEmail(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t) return false;
  // Calendar cancel “sag … ab” / absagen is never compose
  if (/\bsag\b[\s\S]{0,80}\bab\b/i.test(t) || /\b(absagen|streich(?:e|en)?)\b/i.test(t)) {
    return false;
  }
  // Multi-intent calendar move + tell/email stays with detectMultiDelegate (not compose alone)
  if (
    /\b(move|verschieb|reschedule|push|shift)\b.{0,80}\b(training|workout|session|meeting|termin|physio|squad)\b/i.test(
      t,
    ) &&
    /\b(and|und)\b.{0,40}\b(tell|email|message|schreib|sag|mail)\b/i.test(t)
  ) {
    return false;
  }
  // Bare calendar verbs / pronoun edits are never compose
  if (
    /\b(move|push|shift|reschedule|verschieb(?:en|e)?|schieb(?:e)?)\b/i.test(t) &&
    /\b(it|that|this|ihn|ihm|es|das|den|die|sie|training|meeting|termin)\b/i.test(t) &&
    !/\b(tell|email|message|schreib|mail)\b/i.test(t)
  ) {
    return false;
  }
  // Explicit thread reply / draft-reply / read-about stays draft_reply / read_email.
  // Do NOT treat content like "tell Tom I'll reply by Friday" as a thread reply.
  const threadReply =
    /\b(reply to|respond to|antwort(?:e)? auf|antworte)\b/i.test(t) ||
    /\b(draft|write).{0,40}\b(reply|antwort)\b/i.test(t) ||
    /\b(to this email|to that email|auf diese mail|auf diese e-?mail|this thread|that thread)\b/i.test(
      t,
    );
  const readAbout =
    /\b(original|that|this|which|what('?s| is)?)\b.{0,40}\b(e-?mail|mail|message)\b/i.test(t) ||
    /\b(e-?mail|mail|message)\s+(is|about|was|from|most|say|says)\b/i.test(t) ||
    /\b(check|open|read|show)\b.{0,20}\b(e-?mail|mail|inbox|message)\b/i.test(t) ||
    /\bwhat does (the |this |that )?(e-?mail|mail|message)\b/i.test(t);
  if (
    threadReply ||
    readAbout ||
    /\b(draft of|write draft|a draft)\b/i.test(t) ||
    (/\bdraft\b.{0,40}\b(e-?mail|mail)\b/i.test(t) && !/\b(note|message)\s+to\b/i.test(t))
  ) {
    return false;
  }
  if (
    /^(write an email|e-?mail schreiben|schreib(?:e)? (eine? )?e-?mails?|compose (an? )?e-?mails?|send (an? )?e-?mails?)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  // “send email to …”, “schreib eine E-Mail an …”
  if (
    /\b(send|schreib(?:e)?|compose)\b.{0,40}\b(an? )?(e-?mail|mail)\b/i.test(t) &&
    !/\breply\b/i.test(t)
  ) {
    return true;
  }
  // “write an email to …” (not “write draft of email”)
  if (/\bwrite (an? )?(e-?mail|mail)\b/i.test(t) && !/\bdraft\b/i.test(t)) {
    return true;
  }
  // “write to my manager …”, “draft a note to Markus saying …”, “email my manager …”
  if (/\bwrite to\s+(?:my\s+|mein(?:en|e|em)?\s+)?[a-zäöü]/i.test(t)) {
    return true;
  }
  if (
    /\b(draft|write|send)\s+(a\s+)?(short\s+)?(note|message|mail|e-?mail)\s+to\s+/i.test(t) ||
    /\b(draft|write)\s+(a\s+)?(short\s+)?note\s+to\s+[a-zäöü]/i.test(t)
  ) {
    return true;
  }
  if (
    /\b(email|e-?mail|mail|message|ping)\s+(?:to\s+|an\s+)?(?:my\s+|mein(?:en|e|em)?\s+)?(manager|chef|markus)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  // “mail Markus: …” / “email Anna about …” / “email Markus about the HydroFuel…”
  if (
    /\b(email|e-?mail|mail|message|ping)\s+[a-zäöü][\wäöüß.\-]{1,30}\s*[:]/i.test(t) ||
    (/\b(email|e-?mail|mail)\s+(?:to\s+|an\s+)?[a-zäöü]/i.test(t) &&
      /\b(ask|asking|frag|about|wegen|zu|ob|nach|that|dass)\b/i.test(t)) ||
    /\b(email|e-?mail|mail|schreib)\s+(?:to\s+|an\s+)?(?:my\s+|mein(?:en|e|em)?\s+)?[a-zäöü][\wäöüß.\-]{1,30}\s+(about|wegen|zu)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  // DE: “schreib an meinen Manager …”, “Schreib Markus, dass …”, “mail an Markus …”, “schick … E-Mail an …”
  if (
    /\b(schreib(?:e)?\s+an|mail an)\b.{0,40}\b(manager|chef|markus|[a-zäöü][\wäöüß.\-]{2,})\b/i.test(
      t,
    ) ||
    /\bschreib(?:e)?\s+(?:mein(?:en|e|em)?\s+)?[a-zäöü][\wäöüß.\-]{2,}(?:\s*[,:]\s*|\s+)(?:dass|that|und|and|ob)\b/i.test(
      t,
    ) ||
    // “Schreib Markus: ich habe …” — colon content without dass/ob
    /\bschreib(?:e)?\s+(?:mein(?:en|e|em)?\s+)?[a-zäöü][\wäöüß.\-]{2,}\s*:\s*\S+/i.test(t) ||
    /\bschick(?:e)?.{0,40}\b(e-?mail|mail)\s+an\b/i.test(t)
  ) {
    return true;
  }
  // “tell X …”, “let X know …”, “sag X …”, “gib X Bescheid …”, “teil X mit …”
  // Not “tell me / sag mir / sag das …” (assistant asks or calendar cancel).
  if (
    /\b(tell|inform)\s+(?!me\b|us\b|mir\b|uns\b)[a-zäöü.]/i.test(t) ||
    /\bmessage\s+(?!me\b|us\b)[a-zäöü.]/i.test(t) ||
    /\blet\s+(?!me\b|us\b)[a-zäöü.][\wäöüß.\-]{1,40}\s+know\b/i.test(t) ||
    /\b(sag|informier(?:e)?|teil(?:e)?)\s+(?!mir\b|uns\b|mal\b|das\b|den\b|die\b|es\b|ihn\b)[a-zäöü.][\wäöüß.\-]{1,40}\b/i.test(
      t,
    ) ||
    /\bgib\s+[a-zäöü.][\wäöüß.\-]{1,40}\s+bescheid\b/i.test(t)
  ) {
    return true;
  }
  // “shoot X an email …”, “drop X a line …”, “send X a thank-you …”
  if (
    /\b(shoot|drop)\s+[a-zäöü.][\wäöüß.\-]{1,40}\s+(an?\s+)?(e-?mail|mail|line|note|message)\b/i.test(
      t,
    ) ||
    /\bsend\s+[a-zäöü.][\wäöüß.\-]{1,40}\s+a\s+(quick\s+)?(thank[- ]?you|note|message|e-?mail|mail)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  return false;
}

/** Explicit request to reuse the last approved outgoing email. */
export function wantsReuseLastEmail(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t) return false;
  if (
    /\b(reuse|use|send|copy)\b.{0,24}\b(my\s+)?(last|previous)\b.{0,24}\b(e-?mail|mail)\b/i.test(t)
  ) {
    return true;
  }
  if (
    /\b(the\s+)?same\s+(e-?mail|mail)\s+again\b/i.test(t) ||
    /\bsend\s+(it|that|this)\s+again\b/i.test(t) ||
    /\bsend\s+the\s+(same|previous|last)\s+(e-?mail|mail)\b/i.test(t)
  ) {
    return true;
  }
  if (
    /\b(letzte|vorherige)\s+e-?mails?\b.{0,24}\b(nochmal|wieder)\b/i.test(t) ||
    /\b(nochmal|wieder).{0,24}\b(letzte|vorherige)\s+e-?mails?\b/i.test(t) ||
    /\bdieselbe\s+(mail|e-?mail)\s+nochmal\b/i.test(t) ||
    /\bwie\s+letztes?\s+mal\b/i.test(t) ||
    /\bnochmal\s+die\s+gleiche\s+(e-?mail|mail)\b/i.test(t)
  ) {
    return true;
  }
  return false;
}

/** Chip / typist with no recipient and no content — always a fresh ask. */
export function isBareComposePrompt(text: string, ctx?: AssistantContext): boolean {
  if (!wantsComposeEmail(text)) return false;
  const slots = parseComposeSlots(text, ctx);
  return !slots.recipientHint && !slots.intent;
}

export function isComposeCancel(text: string): boolean {
  return /^(cancel|never mind|forget it|nvm|stop|abbrechen|lass mal|doch nicht|abbruch)[!?.]*$/i.test(
    text.trim(),
  );
}

/** Recipient known, content not yet given — the next message is the email content. */
export function isAwaitingComposeContent(draft?: ComposeDraft | null): boolean {
  return Boolean(draft && (draft.to || draft.recipientHint) && !draft.intent && !draft.body);
}

/** Compose still asking who and/or what (no body yet) — the next reply fills it. */
export function isOpenComposeAsk(draft?: ComposeDraft | null): boolean {
  return Boolean(draft && !draft.body);
}

/**
 * Clear, non-compose intents — do not steal into pending compose.
 * `awaitingContent`: we just asked "what should it say?", so a plain question
 * is the email content, not a new request.
 */
export function isOtherDomainIntent(
  text: string,
  opts?: { awaitingContent?: boolean },
): boolean {
  const t = text.trim().toLowerCase();
  if (!t) return false;
  if (
    /\b(conflict|conflicts|overlap|overlaps|konflikte?|überschneid|doppelt gebucht|kollidiert)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /\b(track(?:ing)?(?:\s+a|\s+the)?\s+reply|antwort verfolgen|watch (this|the|that) thread)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /\b(schedule|book|set)\b.{0,20}\b(meeting|termin)\b|\b(termin anlegen|meeting planen)\b/i.test(t)
  ) {
    return true;
  }
  if (
    /\b(move|push|shift|reschedule|verschieb(?:en|e)?|schieb(?:e)?|rename|umbenennen)\b/i.test(t)
  ) {
    return true;
  }
  // Named calendar cancel — not bare “cancel” (compose draft cancel)
  if (
    (/\b(cancel|absagen|streich(?:e|en)?)\b/i.test(t) || /\bsag\b[\s\S]{0,80}\bab\b/i.test(t)) &&
    /\b(meeting|call|termin|event|physio|squad|training|medical|it|that|this|ihn|das|den)\b/i.test(t)
  ) {
    return true;
  }
  if (
    /\b(brief(?: me)? for|prep(?: me)? for|what should i know about next|was steht als nächstes|nächster termin)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /\b(what's urgent|whats urgent|what's on|whats on|was steht heute|daily briefing)\b/i.test(t)
  ) {
    return true;
  }
  // Next meeting / free-time / availability / reminders / any clear question
  if (
    /\b(next meeting|nächste[rsn]?\s+(meeting|termin)|wann ist mein|when('?s| is) my next)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /\b(free|frei|availability|zeit|slot|open)\b/i.test(t) &&
    /\b(am|on|at|um|morgen|heute|tomorrow|today|mittwoch|donnerstag|freitag|thursday|wednesday|friday)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /\b(remind(?:er| me)?|ping me|nudge me|don'?t let me forget|erinnere?\s*mich|denk dran)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  if (!opts?.awaitingContent && /\?/.test(t) && t.split(/\s+/).length >= 3) return true;
  if (/\b(write a draft reply|reply to this|antworte auf diese)\b/i.test(t)) return true;
  return false;
}

export function shouldContinueCompose(
  text: string,
  draft?: ComposeDraft | null,
): boolean {
  if (!draft) return false;
  // Bare “Write an email” never continues a finished/open draft — start fresh.
  if (isBareComposePrompt(text)) return false;
  if (wantsReuseLastEmail(text)) return false;
  if (isOtherDomainIntent(text, { awaitingContent: isOpenComposeAsk(draft) })) {
    return false;
  }
  if (isComposeCancel(text)) return true;
  // New compose phrasing always starts a new draft (never edit a stale/sent body).
  if (wantsComposeEmail(text)) return false;
  // Open unsent card only — refine the SAME proposed draft.
  if (draft.body && isComposeRefineRequest(text)) return true;
  // Finished/stale draft with a body is not a slot-fill target.
  if (draft.body) return false;
  // Filling missing slots
  if (!draft.to || !draft.intent) return text.trim().length >= 2;
  return false;
}

function normalizeAsk(text: string): string {
  return text.replace(/\s+/g, " ").replace(/[?.!]+$/g, "").trim().toLowerCase();
}

const WHO_WHAT_EN = "Who should it go to, and what should it say?";
const WHO_WHAT_DE = "An wen soll die Mail, und was soll drinstehen?";
const RECOVERY_EN =
  'Sorry, I didn\'t quite get that. Do you want to write an email? Tell me who it\'s for and what it\'s about, e.g. “email my manager asking if he booked the sponsor slot.” Or say cancel.';
const RECOVERY_DE =
  "Sorry, das habe ich nicht verstanden. Möchtest du eine E-Mail schreiben? Sag mir an wen und worum es gehen soll, z. B. „Schreib eine E-Mail an meinen Manager und frag, ob er den Sponsor-Termin schon gebucht hat.“ Oder sag abbrechen.";
const RECOVERY_EN_ALT =
  'Still not sure what you meant. Who should get the email, and what should it say? Example: “email my manager asking if he booked the sponsor slot.” Or say cancel.';
const RECOVERY_DE_ALT =
  "Immer noch unklar. An wen soll die Mail, und was soll drinstehen? Beispiel: „Schreib eine E-Mail an meinen Manager und frag, ob er den Sponsor-Termin schon gebucht hat.“ Oder sag abbrechen.";
const ASK_CONTENT_EN = (name?: string) =>
  name?.trim()
    ? `What should the email to ${name.trim()} say?`
    : "What should the email say?";
const ASK_CONTENT_DE = (name?: string) =>
  name?.trim()
    ? `Was soll in der Mail an ${name.trim()} stehen?`
    : "Was soll in der Mail stehen?";
const ASK_WHO_EN = "Who should it go to?";
const ASK_WHO_DE = "An wen soll die Mail gehen?";
const ASK_EMAIL_EN = (name: string) =>
  `I don't have an address for ${name} — what's their email?`;
const ASK_EMAIL_DE = (name: string) =>
  `Ich habe keine Adresse für ${name} — wie lautet die E-Mail?`;

/** Words that must never become a recipient name. */
const NON_RECIPIENT_NAME =
  /^(e-?mails?|mails?|send|schicken|schick|ask|frag(?:e|en)?|asking|message|ping|schreib(?:e)?|geschrieben|compose|write|the|a|an|eine?|einer?|der|die|das|den|dem|my|mein(?:en|e|em)?|to|für|und|and|about|wegen|zu|ob|nach|that|dass|saying|nachricht|note|short|bitte|please|kannst|schauen|morning|afternoon|evening|tonight|vormittag|nachmittag|abend|früh|frueh|today|tomorrow|heute|morgen|move|reschedule|shift|push|invite|block|cancel|absagen|verschieb(?:en|e)?)$/i;

/** Stop-words that appear as false recipient captures ("E-Mail an", "mail to"). */
const RECIPIENT_STOP_WORDS =
  /^(an|to|e-?mail|emails?|mails?|nachricht|message|ping)$/i;

/** Refine phrasing for an open compose draft (EN + DE). */
function isComposeRefineRequest(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (isDraftRefineRequest(t)) return true;
  return /\b(add that|füg(?:e)?\s+hinzu|füge|ergänz|freundlicher|förmlicher|more formal|friendlier|deadline|frist)\b/i.test(
    t,
  );
}

function pickNonRepeatingAsk(
  preferred: string,
  lastAsk: string,
  langDe: boolean,
): string {
  if (normalizeAsk(preferred) !== normalizeAsk(lastAsk)) return preferred;
  const alt = langDe ? RECOVERY_DE_ALT : RECOVERY_EN_ALT;
  if (normalizeAsk(alt) !== normalizeAsk(lastAsk)) return alt;
  return langDe ? RECOVERY_DE : RECOVERY_EN;
}

const isNameInitial = (p: string) => /^[A-Za-zÄÖÜäöü]\.?$/.test(p.trim());

/** Prefer a real given name; never return a bare initial like "T." (→ "T.."). */
function firstName(full: string, aliases: string[] = []): string {
  const pool = [full, ...aliases].map((n) => n.trim()).filter(Boolean);
  // Prefer a name whose first token is a real given name (Tom, Markus, Pia).
  for (const n of pool) {
    const parts = n.split(/\s+/).filter(Boolean);
    const head = parts[0] ?? "";
    if (head && !isNameInitial(head) && head.length > 1) {
      return head.charAt(0).toUpperCase() + head.slice(1);
    }
  }
  // Fall back to first non-initial token (e.g. "Berger" from "T. Berger").
  for (const n of pool) {
    const parts = n.split(/\s+/).filter(Boolean);
    const rest = parts.find((p) => !isNameInitial(p));
    if (rest) return rest.charAt(0).toUpperCase() + rest.slice(1);
  }
  return full.trim().replace(/\.+$/, "") || full.trim();
}

function profileOf(ctx: AssistantContext): AthleteProfile {
  return ctx.profile ?? DEFAULT_ATHLETE_PROFILE;
}

export type ComposeRecipientHit = {
  email: string;
  name: string;
  formality?: "du" | "sie";
  role?: string;
  fullName?: string;
};

function formalityFromPerson(p: PersonDoc | undefined): "du" | "sie" | undefined {
  if (!p) return undefined;
  if (p.formality === "du" || p.formality === "sie") return p.formality;
  const role = (p.role ?? "").toLowerCase();
  if (/\b(physio|coach|trainer)\b/i.test(role)) return "du";
  if (/\b(manager|sponsor|federation|agent)\b/i.test(role)) return "sie";
  return undefined;
}

function hitFromPersonDoc(hit: PersonDoc, email: string): ComposeRecipientHit {
  return {
    email,
    name: firstName(hit.names[0] ?? email, hit.names),
    formality: formalityFromPerson(hit),
    role: hit.role,
    fullName: hit.names.find((n) => n.includes(" ")) ?? hit.names[0],
  };
}

function hitFromResolved(p: ResolvedPerson): ComposeRecipientHit {
  const people = DEMO_PEOPLE;
  const match = people.find((x) =>
    x.emails.some((e) => e.toLowerCase() === p.email.toLowerCase()),
  );
  return {
    email: p.email,
    name: firstName(p.displayName || p.name, [p.name]),
    formality: formalityFromPerson(match),
    role: match?.role,
    fullName: match?.names.find((n) => n.includes(" ")) ?? p.displayName ?? p.name,
  };
}

/** EN dear vs hi; DE greeting display name (Herr Weber for Sie + last name). */
export function composeRegisterFor(
  hit: ComposeRecipientHit | null | undefined,
  langDe: boolean,
): { register: "dear" | "hi"; formality: "du" | "sie"; recipientName: string; recipientFirst: string } {
  const first = hit?.name?.trim() || "there";
  // Enrich from demo contacts when caller only passed a display name.
  const fromDemo: PersonDoc | undefined =
    hit?.formality || hit?.role
      ? undefined
      : DEMO_PEOPLE.find(
          (p) =>
            (hit?.email &&
              p.emails.some((e) => e.toLowerCase() === hit.email.toLowerCase())) ||
            p.names.some((n) => n.toLowerCase() === first.toLowerCase()) ||
            p.names.some((n) => n.toLowerCase().startsWith(first.toLowerCase() + " ")),
        );

  const role = (hit?.role ?? fromDemo?.role ?? "").toLowerCase();
  const formality: "du" | "sie" =
    hit?.formality ??
    formalityFromPerson(fromDemo) ??
    (/\b(physio|coach|trainer)\b/i.test(role) ? "du" : "sie");
  const register: "dear" | "hi" =
    formality === "du" || /\b(physio|coach|trainer)\b/i.test(role) ? "hi" : "dear";

  let recipientName = first;
  if (langDe && formality === "sie") {
    const full =
      hit?.fullName ??
      fromDemo?.names.find((n) => n.includes(" ")) ??
      fromDemo?.names[0] ??
      "";
    const parts = full.split(/\s+/).filter(Boolean);
    const last = parts.length >= 2 ? parts[parts.length - 1]! : "";
    if (last && !isNameInitial(last)) {
      recipientName = `Herr ${last.charAt(0).toUpperCase()}${last.slice(1)}`;
    }
  }
  return { register, formality, recipientName, recipientFirst: first };
}

/** Collect recipient candidates via shared resolvePerson (contacts → mail → attendees). */
export function findComposeRecipients(
  hint: string | undefined,
  ctx: AssistantContext,
): ComposeRecipientHit[] {
  if (!hint?.trim()) return [];
  const raw = hint.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) {
    return [{ email: raw, name: firstName(raw.split("@")[0] ?? raw) }];
  }
  if (NON_RECIPIENT_NAME.test(raw)) return [];

  const resolved = resolvePerson(raw, ctx);
  if (!resolved) {
    // Org aliases (ApexWear, Nike) via legacy substring match
    const out: ComposeRecipientHit[] = [];
    const seen = new Set<string>();
    const people: PersonDoc[] = ctx.people?.length ? ctx.people : DEMO_PEOPLE;
    for (const hit of findPeople(people, raw, 5)) {
      const email = hit.emails[0];
      if (!email || seen.has(email.toLowerCase())) continue;
      seen.add(email.toLowerCase());
      out.push(hitFromPersonDoc(hit, email));
    }
    return out;
  }
  if ("candidates" in resolved) {
    return resolved.candidates.map(hitFromResolved);
  }
  return [hitFromResolved(resolved)];
}

export function resolveComposeRecipient(
  hint: string | undefined,
  ctx: AssistantContext,
): ComposeRecipientHit | null {
  if (!hint?.trim()) return null;
  if (NON_RECIPIENT_NAME.test(hint.trim())) return null;
  const best = resolvePersonBest(hint, ctx);
  if (best) return hitFromResolved(best);
  return findComposeRecipients(hint, ctx)[0] ?? null;
}

function cleanRecipientHint(raw: string | undefined): string | undefined {
  if (!raw?.trim()) return undefined;
  let h = raw
    .trim()
    .replace(/^(my|mein(?:en|e|em)?)\s+/i, "")
    .replace(/\s+(manager|chef)$/i, "manager")
    .replace(/[:]+$/g, "")
    .trim();
  if (/^manager$|^chef$/i.test(h)) return "my manager";
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(h)) return h;
  if (RECIPIENT_STOP_WORDS.test(h) || NON_RECIPIENT_NAME.test(h)) return undefined;

  const first = h.split(/\s+/)[0] ?? "";
  // Verb phrases after “ask her to …” must never become a recipient.
  if (
    /^(send|schicken|schick|call|tell|give|please|bitte|me|mir|mich|him|her|them|us)$/i.test(
      first,
    )
  ) {
    return undefined;
  }
  if (NON_RECIPIENT_NAME.test(first) || RECIPIENT_STOP_WORDS.test(first)) {
    // Salvage “email to Ben” / “Mail Anna” — never “Email” alone.
    const salvaged = h
      .split(/\s+/)
      .find(
        (p) =>
          !NON_RECIPIENT_NAME.test(p) &&
          !RECIPIENT_STOP_WORDS.test(p) &&
          !/^(für|me|mir|mich|him|her|the|a)$/i.test(p),
      );
    return salvaged &&
      !NON_RECIPIENT_NAME.test(salvaged) &&
      !RECIPIENT_STOP_WORDS.test(salvaged)
      ? salvaged
      : undefined;
  }
  // Keep at most first+last name (allow "T. Berger")
  const tokens = h.split(/\s+/);
  if (tokens.length >= 2 && isNameInitial(tokens[0]!)) {
    h = tokens.slice(0, 2).join(" ").trim();
  } else {
    h = tokens.slice(0, 2).join(" ").trim();
  }
  if (!h || NON_RECIPIENT_NAME.test(h) || RECIPIENT_STOP_WORDS.test(h)) return undefined;
  return h;
}

/** Score a recipient hint by how well it resolves against known people. */
function scoreRecipientHint(hint: string, ctx?: AssistantContext): number {
  const cleaned = cleanRecipientHint(hint);
  if (!cleaned) return -1;
  if (RECIPIENT_STOP_WORDS.test(cleaned)) return -1;
  if (ctx) {
    const hits = findComposeRecipients(cleaned, ctx);
    if (hits.length) return 100 + cleaned.length + (hits[0]!.name.length > 1 ? 5 : 0);
  }
  const people = DEMO_PEOPLE;
  const demoHits = findPeople(people, cleaned, 3);
  if (demoHits.length) return 80 + cleaned.length;
  // Prefer multi-token / initial+surname over single stop-ish tokens
  if (/\s/.test(cleaned) || /^[A-Za-zÄÖÜäöü]\.\s+\S+/i.test(cleaned)) return 40 + cleaned.length;
  if (/^[A-ZÄÖÜ][a-zäöüß.\-]{1,}$/i.test(cleaned) && cleaned.length >= 3) {
    return 20 + cleaned.length;
  }
  return cleaned.length;
}

/**
 * Collect every recipient-pattern capture, drop stop-words, pick the best
 * by resolving against people (DEMO_PEOPLE + optional ctx senders/attendees).
 */
export function collectRecipientCandidates(
  text: string,
  ctx?: AssistantContext,
): string[] {
  const t = text.trim();
  // Name token allowing initials ("T. Berger") — do not stop at the initial's period.
  const nameToken =
    String.raw`((?:[A-Za-zÄÖÜäöü]\.\s+)?[A-Za-zÄÖÜäöü][\wäöüß\-]*(?:\s+(?:[A-Za-zÄÖÜäöü]\.\s+)?[A-Za-zÄÖÜäöü][\wäöüß\-]*)*)`;
  // Stop only on clause punctuation / content cues — never on the initial's "." alone.
  const nameStop =
    String.raw`(?=\s*[,:]|\s+(?:and|und|ask|frag|asking|ob|about|wegen|zu|that|dass|saying|sagen)\b|$)`;

  const rawHits: string[] = [];
  const pushRaw = (m: RegExpMatchArray | null, group = 1) => {
    const v = m?.[group]?.trim();
    if (v) rawHits.push(v);
  };

  pushRaw(
    t.match(
      /\b(?:email|mail|e-mail|message|ping|schreib(?:e)?)\s+(?:to\s+)?(?:my\s+|mein(?:en|e|em)?\s+)?([a-zäöü][\wäöüß.\-]{1,40})\s+(?:about|wegen|zu)\s+/i,
    ),
  );
  pushRaw(
    t.match(
      new RegExp(
        String.raw`\b(?:write to|schreib(?:e)?\s+an)\s+(?:my\s+|mein(?:en|e|em)?\s+)?${nameToken}${nameStop}`,
        "i",
      ),
    ),
  );
  pushRaw(
    t.match(
      new RegExp(
        String.raw`\b(?:draft|write|send)\s+(?:a\s+)?(?:short\s+)?(?:note|message|mail|e-?mail)\s+to\s+(?:my\s+|mein(?:en|e|em)?\s+)?${nameToken}${nameStop}`,
        "i",
      ),
    ),
  );
  pushRaw(
    t.match(
      /\bschreib(?:e)?\s+(?:mein(?:en|e|em)?\s+)?([a-zäöü][\wäöüß.\-]{1,40})\s*[,:]?\s*(?:dass|that|und|and|ob)\b/i,
    ),
  );
  // “Schreib Markus: …” / “Schreib Markus, ich …”
  pushRaw(
    t.match(
      /\bschreib(?:e)?\s+(?:mein(?:en|e|em)?\s+)?([a-zäöü][\wäöüß.\-]{1,40})\s*[,:]\s*\S+/i,
    ),
  );
  pushRaw(
    t.match(
      /\b(?:email|mail|e-mail|message|ping)\s+(?:to\s+)?(?:my\s+|mein(?:en|e|em)?\s+)?([a-zäöü][\wäöüß.\-]{1,40})\b/i,
    ),
  );
  pushRaw(
    t.match(
      new RegExp(
        String.raw`\b(?:to|für)\s+(?:my\s+|mein(?:en|e|em)?\s+)?${nameToken}${nameStop}`,
        "i",
      ),
    ),
  );
  // DE "an <name>" — never "an email/mail"
  pushRaw(
    t.match(
      new RegExp(
        String.raw`\ban\s+(?!e-?mails?\b|mails?\b)(?:mein(?:en|e|em)?\s+)?${nameToken}${nameStop}`,
        "i",
      ),
    ),
  );
  // “shoot Markus an email”, “drop Pia a line”, “send Anna a thank-you”
  pushRaw(
    t.match(
      /\b(?:shoot|drop)\s+([a-zäöü][\wäöüß.\-]{1,40})\s+(?:an?\s+)?(?:e-?mail|mail|line|note|message)\b/i,
    ),
  );
  pushRaw(
    t.match(
      /\bsend\s+([a-zäöü][\wäöüß.\-]{1,40})\s+a\s+(?:quick\s+)?(?:thank[- ]?you|note|message|e-?mail|mail)\b/i,
    ),
  );
  // “tell Tom …”, “let Pia know …”, “ask Pia if …” — never “ask if/whether/ob”
  pushRaw(
    t.match(
      /\b(?:tell|inform)\s+(?!me\b|us\b|him\b|her\b|them\b)([a-zäöü][\wäöüß.\-]{1,40})\b/i,
    ),
  );
  pushRaw(
    t.match(
      /\bask\s+(?!me\b|us\b|him\b|her\b|them\b|if\b|whether\b|ob\b)([a-zäöü][\wäöüß.\-]{1,40})\b/i,
    ),
  );
  pushRaw(
    t.match(/\blet\s+(?!me\b|us\b)([a-zäöü][\wäöüß.\-]{1,40})\s+know\b/i),
  );

  const cleaned = rawHits
    .map((h) => cleanRecipientHint(h))
    .filter((h): h is string => Boolean(h))
    .filter((h) => !RECIPIENT_STOP_WORDS.test(h));

  // Dedupe case-insensitively, keep best-scoring order
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const h of cleaned.sort(
    (a, b) => scoreRecipientHint(b, ctx) - scoreRecipientHint(a, ctx),
  )) {
    const key = h.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(h);
  }
  return unique;
}

/** Pull recipient + intent from a free-form compose utterance. */
export function parseComposeSlots(
  text: string,
  ctx?: AssistantContext,
): {
  recipientHint?: string;
  intent?: string;
} {
  const t = text.trim();
  const lower = t.toLowerCase();

  // Bare chip / typist: no slots
  if (
    /^(write an email|send an? e-?mails?|e-?mail schreiben|schreib(?:e)? (eine? )?e-?mails?|compose (an? )?e-?mails?)$/i.test(
      t.trim(),
    )
  ) {
    return {};
  }

  // Content clause: "that …" / "dass …" / "saying …" / "sagen, dass …"
  const clauseMatch = t.match(
    /\b(?:saying(?:\s+that)?|sagen,?\s*dass|that|dass)\s+(.+)$/i,
  );

  // "email/mail Markus about/wegen/zu <topic>" — never treat "an email" as recipient
  const aboutMatch = t.match(
    /\b(?:email|mail|e-mail|message|ping|schreib(?:e)?)\s+(?:to\s+)?(?:my\s+|mein(?:en|e|em)?\s+)?([a-zäöü][\wäöüß.\-]{1,40})\s+(?:about|wegen|zu)\s+(.+)$/i,
  );

  // "Markus — are we still on for Friday?" / "my manager: …" — known person, then the content.
  const lead = t.match(
    /^(?:to\s+)?((?:my\s+manager)|[A-Za-zÄÖÜäöü][\wäöüß.\-]{1,30}(?:\s+[A-Za-zÄÖÜäöü][\wäöüß.\-]{1,30})?)\s*[—–:,-]\s*(.{3,})$/i,
  );
  if (lead) {
    const hint = cleanRecipientHint(lead[1]);
    const known =
      hint &&
      (hint === "my manager" ||
        (ctx ? findComposeRecipients(hint, ctx).length > 0 : findPeople(DEMO_PEOPLE, hint, 1).length > 0));
    if (known) {
      return { recipientHint: hint, intent: lead[2]!.replace(/[?.!]+$/, "").trim() };
    }
  }

  const candidates = collectRecipientCandidates(t, ctx);
  let recipientHint = candidates[0];

  if (!recipientHint && /\b(my manager|mein(?:en|em|e)? manager|mein chef)\b/i.test(lower)) {
    recipientHint = "my manager";
  }
  // Bare “my manager” / “Markus” / “an meinen Manager” as the whole utterance
  if (
    !recipientHint &&
    /^(to\s+)?(my manager|mein(?:en|em|e)? manager|mein chef|an meinen manager|markus(?: weber)?)$/i.test(
      t.trim(),
    )
  ) {
    recipientHint = "my manager";
  }

  let intent: string | undefined;
  if (clauseMatch?.[1]) {
    intent = clauseMatch[1].replace(/[?.!]+$/, "").trim();
  } else if (aboutMatch?.[2]) {
    intent = aboutMatch[2].replace(/[?.!]+$/, "").trim();
  }
  const askMatch = t.match(
    /\b(?:ask(?:ing)?(?:\s+him|\s+her)?(?:\s+if|\s+whether)?|frag(?:e|en)?(?:\s+ihn|\s+sie)?(?:\s*,?\s*ob)?|ob|nach)\s+(.+)$/i,
  );
  const colonIntent = t.match(/:\s*(.+)$/);
  if (!intent && askMatch?.[1]) {
    intent = askMatch[1].replace(/[?.!]+$/, "").trim();
  } else if (!intent && colonIntent?.[1] && recipientHint) {
    intent = colonIntent[1].replace(/[?.!]+$/, "").trim();
  } else if (
    !intent &&
    recipientHint &&
    /\bschreib(?:e)?\s+/i.test(t) &&
    /[,:]\s*(.+)$/.test(t)
  ) {
    intent = t.match(/[,:]\s*(.+)$/)?.[1]?.replace(/[?.!]+$/, "").trim();
  } else if (!intent && recipientHint) {
    // Strip recipient tokens so leftover name fragments never become the intent.
    let after = t;
    for (const cand of candidates) {
      after = after.replace(new RegExp(cand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "ig"), " ");
    }
    after = after
      .replace(
        /\b(?:write to|schreib(?:e)?(?:\s+an)?|email|mail|e-mail|message|ping|to|für|an)\b/gi,
        " ",
      )
      .replace(/\b(?:my|mein(?:en|e|em)?)\s+manager\b/gi, " ")
      .replace(/^(and|und)\s+/i, "")
      .replace(/^(about|wegen|zu|that|dass|saying|sagen,?\s*dass)\s+/i, "")
      .replace(/^(ask(?:ing)?|frag(?:e|en)?)\s+/i, "")
      .replace(/[,:]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const afterTokens = after.split(/\s+/).filter(Boolean);
    const afterIsOnlyStop =
      afterTokens.length === 0 ||
      (afterTokens.length === 1 &&
        (NON_RECIPIENT_NAME.test(afterTokens[0]!) || RECIPIENT_STOP_WORDS.test(afterTokens[0]!)));
    if (
      after.length > 3 &&
      !afterIsOnlyStop &&
      !/^(my manager|mein(?:en)? manager)$/i.test(after) &&
      !candidates.some((c) => c.toLowerCase() === after.toLowerCase()) &&
      !candidates.some((c) => after.toLowerCase() === c.split(/\s+/).pop()?.toLowerCase())
    ) {
      intent = after.replace(/[?.!]+$/, "").trim();
    }
  }

  // Never use the recipient (or a fragment of it) as the intent.
  if (
    intent &&
    recipientHint &&
    (intent.toLowerCase() === recipientHint.toLowerCase() ||
      recipientHint.toLowerCase().split(/\s+/).includes(intent.toLowerCase()) ||
      intent.toLowerCase().split(/\s+/).every((w) =>
        recipientHint!.toLowerCase().split(/\s+/).includes(w),
      ))
  ) {
    intent = undefined;
  }

  return { recipientHint, intent };
}

/** True when the clause talks about the recipient in 3rd person (never ich/I). */
function hasThirdPersonRecipientRef(text: string): boolean {
  const s = text.trim();
  if (/^(i|ich|we|wir)\b/i.test(s)) return false;
  if (/\b(i|ich)\b/i.test(s) && !/\b(he|she|him|his|her|er|sie|ihn|ihm|sein)/i.test(s)) {
    return false;
  }
  return /\b(he|she|him|his|her|er|sie|ihn|ihm|ihr|sein(?:e|en|em|er)?)\b/i.test(s);
}

/**
 * 3rd → 2nd person for the recipient.
 * Pronouns (him→you, er→du) always rewrite when present.
 * Finite verbs (kann→kannst) only when the clause is ABOUT the recipient —
 * never for first-person ich/I statements.
 */
function secondPersonForRecipient(text: string, langDe: boolean): string {
  const hasPronoun = /\b(he|she|him|his|her|er|sie|ihn|ihm|ihr|sein(?:e|en|em|er)?)\b/i.test(
    text,
  );
  if (!hasPronoun) return text;
  const rewriteVerbs = !isFirstPersonClause(text);
  let s = text;
  if (langDe) {
    s = s
      .replace(/\ber\b/gi, "du")
      .replace(/\bsie\b/gi, "du")
      .replace(/\bihn\b/gi, "dich")
      .replace(/\bihm\b/gi, "dir")
      .replace(/\bihr\b/gi, "dir")
      .replace(/\bsein(?:e|en|em|er)?\b/gi, "dein");
    if (rewriteVerbs) {
      s = s
        .replace(/\bhat\b/gi, "hast")
        .replace(/\bist\b/gi, "bist")
        .replace(/\bkann\b/gi, "kannst")
        .replace(/\bwill\b/gi, "willst")
        .replace(/\bmuss\b/gi, "musst")
        .replace(/\bsoll\b/gi, "sollst")
        .replace(/\bwird\b/gi, "wirst");
    }
  } else {
    s = s
      .replace(/\bhe\b/gi, "you")
      .replace(/\bshe\b/gi, "you")
      .replace(/\bhim\b/gi, "you")
      .replace(/\bhis\b/gi, "your")
      .replace(/\bher\b/gi, "your")
      .replace(/\bthey\b/gi, "you")
      .replace(/\btheir\b/gi, "your");
    if (rewriteVerbs) {
      s = s
        .replace(/\bhas\b/gi, "have")
        .replace(/\bis\b/gi, "are")
        .replace(/\bwas\b/gi, "were")
        .replace(/\bdoes\b/gi, "do");
    }
  }
  return s;
}

function isFirstPersonClause(intent: string): boolean {
  return /^(i|i'|ich|we|wir)\b/i.test(intent.trim());
}

/** DE finite verbs that sit clause-final in dass/ob subordinates. */
const DE_FINITE_VERB =
  /^(habe|hast|hat|haben|bin|bist|ist|sind|war|kann|kannst|können|will|willst|wollen|muss|musst|müssen|soll|sollst|sollen|werde|wirst|wird|werden|wurde|würden|dürfte|möchte|möchtest|hätte|hättest|wäre|wärst|gelesen|unterschrieben|gebucht|gemacht)$/i;

/**
 * dass/ob subordinate → main clause: move final finite verb to V2.
 * "ich den Vertrag gelesen habe" → "Ich habe den Vertrag gelesen."
 * "ich am Mittwoch erst um 16 Uhr kann" → "Ich kann am Mittwoch erst um 16 Uhr."
 */
export function rewriteDeSubordinateToMain(clause: string): string {
  let s = clause.trim().replace(/[?.!]+$/, "");
  if (!s) return s;
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length < 2) {
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  const last = words[words.length - 1]!;
  if (DE_FINITE_VERB.test(last) && words.length >= 2) {
    const subject = words[0]!;
    const middle = words.slice(1, -1);
    const rebuilt = [subject, last, ...middle].join(" ");
    s = rebuilt;
  }
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function isStatementIntent(intent: string): boolean {
  const s = intent.trim();
  return (
    /^(i |ich |we |wir |can't|cannot|won't|don't|didn't)/i.test(s) ||
    /\b(can't|cannot|won't|nicht)\b/i.test(s)
  );
}

function isAboutTopicIntent(intent: string): boolean {
  const s = intent
    .trim()
    .replace(/^(about|wegen|zu)\s+/i, "");
  if (!s) return false;
  if (/^(if|whether|ob|to |ask|frag|i |ich |he |she |er |sie |you |du |we |wir )/i.test(s)) {
    return false;
  }
  if (isStatementIntent(s)) return false;
  if (
    /\b(can|could|will|would|has|have|had|hat|hast|kann|kannst|join|book|booked|arranged|send|schicken|make|attend)\b/i.test(
      s,
    )
  ) {
    return false;
  }
  return s.split(/\s+/).length <= 8;
}

function politeRewriteIntent(intent: string, langDe: boolean): string {
  let s = intent.trim();
  s = s
    .replace(/^(ask(?:ing)?(?:\s+him|\s+her)?(?:\s+if|\s+whether)?\s+)/i, "")
    .replace(/^(frag(?:e|en)?(?:\s+ihn|\s+sie)?(?:\s*,?\s*ob)?\s+)/i, "")
    .replace(/^ob\s+/i, "")
    .replace(/^(about|wegen|zu)\s+/i, "")
    .trim();

  // First-person / statement content — keep person; DE: lift verb to V2.
  if (isFirstPersonClause(s) || isStatementIntent(s)) {
    let stmt = langDe ? rewriteDeSubordinateToMain(s) : s.replace(/[?.!]+$/, "");
    if (!langDe) {
      stmt = stmt.charAt(0).toUpperCase() + stmt.slice(1);
    }
    // Never apply 3rd→2nd on ich/I clauses.
    if (!/[.?!]$/.test(stmt)) stmt = `${stmt}.`;
    return stmt;
  }

  // "to send me …" after ask her/him
  if (/^to\s+[a-zäöü]/i.test(s)) {
    const rest = secondPersonForRecipient(s.replace(/^to\s+/i, ""), langDe).replace(
      /[?.!]+$/,
      "",
    );
    return langDe ? `Könntest du bitte ${rest}?` : `Could you please ${rest}?`;
  }

  // About <noun topic>
  if (isAboutTopicIntent(s)) {
    const topic = s.replace(/[?.!]+$/, "").trim();
    if (langDe) {
      return `Ich wollte kurz wegen ${topic} nachfragen.`;
    }
    return `I wanted to check in about ${topic} — let me know what you think.`;
  }

  // Recipient is the subject of the ask — swap third person → you / du
  if (langDe) {
    if (langDe && !hasThirdPersonRecipientRef(s) && /\b(der|die|das|den|dem)\b/i.test(s)) {
      // Impersonal "ob der Vertrag … ist" — keep 3rd, wrap as question
      const clause = s.replace(/[?.!]+$/, "");
      return `Ich wollte dich freundlich fragen, ob ${clause}.`;
    }
    s = secondPersonForRecipient(s, true);
    if (!/[.?!]$/.test(s)) s = `${s}?`;
    return `Ich wollte dich freundlich fragen, ob ${s.replace(/\?$/, "")}.`;
  }
  if (/^(if|whether)\b/i.test(s)) {
    s = s.replace(/^(if|whether)\s+/i, "");
  }
  s = secondPersonForRecipient(s, false);
  if (/^(you)\b/i.test(s)) {
    return `I wanted to kindly check whether ${s.replace(/[?.!]+$/, "")}.`;
  }
  if (!/^(i |could |would |please )/i.test(s)) {
    return `I wanted to kindly check whether ${s.replace(/[?.!]+$/, "")}.`;
  }
  return s.replace(/[?.!]+$/, "") + ".";
}

const SUBJECT_TRAIL_PREP = /^(on|am|at|um|für|for|to|with|mit|about|wegen)$/i;
const WEEKDAY_WORD =
  /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i;

/** Short noun-phrase subject — never a pronoun-starting fragment or trailing prep. */
function subjectFromIntent(intent: string, langDe: boolean): string {
  const isQuestion =
    /\?/.test(intent) ||
    /^(ask(?:ing)?|frag(?:e|en)?)\b/i.test(intent.trim()) ||
    /\b(ob|whether|if)\b/i.test(intent);

  let short = intent
    .replace(/^(ask(?:ing)?(?:\s+him|\s+her)?(?:\s+if|\s+whether)?\s+)/i, "")
    .replace(/^(frag(?:e|en)?(?:\s+ihn|\s+sie)?(?:\s*,?\s*ob)?\s+)/i, "")
    .replace(/^ob\s+/i, "")
    .replace(/^nach\s+/i, "")
    .replace(/^(about|wegen|zu)\s+/i, "")
    .replace(/^(if|whether)\s+/i, "")
    .replace(/^(to\s+)/i, "")
    .replace(/[?]+$/g, "")
    .trim();

  // "I can't make the squad meeting on Thursday" → "Squad meeting on Thursday"
  short = short
    .replace(/^(i |we )?(can't|cannot|won't|don't|didn't)\s+(make|attend|join|come to)\s+(the\s+)?/i, "")
    .replace(/^ich\s+.+\s+nicht\s+(zum|zur|zu dem|zu der)\s+/i, "")
    .replace(/^ich\s+am\s+\w+\s+nicht\s+(zum|zur|zu dem|zu der)\s+/i, "")
    .trim();

  // "'re a yes for the spring campaign" / "Reviewed the ApexWear offer, I'm …"
  short = short
    .replace(/^'?re\s+a\s+yes\s+for\s+(the\s+)?/i, "")
    .replace(/^yes\s+for\s+(the\s+)?/i, "")
    .replace(/,?\s*i'?m\b.*$/i, "")
    .replace(/\breviewed\b\s+/i, "")
    .trim();

  // Strip leading pronouns / finite verbs (never “Ich am Mittwoch…”, “Er die…”)
  short = short
    .replace(/^(i|we|ich|wir|he|she|they|you|er|sie|du)\s+/i, "")
    .replace(/^(can|could|will|would|hat|hast|habe|kann|kannst|könnte|have|has)\s+/i, "")
    .trim();

  // Drop trailing finite verbs left from subordinate clauses (statements keep object)
  short = short
    .replace(/\s+(habe|hast|hat|ist|bist|kann|kannst|wurde|wird|wirst|gelesen|unterschrieben)\s*$/i, "")
    .trim();

  if (langDe) {
    short = short
      .replace(/^am\s+/i, "")
      .replace(/\berst\s+um\s+/i, "erst ab ")
      .replace(/^(der|die|das|den|dem|ein|eine|einen)\s+/i, "")
      .replace(/\s+(schon|bereits)\s+/i, " ")
      .trim();
  } else {
    short = short.replace(/^(the|a|an)\s+/i, "").trim();
  }

  // Keep weekday + object; never end on a hanging preposition ("… call on?")
  const words = short.split(/\s+/).filter(Boolean);
  let kept = words.slice(0, 6);
  while (kept.length && SUBJECT_TRAIL_PREP.test(kept[kept.length - 1]!)) {
    // Prefer extending one more token (weekday) over dropping the prep
    if (words.length > kept.length && WEEKDAY_WORD.test(words[kept.length]!)) {
      kept = words.slice(0, kept.length + 1);
      break;
    }
    kept.pop();
  }
  // If weekday was beyond the window, pull it in
  if (!kept.some((w) => WEEKDAY_WORD.test(w))) {
    const wdIdx = words.findIndex((w) => WEEKDAY_WORD.test(w));
    if (wdIdx >= 0) {
      const start = Math.max(0, wdIdx - 4);
      kept = words.slice(start, wdIdx + 1).slice(-6);
    }
  }
  short = kept.join(" ");

  // "?" only when the intent is actually a question — never for statements
  if (isQuestion && short && !/[?]$/.test(short)) {
    short = `${short}?`;
  }

  // Never allow a pronoun-leading subject
  short = short.replace(/^(ich|er|sie|du|i|he|she|you|we|wir)\b[\s,]*/i, "").trim();
  short = short.slice(0, 56).trim();
  return short
    ? short.charAt(0).toUpperCase() + short.slice(1)
    : langDe
      ? "Kurze Frage"
      : "Quick question";
}

export function buildComposeBody(input: {
  toName: string;
  intent: string;
  langDe: boolean;
  signOff: string;
  baseBody?: string;
  refineIntent?: string;
  /** Full user utterance — preferred for deterministic rewrite. */
  utterance?: string;
  recipientHit?: ComposeRecipientHit | null;
  recipientAliases?: string[];
}): { subject: string; body: string } {
  if (input.baseBody?.trim()) {
    const subject = subjectFromIntent(input.intent, input.langDe);
    let body = input.baseBody.trim();
    const refine = input.refineIntent ?? "";
    const tone = detectDraftTone(refine);
    const add = refine.match(
      /\b(?:add that|füg(?:e)?\s+hinzu(?:,?\s*dass)?|füge hinzu|ergänze(?:\s*,?\s*dass)?|mention)\s+(.+)$/i,
    )?.[1];
    if (add) {
      const converted = secondPersonForRecipient(add.replace(/[?.!]+$/, ""), input.langDe);
      const line = input.langDe ? `Außerdem: ${converted}.` : `Also: ${converted}.`;
      body = body.replace(
        /(\n(?:Kind regards|Viele Grüße|Warmly|Best regards|Mit freundlichen Grüßen),)/i,
        `\n${line}\n$1`,
      );
      if (!/\nAußerdem:|\nAlso:/i.test(body)) {
        body = `${body}\n${line}`;
      }
    } else if (
      tone === "friendly" ||
      /\b(friendli|freundlicher|warmer|nicer)\b/i.test(refine)
    ) {
      body = body
        .replace(/^Dear\b/i, "Hi")
        .replace(/^Hallo\b/i, "Hi")
        .replace(/^Sehr geehrte\/r\b/i, "Hi")
        .replace(/\bI wanted to kindly check whether\b/gi, "Just wanted to check if")
        .replace(/\bI was wondering whether\b/gi, "Just wondering if")
        .replace(/\bIch wollte dich freundlich fragen, ob\b/gi, "Kurze Frage —")
        .replace(/\nKind regards,/i, "\nWarmly,")
        .replace(/\nViele Grüße,/i, "\nLiebe Grüße,")
        .replace(/\nMit freundlichen Grüßen,/i, "\nLiebe Grüße,");
    } else if (tone === "concise" || /\b(short|shorter|kürzer)\b/i.test(refine)) {
      body = body
        .replace(/\nI hope you are doing well!\n?/i, "\n")
        .replace(/\nHope you're doing well!\n?/i, "\n")
        .replace(/\nIch hoffe, dir geht.?s gut!\n?/i, "\n")
        .replace(/\nIch hoffe, es geht Ihnen gut!\n?/i, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .replace(/(\n\n)\s+/g, "$1")
        .trim();
    } else if (
      tone === "formal" ||
      /\b(formal|förmlicher|offiziell)\b/i.test(refine)
    ) {
      body = body
        .replace(/^Hi\b/i, "Dear")
        .replace(/^Hallo\b/i, "Sehr geehrte/r ")
        .replace(/\nWarmly,/i, "\nKind regards,")
        .replace(/\nLiebe Grüße,/i, "\nMit freundlichen Grüßen,");
    }
    return { subject, body: body.trim() };
  }

  const reg = composeRegisterFor(
    input.recipientHit ?? { email: "", name: input.toName },
    input.langDe,
  );
  const rewriteInput: ComposeRewriteInput = {
    utterance: (input.utterance ?? input.intent).trim(),
    recipientName: reg.recipientName,
    recipientFirst: reg.recipientFirst || input.toName,
    recipientAliases: input.recipientAliases,
    langDe: input.langDe,
    formality: reg.formality,
    register: reg.register,
    senderFirst: input.signOff,
  };
  const rewritten = rewriteComposeEmail(rewriteInput);
  if (rewritten.ok) {
    return { subject: rewritten.subject, body: rewritten.body };
  }

  // Fallback to legacy templates if rewrite cannot classify.
  const subject = subjectFromIntent(input.intent, input.langDe);
  const polite = politeRewriteIntent(input.intent, input.langDe);
  if (input.langDe) {
    const hope =
      reg.formality === "sie"
        ? "Ich hoffe, es geht Ihnen gut!"
        : "Ich hoffe, dir geht's gut!";
    const close =
      reg.formality === "sie" ? "Mit freundlichen Grüßen," : "Viele Grüße,";
    return {
      subject,
      body: `Hallo ${reg.recipientName},\n\n${hope} ${polite}\n\n${close}\n${input.signOff}`,
    };
  }
  const hope =
    reg.register === "dear" ? "I hope you are doing well!" : "Hope you're doing well!";
  const greet = reg.register === "dear" ? "Dear" : "Hi";
  return {
    subject,
    body: `${greet} ${input.toName},\n\n${hope} ${polite}\n\nKind regards,\n${input.signOff}`,
  };
}

function composeAskChips(
  langDe: boolean,
  opts?: { includeManager?: boolean; candidates?: ComposeRecipientHit[] },
) {
  const chips: { label: string; value: string }[] = [];
  if (opts?.candidates?.length) {
    for (const c of opts.candidates.slice(0, 3)) {
      chips.push({
        label: `${c.name} <${c.email}>`,
        value: c.email,
      });
    }
  } else if (opts?.includeManager !== false) {
    chips.push({
      label: langDe ? "An meinen Manager…" : "To my manager…",
      // Partial only — never a canned full email request.
      value: langDe ? "an meinen Manager" : "to my manager",
    });
  }
  chips.push({
    label: langDe ? "Abbrechen" : "Cancel",
    value: langDe ? "abbrechen" : "cancel",
  });
  return chips;
}

export function runComposeEmail(
  userText: string,
  ctx: AssistantContext,
  args?: { to?: string; intent?: string; subject?: string; body?: string },
): AssistantTurnResult & {
  composeDraft?: ComposeDraft | null;
  lastSentEmail?: LastSentEmail | null;
} {
  const focus = ctx.focus as
    | {
        composeDraft?: ComposeDraft;
        lastClarifyQuestion?: string;
        lastSentEmail?: LastSentEmail;
      }
    | undefined;
  const prev = focus?.composeDraft;
  const lastAsk = focus?.lastClarifyQuestion ?? "";
  const lastSent = focus?.lastSentEmail;
  const langDe =
    detectReplyLang(userText) === "de" ||
    /\b(e-?mail schreiben|schreib(?:e)?|an wen|drinstehen|viele grüße|abbrechen|verstanden|letzte e-?mail|dieselbe)\b/i.test(
      userText,
    ) ||
    /an wen|drinstehen|möchtest du eine e-mail/i.test(lastAsk);

  const profile = profileOf(ctx);
  const signOff = firstName(profile.name);
  const parsed = parseComposeSlots(userText, ctx);
  const bare = isBareComposePrompt(userText, ctx);

  // Explicit reuse of the last approved outgoing email.
  if (wantsReuseLastEmail(userText)) {
    if (!lastSent?.body?.trim() || !lastSent.to) {
      const question = langDe ? WHO_WHAT_DE : WHO_WHAT_EN;
      return {
        message: {
          role: "assistant",
          text: langDe
            ? "Ich habe noch keine vorherige E-Mail — an wen soll diese gehen, und was soll drinstehen?"
            : "I don’t have a previous email yet — who should this one go to, and what should it say?",
          clarifyOptions: composeAskChips(langDe),
        },
        actionCards: [],
        toolUsed: "compose_email",
        composeDraft: {},
        pendingClarification: {
          question,
          options: composeAskChips(langDe),
          forTool: "compose_email",
          missingSlot: "to",
          utterance: userText,
        },
      };
    }
    const parsedReuse = parseComposeSlots(userText, ctx);
    const named = resolveComposeRecipient(parsedReuse.recipientHint, ctx);
    const draft: ComposeDraft = {
      to: named?.email ?? lastSent.to,
      toName: named?.name ?? lastSent.toName ?? firstName(lastSent.to),
      subject: lastSent.subject,
      body: lastSent.body,
      intent: "reuse",
      recipientHint: named?.email ?? lastSent.to,
    };
    const card = composeCard(draft, false, langDe);
    const who = draft.toName ?? firstName(draft.to ?? "");
    return {
      message: {
        role: "assistant",
        text: langDe
          ? `Letzte E-Mail an ${who} wiederverwendet — bearbeiten oder freigeben.`
          : `Reusing your last email to ${who} — edit it or approve.`,
        actionCards: [card],
      },
      actionCards: [card],
      toolUsed: "compose_email",
      composeDraft: draft,
    };
  }

  // Cancel pending compose
  if (prev && isComposeCancel(userText)) {
    return {
      message: {
        role: "assistant",
        text: langDe ? "Okay, abgebrochen." : "Okay, cancelled.",
      },
      actionCards: [],
      toolUsed: "compose_email",
      composeDraft: null,
    };
  }

  // Refine existing unsent draft only — never for a bare / new compose phrasing.
  if (!bare && !wantsComposeEmail(userText) && prev?.body && isComposeRefineRequest(userText)) {
    const built = buildComposeBody({
      toName: prev.toName ?? firstName(prev.to ?? "there"),
      intent: prev.intent ?? "follow-up",
      langDe,
      signOff,
      baseBody: prev.body,
      refineIntent: userText,
    });
    const draft: ComposeDraft = {
      ...prev,
      subject: prev.subject || built.subject,
      body: built.body,
    };
    const card = composeCard(draft, true, langDe);
    return {
      message: {
        role: "assistant",
        text: langDe ? "Aktualisiert — bitte noch freigeben." : "Updated — approve to send.",
        actionCards: [card],
      },
      actionCards: [card],
      toolUsed: "compose_email",
      composeDraft: draft,
    };
  }

  // New compose phrasing never inherits a previous draft’s slots/body.
  const freshStart = bare || wantsComposeEmail(userText);
  const openPrev = freshStart ? undefined : prev;

  // Slots from this utterance (+ router to/intent only); never router body/subject.
  let utteranceHint = bare ? undefined : parsed.recipientHint || args?.to;
  let utteranceIntent = bare ? undefined : parsed.intent || args?.intent;
  let utteranceCandidates = findComposeRecipients(utteranceHint, ctx);
  let utteranceResolved: ComposeRecipientHit | null = utteranceCandidates[0] ?? null;

  // Answer to "What should the email to X say?" — the whole reply is the content.
  const answersContentAsk =
    !freshStart &&
    isAwaitingComposeContent(openPrev) &&
    !utteranceIntent?.trim() &&
    !isComposeCancel(userText) &&
    (!utteranceResolved ||
      utteranceResolved.email.toLowerCase() === openPrev?.to?.toLowerCase());
  if (answersContentAsk) {
    const content = userText.trim().replace(/[.!]+$/, "").trim();
    if (content.length >= 3) {
      utteranceIntent = content.replace(/\?+$/, "").trim();
      utteranceHint = undefined;
      utteranceCandidates = [];
      utteranceResolved = null;
    }
  }

  const hadPendingAsk = Boolean(openPrev) && !openPrev?.body;
  const utteranceGaveNothing = !utteranceResolved && !utteranceIntent?.trim() && !utteranceHint;

  // Unclear fill while compose is pending — never repeat the same who/what line.
  if (hadPendingAsk && !bare && utteranceGaveNothing) {
    const recovery = pickNonRepeatingAsk(
      langDe ? RECOVERY_DE : RECOVERY_EN,
      lastAsk,
      langDe,
    );
    const pending: ComposeDraft = {
      recipientHint: openPrev?.recipientHint,
      to: openPrev?.to,
      toName: openPrev?.toName,
      intent: openPrev?.intent,
    };
    const chips = composeAskChips(langDe, {
      includeManager: !pending.to && !pending.recipientHint,
    });
    return {
      message: {
        role: "assistant",
        text: recovery,
        clarifyOptions: chips,
      },
      actionCards: [],
      toolUsed: "compose_email",
      composeDraft: pending,
      pendingClarification: {
        question: recovery,
        options: chips,
        forTool: "compose_email",
        missingSlot: "to",
        utterance: userText,
      },
    };
  }

  // Merge: utterance wins, then keep prior partial slots (not on fresh restart).
  let recipientHint = freshStart
    ? utteranceHint
    : utteranceHint || openPrev?.recipientHint || openPrev?.to;
  let intent = freshStart ? utteranceIntent : utteranceIntent || openPrev?.intent;

  let candidates = findComposeRecipients(recipientHint, ctx);
  if (!candidates.length && utteranceCandidates.length) candidates = utteranceCandidates;
  let resolved = candidates[0] ?? utteranceResolved;
  // Bare email address while pending unknown recipient → finish
  const emailOnly = userText.trim().match(/^([^\s@]+@[^\s@]+\.[^\s@]+)$/);
  if (!resolved && emailOnly && openPrev && !openPrev.to && (openPrev.intent || intent)) {
    resolved = {
      email: emailOnly[1]!,
      name: firstName(emailOnly[1]!.split("@")[0] ?? emailOnly[1]!),
    };
    candidates = [resolved];
    recipientHint = resolved.email;
    intent = intent || openPrev.intent;
  }
  if (openPrev?.to && !utteranceHint && !freshStart) {
    resolved = {
      email: openPrev.to,
      name: openPrev.toName ?? firstName(openPrev.to),
    };
    candidates = [resolved];
    recipientHint = openPrev.to;
  }
  if (resolved) {
    recipientHint = resolved.email;
  }

  // Several contact matches → ask with chips
  if (candidates.length > 1 && intent?.trim() && !openPrev?.to) {
    const question = langDe
      ? `Wen meinst du mit ${firstName(utteranceHint || recipientHint || "")}?`
      : `Which ${firstName(utteranceHint || recipientHint || "")} should I email?`;
    const chips = composeAskChips(langDe, { includeManager: false, candidates });
    const pending: ComposeDraft = {
      recipientHint: utteranceHint || recipientHint,
      intent,
    };
    return {
      message: {
        role: "assistant",
        text: question,
        clarifyOptions: chips,
      },
      actionCards: [],
      toolUsed: "compose_email",
      composeDraft: pending,
      pendingClarification: {
        question,
        options: chips,
        forTool: "compose_email",
        missingSlot: "to",
        utterance: userText,
      },
    };
  }

  if (!resolved || !intent?.trim()) {
    // Partial: have who → ask only what; have what → ask only who; else full who+what.
    // Unknown named recipient → ask for email, keep pending.
    let question: string;
    let missingSlot: string;
    const unknownName =
      !resolved &&
      recipientHint &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientHint) &&
      !/\b(my manager|manager|chef)\b/i.test(recipientHint) &&
      !NON_RECIPIENT_NAME.test(recipientHint)
        ? firstName(recipientHint)
        : undefined;
    if (resolved && !intent?.trim()) {
      const who = resolved.name;
      question = langDe ? ASK_CONTENT_DE(who) : ASK_CONTENT_EN(who);
      missingSlot = "intent";
    } else if (unknownName && intent?.trim()) {
      question = langDe ? ASK_EMAIL_DE(unknownName) : ASK_EMAIL_EN(unknownName);
      missingSlot = "to";
    } else if (!resolved && intent?.trim()) {
      question = langDe ? ASK_WHO_DE : ASK_WHO_EN;
      missingSlot = "to";
    } else if (unknownName) {
      question = langDe ? ASK_EMAIL_DE(unknownName) : ASK_EMAIL_EN(unknownName);
      missingSlot = "to";
    } else {
      question = langDe ? WHO_WHAT_DE : WHO_WHAT_EN;
      missingSlot = "to";
    }
    question = pickNonRepeatingAsk(question, lastAsk, langDe);

    const pending: ComposeDraft = bare
      ? {}
      : {
          recipientHint: recipientHint || undefined,
          to: resolved?.email,
          toName: resolved?.name,
          intent: intent || undefined,
        };
    const chips = composeAskChips(langDe, {
      includeManager: !pending.to && !unknownName,
    });
    return {
      message: {
        role: "assistant",
        text: question,
        clarifyOptions: chips,
      },
      actionCards: [],
      toolUsed: "compose_email",
      composeDraft: pending,
      pendingClarification: {
        question,
        options: chips,
        forTool: "compose_email",
        missingSlot,
        utterance: userText,
      },
    };
  }

  const people: PersonDoc[] = ctx.people?.length ? ctx.people : DEMO_PEOPLE;
  const personDoc = people.find((p) =>
    p.emails.some((e) => e.toLowerCase() === resolved.email.toLowerCase()),
  );
  const hit: ComposeRecipientHit = {
    ...resolved,
    formality: resolved.formality ?? formalityFromPerson(personDoc),
    role: resolved.role ?? personDoc?.role,
    fullName:
      resolved.fullName ??
      personDoc?.names.find((n) => n.includes(" ")) ??
      personDoc?.names[0],
  };
  const aliases = [
    ...(personDoc?.names ?? []),
    "my manager",
    "mein Manager",
    "meinem Manager",
    "meinen Manager",
    hit.fullName,
    hit.name,
  ].filter((x): x is string => Boolean(x));

  const built = buildComposeBody({
    toName: resolved.name,
    intent,
    langDe,
    signOff,
    utterance: userText,
    recipientHit: hit,
    recipientAliases: aliases,
  });
  // Always build from current intent — never reuse router/stale body or subject.
  const draft: ComposeDraft = {
    to: resolved.email,
    toName: resolved.name,
    subject: built.subject,
    body: built.body,
    intent,
    recipientHint,
  };
  const card = composeCard(draft, false, langDe);
  return {
    message: {
      role: "assistant",
      text: langDe
        ? `Entwurf an ${resolved.name} — freigeben zum Senden.`
        : `Draft ready for ${resolved.name}. Approve to send — nothing goes out without you.`,
      actionCards: [card],
    },
    actionCards: [card],
    toolUsed: "compose_email",
    composeDraft: draft,
  };
}

function composeCard(draft: ComposeDraft, updated: boolean, langDe: boolean): ActionCard {
  return {
    type: "send_email",
    title: updated
      ? langDe
        ? "Aktualisierter Entwurf"
        : "Updated draft"
      : langDe
        ? "E-Mail senden"
        : "Send email",
    summary: (draft.body ?? "").slice(0, 140),
    payload: {
      to: draft.to,
      subject: draft.subject,
      body: draft.body,
    },
    status: "proposed",
  };
}
