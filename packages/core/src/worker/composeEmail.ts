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
      /\b(ask|asking|frag|about|wegen|zu|ob|nach)\b/i.test(t)) ||
    /\b(email|e-?mail|mail|schreib)\s+(?:to\s+|an\s+)?(?:my\s+|mein(?:en|e|em)?\s+)?[a-zäöü][\wäöüß.\-]{1,30}\s+(about|wegen|zu)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  // DE: “schreib an meinen Manager …”, “mail an Markus …”, “schick … E-Mail an …”
  if (
    /\b(schreib(?:e)?\s+an|mail an)\b.{0,40}\b(manager|chef|markus|[a-zäöü][\wäöüß.\-]{2,})\b/i.test(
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
  if (draft.body && isDraftRefineRequest(text)) return true;
  if (draft.body && /\b(add that|füge|ergänz|deadline|frist)\b/i.test(text)) return true;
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
  `I don't have a contact called ${name} — what's his email?`;
const ASK_EMAIL_DE = (name: string) =>
  `Ich habe keinen Kontakt namens ${name} — wie lautet seine E-Mail?`;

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

export function resolveComposeRecipient(
  hint: string | undefined,
  ctx: AssistantContext,
): { email: string; name: string } | null {
  if (!hint?.trim()) return null;
  const raw = hint.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) {
    return { email: raw, name: firstName(raw.split("@")[0] ?? raw) };
  }
  const lower = raw.toLowerCase();
  const profile = profileOf(ctx);
  if (/\b(my )?manager\b|\bmein(en)? (manager|chef)\b|\bmarkus\b/i.test(lower)) {
    return { email: profile.managerEmail, name: firstName(profile.managerName) };
  }
  const people: PersonDoc[] = ctx.people?.length ? ctx.people : DEMO_PEOPLE;
  const hits = findPeople(people, raw, 3);
  if (hits[0]?.emails[0]) {
    return {
      email: hits[0].emails[0]!,
      name: firstName(hits[0].names[0] ?? hits[0].emails[0]!),
    };
  }
  return null;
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

  // "email/mail Markus about/wegen/zu <topic>"
  const aboutMatch = t.match(
    /\b(?:email|mail|e-mail|message|ping|schreib(?:e)?)\s+(?:to\s+|an\s+)?(?:my\s+|mein(?:en|e|em)?\s+)?([a-zäöü][\wäöüß.\-]{1,40})\s+(?:about|wegen|zu)\s+(.+)$/i,
  );

  // "send email to my manager, ask if…" / "Schreib eine E-Mail an meinen Manager und frag…"
  // "write to my manager asking…" / "email my manager…" / "mail Markus: …"
  const toMatch =
    aboutMatch ??
    t.match(
      /\b(?:to|an|für)\s+(?:my\s+|mein(?:en|e|em)?\s+)?([^,.]+?)(?=\s*[,.:]|\s+(?:and|und|ask|frag|to ask|ob|about|wegen|zu|asking)\b|$)/i,
    ) ??
    t.match(
      /\b(?:email|mail|e-mail|message|ping)\s+(?:to|an\s+)?(?:my\s+|mein(?:en|e|em)?\s+)?([^,.]+?)(?=\s*[,.:]|\s+(?:and|und|ask|frag|asking|about|wegen|zu)\b|$)/i,
    ) ??
    t.match(
      /\b(?:write to|schreib(?:e)?\s+an)\s+(?:my\s+|mein(?:en|e|em)?\s+)?([^,.]+?)(?=\s*[,.:]|\s+(?:and|und|ask|frag|asking|ob|about|wegen|zu)\b|$)/i,
    );

  let recipientHint = aboutMatch?.[1]?.trim() ?? toMatch?.[1]?.trim();
  if (recipientHint) {
    recipientHint = recipientHint
      .replace(/^(my|mein(?:en|e|em)?)\s+/i, "")
      .replace(/\s+(manager|chef)$/i, "manager")
      .replace(/[:]+$/g, "")
      .trim();
    if (/^manager$|^chef$/i.test(recipientHint)) recipientHint = "my manager";
  }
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
  if (aboutMatch?.[2]) {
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
        /^[\s\S]*?\b(?:to|an|write to|email|mail|e-mail|message|ping)\s+(?:to\s+|an\s+)?(?:my\s+|mein(?:en|e|em)?\s+)?[^,.:]+[.,:]?\s*/i,
        "",
      )
      .replace(/^(and|und)\s+/i, "")
      .replace(/^(about|wegen|zu)\s+/i, "")
      .trim();
    if (after.length > 3 && !/^(my manager|mein(?:en)? manager)$/i.test(after)) {
      intent = after.replace(/[?.!]+$/, "").trim();
    }
  }

  return { recipientHint, intent };
}

function politeRewriteIntent(intent: string, langDe: boolean): string {
  let s = intent.trim();
  s = s
    .replace(/^(ask(?:ing)?(?:\s+him|\s+her)?(?:\s+if|\s+whether)?\s+)/i, "")
    .replace(/^(frag(?:e|en)?(?:\s+ihn|\s+sie)?(?:\s*,?\s*ob)?\s+)/i, "")
    .replace(/^ob\s+/i, "")
    .replace(/^(to\s+)/i, "")
    .trim();
  // Recipient is the subject of the ask — swap third person → you / du
  if (langDe) {
    s = s
      .replace(/\ber\b/gi, "du")
      .replace(/\bsie\b/gi, "du")
      .replace(/\bihn\b/gi, "dich")
      .replace(/\bihr\b/gi, "dir");
    if (!/[.?!]$/.test(s)) s = `${s}?`;
    return `Ich wollte dich freundlich fragen, ob ${s.replace(/\?$/, "")}.`;
  }
  // Prefer a complete polite sentence
  if (/^(if|whether)\b/i.test(s)) {
    s = s.replace(/^(if|whether)\s+/i, "");
  }
  s = s
    .replace(/\bhe\b/gi, "you")
    .replace(/\bshe\b/gi, "you")
    .replace(/\bhim\b/gi, "you")
    .replace(/\bhis\b/gi, "your")
    .replace(/\bher\b/gi, "your")
    .replace(/\bthey\b/gi, "you")
    .replace(/\btheir\b/gi, "your");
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
    .replace(/^(if|whether)\s+/i, "")
    .replace(/^(he|she|they|you|er|sie)\s+(can|could|will|would|hat|kann|könnte)\s+/i, "")
    .trim();

  // DE full clause → noun phrase (“Der Vertrag schon unterschrieben ist” → “Vertrag unterschrieben?”)
  if (langDe) {
    short = short
      .replace(/^(der|die|das|den|dem|ein|eine|einen)\s+/i, "")
      .replace(/\s+(schon|bereits)\s+/i, " ")
      .replace(/\s+ist\s*$/i, "")
      .replace(/\s+wurde\s*$/i, "")
      .trim();
    const words = short.split(/\s+/).filter(Boolean).slice(0, 4);
    short = words.join(" ");
    if (short && !/[?]$/.test(short)) short = `${short}?`;
  } else {
    // Keep a tight noun phrase (≈ 3–6 words)
    const words = short
      .replace(/\b(the|a|an)\b/gi, "")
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
    const tone = detectDraftTone(input.refineIntent);
    const add = input.refineIntent?.match(
      /\b(?:add that|füge hinzu|ergänze|mention)\s+(.+)$/i,
    )?.[1];
    if (add) {
      const line = input.langDe
        ? `Außerdem: ${add.replace(/[?.!]+$/, "")}.`
        : `Also: ${add.replace(/[?.!]+$/, "")}.`;
      body = body.replace(/(\n(?:Kind regards|Viele Grüße),)/i, `\n${line}\n$1`);
    } else if (tone === "concise" || /\b(short|shorter|kürzer)\b/i.test(input.refineIntent ?? "")) {
      body = body
        .replace(/\nI hope you are doing well!\n?/i, "\n")
        .replace(/\nIch hoffe, dir geht.?s gut!\n?/i, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .replace(/(\n\n)\s+/g, "$1")
        .trim();
    } else if (tone === "formal" || /\bformal\b/i.test(input.refineIntent ?? "")) {
      body = body
        .replace(/^Dear /i, "Dear ")
        .replace(/^Hallo /i, "Sehr geehrte/r ");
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

function composeAskChips(langDe: boolean) {
  return [
    {
      label: langDe ? "An meinen Manager…" : "To my manager…",
      // Partial only — never a canned full email request.
      value: langDe ? "an meinen Manager" : "to my manager",
    },
    {
      label: langDe ? "Abbrechen" : "Cancel",
      value: langDe ? "abbrechen" : "cancel",
    },
  ];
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
  if (
    !bare &&
    !wantsComposeEmail(userText) &&
    prev?.body &&
    prev.to &&
    (isDraftRefineRequest(userText) || /\b(add that|füge|ergänz)\b/i.test(userText))
  ) {
    const built = buildComposeBody({
      toName: prev.toName ?? firstName(prev.to),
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
  const utteranceResolved = resolveComposeRecipient(utteranceHint, ctx);

  const hadPendingAsk = Boolean(openPrev) && !openPrev?.body;
  const utteranceGaveNothing = !utteranceResolved && !utteranceIntent?.trim();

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
    return {
      message: {
        role: "assistant",
        text: recovery,
        clarifyOptions: composeAskChips(langDe),
      },
      actionCards: [],
      toolUsed: "compose_email",
      composeDraft: pending,
      pendingClarification: {
        question: recovery,
        options: composeAskChips(langDe),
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

  let resolved = resolveComposeRecipient(recipientHint, ctx) ?? utteranceResolved;
  // Bare email address while pending unknown recipient → finish
  const emailOnly = userText.trim().match(/^([^\s@]+@[^\s@]+\.[^\s@]+)$/);
  if (!resolved && emailOnly && openPrev && !openPrev.to && (openPrev.intent || intent)) {
    resolved = {
      email: emailOnly[1]!,
      name: firstName(emailOnly[1]!.split("@")[0] ?? emailOnly[1]!),
    };
    recipientHint = resolved.email;
    intent = intent || openPrev.intent;
  }
  if (resolved) {
    recipientHint = resolved.email;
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
      !/\b(my manager|manager|chef)\b/i.test(recipientHint)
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
    return {
      message: {
        role: "assistant",
        text: question,
        clarifyOptions: composeAskChips(langDe),
      },
      actionCards: [],
      toolUsed: "compose_email",
      composeDraft: pending,
      pendingClarification: {
        question,
        options: composeAskChips(langDe),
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
