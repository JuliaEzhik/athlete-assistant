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
  // Explicit reply / thread draft / read-about stays draft_reply / read_email
  if (
    /\b(reply|respond|antwort|antworte)\b/i.test(t) ||
    /\b(draft|write).{0,40}\b(reply|antwort)\b/i.test(t) ||
    /\b(draft of|write draft|a draft)\b/i.test(t) ||
    /\bdraft\b.{0,40}\b(e-?mail|mail)\b/i.test(t) ||
    /\b(to this email|to that email|auf diese mail|auf diese e-?mail|this thread|that thread)\b/i.test(
      t,
    ) ||
    /\b(original|that|this|which|what('?s| is)?)\b.{0,40}\b(e-?mail|mail)\b/i.test(t) ||
    /\b(e-?mail|mail)\s+(is|about|was|from|most)\b/i.test(t) ||
    /\b(check|open|read|show)\b.{0,20}\b(e-?mail|mail|inbox)\b/i.test(t)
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
  // “write to my manager …”, “email my manager …”, “mail Markus: …”, “ping my manager …”
  if (/\bwrite to\s+(?:my\s+|mein(?:en|e|em)?\s+)?[a-zäöü]/i.test(t)) {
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
    /\bschick(?:e)?.{0,40}\b(e-?mail|mail)\s+an\b/i.test(t)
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
export function isBareComposePrompt(text: string): boolean {
  if (!wantsComposeEmail(text)) return false;
  const slots = parseComposeSlots(text);
  return !slots.recipientHint && !slots.intent;
}

export function isComposeCancel(text: string): boolean {
  return /^(cancel|never mind|forget it|nvm|stop|abbrechen|lass mal|doch nicht|abbruch)[!?.]*$/i.test(
    text.trim(),
  );
}

/** Clear, non-compose intents — do not steal into pending compose. */
export function isOtherDomainIntent(text: string): boolean {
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
  if (isOtherDomainIntent(text)) return false;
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
const ASK_CONTENT_EN = "What should the email say?";
const ASK_CONTENT_DE = "Was soll in der Mail stehen?";
const ASK_WHO_EN = "Who should it go to?";
const ASK_WHO_DE = "An wen soll die Mail gehen?";
const ASK_EMAIL_EN = (name: string) =>
  `I don't have an address for ${name} — what's their email?`;
const ASK_EMAIL_DE = (name: string) =>
  `Ich habe keine Adresse für ${name} — wie lautet die E-Mail?`;

/** Words that must never become a recipient name. */
const NON_RECIPIENT_NAME =
  /^(e-?mails?|mails?|send|schicken|schick|ask|frag(?:e|en)?|asking|message|ping|schreib(?:e)?|compose|write|the|a|an|eine?|einer?|der|die|das|den|dem|my|mein(?:en|e|em)?|to|für|und|and|about|wegen|zu|ob|nach|that|dass|saying)$/i;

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

function firstName(full: string): string {
  const part = full.trim().split(/\s+/)[0] ?? full;
  return part.charAt(0).toUpperCase() + part.slice(1);
}

function profileOf(ctx: AssistantContext): AthleteProfile {
  return ctx.profile ?? DEFAULT_ATHLETE_PROFILE;
}

export type ComposeRecipientHit = { email: string; name: string };

function displayNameFromLocal(email: string, fallback: string): string {
  const local = (email.split("@")[0] ?? fallback).replace(/[._]+/g, " ").trim();
  const parts = local.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()).join(" ");
  }
  return firstName(parts[0] ?? fallback);
}

function emailLocalMatches(email: string, query: string): boolean {
  const lower = query.toLowerCase().trim();
  const local = (email.split("@")[0] ?? "").toLowerCase();
  const spaced = local.replace(/[._]+/g, " ");
  if (!lower) return false;
  if (local.includes(lower) || spaced.includes(lower)) return true;
  const tokens = lower.split(/\s+/).filter((tok) => tok.length > 1);
  return tokens.length > 0 && tokens.every((tok) => local.includes(tok) || spaced.includes(tok));
}

/** Collect recipient candidates: DEMO_PEOPLE → mail senders → event attendees. */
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

  const lower = raw.toLowerCase();
  const profile = profileOf(ctx);
  if (/\b(my )?manager\b|\bmein(en)? (manager|chef)\b|\bmarkus\b/i.test(lower)) {
    return [{ email: profile.managerEmail, name: firstName(profile.managerName) }];
  }

  const out: ComposeRecipientHit[] = [];
  const seen = new Set<string>();
  const push = (email: string | undefined, name: string) => {
    if (!email || seen.has(email.toLowerCase())) return;
    seen.add(email.toLowerCase());
    out.push({ email, name: firstName(name) });
  };

  const people: PersonDoc[] = ctx.people?.length ? ctx.people : DEMO_PEOPLE;
  for (const hit of findPeople(people, raw, 5)) {
    push(hit.emails[0], hit.names[0] ?? hit.emails[0] ?? raw);
  }

  for (const m of ctx.messages ?? []) {
    const from = m.from ?? "";
    const email = from.match(/[\w.+-]+@[\w.-]+/)?.[0];
    if (!email) continue;
    if (
      from.toLowerCase().includes(lower) ||
      emailLocalMatches(email, lower) ||
      (m.subject ?? "").toLowerCase().includes(lower)
    ) {
      push(email, displayNameFromLocal(email, raw));
    }
  }

  for (const e of ctx.events ?? []) {
    for (const a of e.attendees ?? []) {
      const email = a.match(/[\w.+-]+@[\w.-]+/)?.[0] ?? (/@/.test(a) ? a : undefined);
      if (!email || /@ava|athlete|self/i.test(email)) continue;
      if (emailLocalMatches(email, lower) || a.toLowerCase().includes(lower)) {
        const titleName = (e.title ?? "")
          .split(/[—–\-|]/)
          .map((p) => p.trim())
          .find((p) => p.toLowerCase().includes(lower));
        push(email, titleName || displayNameFromLocal(email, raw));
      }
    }
    if ((e.title ?? "").toLowerCase().includes(lower)) {
      const emailHit =
        (e.attendees ?? []).find((a) => /@/.test(a) && emailLocalMatches(a, lower)) ??
        (e.attendees ?? []).find((a) => /@/.test(a) && !/@ava|athlete|self/i.test(a));
      if (emailHit) {
        const email = emailHit.match(/[\w.+-]+@[\w.-]+/)?.[0] ?? emailHit;
        const titleName = (e.title ?? "")
          .split(/[—–\-|]/)
          .map((p) => p.trim())
          .find((p) => p.toLowerCase().includes(lower));
        push(email, titleName || displayNameFromLocal(email, raw));
      }
    }
  }

  return out;
}

export function resolveComposeRecipient(
  hint: string | undefined,
  ctx: AssistantContext,
): ComposeRecipientHit | null {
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

  const first = h.split(/\s+/)[0] ?? "";
  // Verb phrases after “ask her to …” must never become a recipient.
  if (
    /^(send|schicken|schick|call|tell|give|please|bitte|me|mir|mich|him|her|them|us)$/i.test(
      first,
    )
  ) {
    return undefined;
  }
  if (NON_RECIPIENT_NAME.test(first)) {
    // Salvage “email to Ben” / “Mail Anna” — never “Email” alone.
    const salvaged = h
      .split(/\s+/)
      .find(
        (p) =>
          !NON_RECIPIENT_NAME.test(p) &&
          !/^(to|an|für|me|mir|mich|him|her|the|a|an)$/i.test(p),
      );
    return salvaged && !NON_RECIPIENT_NAME.test(salvaged) ? salvaged : undefined;
  }
  // Keep at most first+last name
  h = h.split(/\s+/).slice(0, 2).join(" ").trim();
  if (!h || NON_RECIPIENT_NAME.test(h)) return undefined;
  return h;
}

/** Pull recipient + intent from a free-form compose utterance. */
export function parseComposeSlots(text: string): {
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

  // Name token allowing initials ("T. Berger") — do not stop at the initial's period.
  const nameToken =
    String.raw`((?:[A-Za-zÄÖÜäöü]\.\s*)?[A-Za-zÄÖÜäöü][\wäöüß\-]*(?:\s+(?:[A-Za-zÄÖÜäöü]\.\s*)?[A-Za-zÄÖÜäöü][\wäöüß\-]*)*)`;
  const nameStop =
    String.raw`(?=\s*[,:]|\s+(?:and|und|ask|frag|asking|ob|about|wegen|zu|that|dass|saying|sagen)\b|$|\.(?:\s|$))`;

  // Recipient only from to/an/für <name>, email/mail/write to/schreib an <name>, or known alias.
  const recipientMatch =
    aboutMatch ??
    t.match(
      new RegExp(
        String.raw`\b(?:write to|schreib(?:e)?\s+an)\s+(?:my\s+|mein(?:en|e|em)?\s+)?${nameToken}${nameStop}`,
        "i",
      ),
    ) ??
    t.match(
      /\bschreib(?:e)?\s+(?:mein(?:en|e|em)?\s+)?([a-zäöü][\wäöüß.\-]{1,40})\s*[,:]?\s*(?:dass|that|und|and|ob)\b/i,
    ) ??
    t.match(
      /\b(?:email|mail|e-mail|message|ping)\s+(?:to\s+)?(?:my\s+|mein(?:en|e|em)?\s+)?([a-zäöü][\wäöüß.\-]{1,40})\b/i,
    ) ??
    t.match(
      new RegExp(
        String.raw`\b(?:to|für)\s+(?:my\s+|mein(?:en|e|em)?\s+)?${nameToken}${nameStop}`,
        "i",
      ),
    ) ??
    // DE "an <name>" — never "an email/mail"
    t.match(
      new RegExp(
        String.raw`\ban\s+(?!e-?mails?\b|mails?\b)(?:mein(?:en|e|em)?\s+)?${nameToken}${nameStop}`,
        "i",
      ),
    );

  let recipientHint = cleanRecipientHint(
    aboutMatch?.[1]?.trim() ?? recipientMatch?.[1]?.trim(),
  );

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
  } else if (!intent && recipientHint) {
    const after = t
      .replace(
        /^[\s\S]*?\b(?:write to|schreib(?:e)?(?:\s+an)?|email|mail|e-mail|message|ping|to|für|an)\s+(?:to\s+|an\s+)?(?:my\s+|mein(?:en|e|em)?\s+)?[^,.:]+[.,:]?\s*/i,
        "",
      )
      .replace(/^(and|und)\s+/i, "")
      .replace(/^(about|wegen|zu|that|dass|saying|sagen,?\s*dass)\s+/i, "")
      .replace(/^(ask(?:ing)?|frag(?:e|en)?)\s+/i, "")
      .trim();
    if (
      after.length > 3 &&
      !/^(my manager|mein(?:en)? manager)$/i.test(after) &&
      !NON_RECIPIENT_NAME.test(after.split(/\s+/)[0] ?? "")
    ) {
      intent = after.replace(/[?.!]+$/, "").trim();
    }
  }

  return { recipientHint, intent };
}

/** 3rd → 2nd person for the recipient (EN + DE verb agreement). */
function secondPersonForRecipient(text: string, langDe: boolean): string {
  let s = text;
  if (langDe) {
    s = s
      .replace(/\ber\b/gi, "du")
      .replace(/\bsie\b/gi, "du")
      .replace(/\bihn\b/gi, "dich")
      .replace(/\bihr\b/gi, "dir")
      .replace(/\bsein(?:e|en|em|er)?\b/gi, "dein")
      .replace(/\bhat\b/gi, "hast")
      .replace(/\bist\b/gi, "bist")
      .replace(/\bkann\b/gi, "kannst")
      .replace(/\bwill\b/gi, "willst")
      .replace(/\bmuss\b/gi, "musst")
      .replace(/\bsoll\b/gi, "sollst")
      .replace(/\bwird\b/gi, "wirst")
      .replace(/\bhat\b/gi, "hast");
  } else {
    s = s
      .replace(/\bhe\b/gi, "you")
      .replace(/\bshe\b/gi, "you")
      .replace(/\bhim\b/gi, "you")
      .replace(/\bhis\b/gi, "your")
      .replace(/\bher\b/gi, "your")
      .replace(/\bthey\b/gi, "you")
      .replace(/\btheir\b/gi, "your")
      .replace(/\bhas\b/gi, "have")
      .replace(/\bis\b/gi, "are")
      .replace(/\bwas\b/gi, "were")
      .replace(/\bdoes\b/gi, "do");
  }
  return s;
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

  // Statement content clause — keep as the body sentence
  if (isStatementIntent(s) || /^(i |ich )/i.test(s)) {
    const stmt = secondPersonForRecipient(s, langDe).replace(/[?.!]+$/, "");
    return `${stmt}.`;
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

/** Short noun-phrase subject — never a full clause. */
function subjectFromIntent(intent: string, langDe: boolean): string {
  let short = intent
    .replace(/^(ask(?:ing)?(?:\s+him|\s+her)?(?:\s+if|\s+whether)?\s+)/i, "")
    .replace(/^(frag(?:e|en)?(?:\s+ihn|\s+sie)?(?:\s*,?\s*ob)?\s+)/i, "")
    .replace(/^ob\s+/i, "")
    .replace(/^nach\s+/i, "")
    .replace(/^(about|wegen|zu)\s+/i, "")
    .replace(/^(if|whether)\s+/i, "")
    .replace(/^(to\s+)/i, "")
    .trim();

  // "I can't make the squad meeting on Thursday" → "Squad meeting on Thursday"
  short = short
    .replace(/^(i |we )?(can't|cannot|won't|don't|didn't)\s+(make|attend|join|come to)\s+(the\s+)?/i, "")
    .replace(/^ich\s+.+\s+nicht\s+(zum|zur|zu dem|zu der)\s+/i, "")
    .replace(/^ich\s+am\s+\w+\s+nicht\s+(zum|zur|zu dem|zu der)\s+/i, "")
    .replace(/\s+kann$/i, "")
    .trim();

  // Strip leading pronouns (never “Er die Reiseunterlagen…”)
  short = short
    .replace(/^(he|she|they|you|er|sie|du)\s+/i, "")
    .replace(/^(can|could|will|would|hat|hast|kann|kannst|könnte)\s+/i, "")
    .trim();

  // DE full clause → noun phrase (“die Reiseunterlagen hat” → “Reiseunterlagen?”)
  if (langDe) {
    short = short
      .replace(/^(der|die|das|den|dem|ein|eine|einen)\s+/i, "")
      .replace(/\s+(schon|bereits)\s+/i, " ")
      .replace(/\s+(hat|hast|ist|bist|kann|kannst|wurde|wird|wirst)\s*$/i, "")
      .trim();
    const words = short.split(/\s+/).filter(Boolean).slice(0, 4);
    short = words.join(" ");
    if (short && !/[?]$/.test(short)) short = `${short}?`;
  } else {
    // Keep a tight noun phrase (≈ 3–6 words); keep “on Thursday” etc.
    const words = short
      .replace(/^(the|a|an)\s+/i, "")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 6);
    short = words.join(" ");
    if (/\b(signed|join|available|confirm)\b/i.test(short) && !/[?]$/.test(short)) {
      short = `${short}?`;
    }
  }
  short = short.slice(0, 48).trim();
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
}): { subject: string; body: string } {
  const subject = subjectFromIntent(input.intent, input.langDe);
  if (input.baseBody?.trim()) {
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
        .replace(/\bIch wollte dich freundlich fragen, ob\b/gi, "Kurze Frage —")
        .replace(/\nKind regards,/i, "\nWarmly,")
        .replace(/\nViele Grüße,/i, "\nLiebe Grüße,");
    } else if (tone === "concise" || /\b(short|shorter|kürzer)\b/i.test(refine)) {
      body = body
        .replace(/\nI hope you are doing well!\n?/i, "\n")
        .replace(/\nIch hoffe, dir geht.?s gut!\n?/i, "\n")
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

  const polite = politeRewriteIntent(input.intent, input.langDe);
  if (input.langDe) {
    return {
      subject,
      body: `Hallo ${input.toName},\n\nIch hoffe, dir geht's gut! ${polite}\n\nViele Grüße,\n${input.signOff}`,
    };
  }
  return {
    subject,
    body: `Dear ${input.toName},\n\nI hope you are doing well! ${polite}\n\nKind regards,\n${input.signOff}`,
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
  const parsed = parseComposeSlots(userText);
  const bare = isBareComposePrompt(userText);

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
    const parsedReuse = parseComposeSlots(userText);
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
      subject: built.subject,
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
  const utteranceHint = bare ? undefined : parsed.recipientHint || args?.to;
  const utteranceIntent = bare ? undefined : parsed.intent || args?.intent;
  const utteranceCandidates = findComposeRecipients(utteranceHint, ctx);
  const utteranceResolved = utteranceCandidates[0] ?? null;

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
      question = langDe ? ASK_CONTENT_DE : ASK_CONTENT_EN;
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

  const built = buildComposeBody({
    toName: resolved.name,
    intent,
    langDe,
    signOff,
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
