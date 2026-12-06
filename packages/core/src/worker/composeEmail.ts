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

/** Chip / typist: new compose, not a reply to a thread. */
export function wantsComposeEmail(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t) return false;
  // Explicit reply / thread draft stays draft_reply
  if (
    /\b(reply|respond|antwort|antworte)\b/i.test(t) ||
    /\b(draft|write).{0,40}\b(reply|antwort)\b/i.test(t) ||
    /\b(draft of|write draft|a draft)\b/i.test(t) ||
    /\b(to this email|to that email|auf diese mail|auf diese e-?mail)\b/i.test(t)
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
  if (isOtherDomainIntent(text)) return false;
  if (isComposeCancel(text)) return true;
  if (draft.body && isDraftRefineRequest(text) && !wantsComposeEmail(text)) return true;
  if (draft.body && /\b(add that|füge|ergänz|deadline|frist)\b/i.test(text)) return true;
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

  // "send email to my manager, ask if…" / "Schreib eine E-Mail an meinen Manager und frag…"
  const toMatch =
    t.match(
      /\b(?:to|an|für)\s+(?:my\s+|mein(?:en|e|em)?\s+)?([^,.]+?)(?=\s*[,.]|\s+(?:and|und|ask|frag|to ask|ob|about|wegen)\b|$)/i,
    ) ??
    t.match(
      /\b(?:email|mail|e-mail)\s+(?:to|an)\s+(?:my\s+|mein(?:en|e|em)?\s+)?([^,.]+?)(?=\s*[,.]|\s+(?:and|und|ask|frag)\b|$)/i,
    );

  let recipientHint = toMatch?.[1]?.trim();
  if (recipientHint) {
    recipientHint = recipientHint
      .replace(/^(my|mein(?:en|e|em)?)\s+/i, "")
      .replace(/\s+(manager|chef)$/i, "manager")
      .trim();
    if (/^manager$|^chef$/i.test(recipientHint)) recipientHint = "my manager";
  }
  if (!recipientHint && /\b(my manager|mein(?:en)? manager|mein chef)\b/i.test(lower)) {
    recipientHint = "my manager";
  }
  // Bare “my manager” / “Markus” as the whole utterance
  if (
    !recipientHint &&
    /^(my manager|mein(?:en)? manager|mein chef|markus(?: weber)?)$/i.test(t.trim())
  ) {
    recipientHint = "my manager";
  }

  let intent: string | undefined;
  const askMatch = t.match(
    /\b(?:ask(?:ing)?(?:\s+him|\s+her)?(?:\s+if|\s+whether)?|frag(?:e|en)?(?:\s+ihn|\s+sie)?(?:\s*,?\s*ob)?|ob)\s+(.+)$/i,
  );
  if (askMatch?.[1]) {
    intent = askMatch[1].replace(/[?.!]+$/, "").trim();
  } else if (recipientHint) {
    const after = t
      .replace(/^[\s\S]*?\b(?:to|an)\s+(?:my\s+|mein(?:en|e|em)?\s+)?[^,.]+[.,]?\s*/i, "")
      .replace(/^(and|und)\s+/i, "")
      .trim();
    if (after.length > 3 && !/^(my manager|mein(?:en)? manager)$/i.test(after)) {
      intent = after.replace(/[?.!]+$/, "").trim();
    }
  }

  // Bare chip / typist: no slots
  if (
    /^(write an email|send an? e-?mails?|e-?mail schreiben|schreib(?:e)? (eine? )?e-?mails?|compose (an? )?e-?mails?)$/i.test(
      t.trim(),
    )
  ) {
    return {};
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
  // "he arranged an appointment with the sponsor"
  if (langDe) {
    if (!/[.?!]$/.test(s)) s = `${s}?`;
    return `Ich wollte dich freundlich fragen, ob ${s.replace(/\?$/, "")}.`;
  }
  // Prefer a complete polite sentence
  if (/^(if|whether)\b/i.test(s)) {
    s = s.replace(/^(if|whether)\s+/i, "");
  }
  if (/^(he|she|they|you)\b/i.test(s)) {
    return `I wanted to kindly check whether ${s.replace(/[?.!]+$/, "")}.`;
  }
  if (!/^(i |could |would |please )/i.test(s)) {
    return `I wanted to kindly check whether ${s.replace(/[?.!]+$/, "")}.`;
  }
  return s.replace(/[?.!]+$/, "") + ".";
}

function subjectFromIntent(intent: string, langDe: boolean): string {
  const lower = intent.toLowerCase();
  if (/sponsor|apex/i.test(lower)) {
    return langDe ? "Termin mit dem Sponsor" : "Appointment with the sponsor";
  }
  if (/deadline|frist/i.test(lower)) {
    return langDe ? "Frist" : "Deadline";
  }
  const short = intent.replace(/^(ask|frag|ob)\s+/i, "").slice(0, 48).trim();
  return short ? short.charAt(0).toUpperCase() + short.slice(1) : langDe ? "Kurze Frage" : "Quick question";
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
        .replace(/\nIch hoffe, dir geht.?s gut!\n?/i, "\n");
    } else if (tone === "formal" || /\bformal\b/i.test(input.refineIntent ?? "")) {
      body = body
        .replace(/^Dear /i, "Dear ")
        .replace(/^Hallo /i, "Sehr geehrte/r ");
    }
    return { subject, body };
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
      value: langDe
        ? "Schreib eine E-Mail an meinen Manager und frag, ob er schon einen Termin mit dem Sponsor vereinbart hat."
        : "send email to my manager, ask if he arranged an appointment with the sponsor",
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
): AssistantTurnResult & { composeDraft?: ComposeDraft | null } {
  const focus = ctx.focus as
    | { composeDraft?: ComposeDraft; lastClarifyQuestion?: string }
    | undefined;
  const prev = focus?.composeDraft;
  const lastAsk = focus?.lastClarifyQuestion ?? "";
  const langDe =
    detectReplyLang(userText) === "de" ||
    /\b(e-?mail schreiben|schreib(?:e)?|an wen|drinstehen|viele grüße|abbrechen|verstanden)\b/i.test(
      userText,
    ) ||
    /an wen|drinstehen|möchtest du eine e-mail/i.test(lastAsk);

  const profile = profileOf(ctx);
  const signOff = firstName(profile.name);
  const parsed = parseComposeSlots(userText);
  const bare = isBareComposePrompt(userText);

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

  // Refine existing unsent draft only — never for a bare “Write an email”.
  if (
    !bare &&
    prev?.body &&
    prev.to &&
    !wantsComposeEmail(userText) &&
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

  // Slots from this utterance (and args); bare chip starts empty.
  const utteranceHint = bare ? undefined : parsed.recipientHint || args?.to;
  const utteranceIntent = bare ? undefined : parsed.intent || args?.intent;
  const utteranceResolved = resolveComposeRecipient(utteranceHint, ctx);

  const hadPendingAsk = Boolean(prev) && !prev?.body;
  const utteranceGaveNothing = !utteranceResolved && !utteranceIntent?.trim();

  // Unclear fill while compose is pending — never repeat the same who/what line.
  if (hadPendingAsk && !bare && utteranceGaveNothing) {
    const recovery = pickNonRepeatingAsk(
      langDe ? RECOVERY_DE : RECOVERY_EN,
      lastAsk,
      langDe,
    );
    const pending: ComposeDraft = {
      recipientHint: prev?.recipientHint,
      to: prev?.to,
      toName: prev?.toName,
      intent: prev?.intent,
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

  // Merge: utterance wins, then keep prior partial slots (not on bare restart).
  let recipientHint = bare
    ? undefined
    : utteranceHint || prev?.recipientHint || prev?.to;
  let intent = bare ? undefined : utteranceIntent || prev?.intent;

  let resolved = resolveComposeRecipient(recipientHint, ctx) ?? utteranceResolved;
  if (resolved) {
    recipientHint = resolved.email;
  }

  if (!resolved || !intent?.trim()) {
    // Partial: have who → ask only what; have what → ask only who; else full who+what.
    let question: string;
    let missingSlot: string;
    if (resolved && !intent?.trim()) {
      question = langDe ? ASK_CONTENT_DE : ASK_CONTENT_EN;
      missingSlot = "intent";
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
  const draft: ComposeDraft = {
    to: resolved.email,
    toName: resolved.name,
    subject: args?.subject || built.subject,
    body: args?.body || built.body,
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
