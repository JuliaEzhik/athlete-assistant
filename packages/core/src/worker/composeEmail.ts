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

export function shouldContinueCompose(
  text: string,
  draft?: ComposeDraft | null,
): boolean {
  if (!draft) return false;
  if (draft.body && isDraftRefineRequest(text)) return true;
  if (draft.body && /\b(add that|füge|ergänz|deadline|frist)\b/i.test(text)) return true;
  // Filling missing slots
  if (!draft.to || !draft.intent) return text.trim().length >= 2;
  return false;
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
    if (after.length > 3) intent = after.replace(/[?.!]+$/, "").trim();
  }

  // Bare chip: no slots
  if (/^(write an email|e-?mail schreiben)$/i.test(t.trim())) {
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

export function runComposeEmail(
  userText: string,
  ctx: AssistantContext,
  args?: { to?: string; intent?: string; subject?: string; body?: string },
): AssistantTurnResult & { composeDraft?: ComposeDraft | null } {
  const langDe =
    detectReplyLang(userText) === "de" ||
    /\b(e-?mail schreiben|schreib(?:e)?|an wen|drinstehen|viele grüße)\b/i.test(userText);
  const profile = profileOf(ctx);
  const signOff = firstName(profile.name);
  const prev = (ctx.focus as { composeDraft?: ComposeDraft } | undefined)?.composeDraft;
  const parsed = parseComposeSlots(userText);

  let recipientHint = args?.to || parsed.recipientHint || prev?.recipientHint || prev?.to;
  let intent = args?.intent || parsed.intent || prev?.intent;

  // Refine existing draft
  if (prev?.body && prev.to && (isDraftRefineRequest(userText) || /\b(add that|füge|ergänz)\b/i.test(userText))) {
    const built = buildComposeBody({
      toName: prev.toName ?? firstName(prev.to),
      intent: prev.intent ?? intent ?? "follow-up",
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

  const resolved = resolveComposeRecipient(recipientHint, ctx);
  if (resolved) {
    recipientHint = resolved.email;
  }

  if (!resolved || !intent?.trim()) {
    const pending: ComposeDraft = {
      recipientHint: recipientHint || prev?.recipientHint,
      to: resolved?.email ?? prev?.to,
      toName: resolved?.name ?? prev?.toName,
      intent: intent || prev?.intent,
    };
    return {
      message: {
        role: "assistant",
        text: langDe
          ? "An wen soll die Mail, und was soll drinstehen?"
          : "Who should it go to, and what should it say?",
      },
      actionCards: [],
      toolUsed: "compose_email",
      composeDraft: pending,
      pendingClarification: {
        question: langDe
          ? "An wen soll die Mail, und was soll drinstehen?"
          : "Who should it go to, and what should it say?",
        options: [
          {
            label: langDe ? "An meinen Manager…" : "To my manager…",
            value: langDe
              ? "Schreib eine E-Mail an meinen Manager und frag, ob er schon einen Termin mit dem Sponsor vereinbart hat."
              : "send email to my manager, ask if he arranged an appointment with the sponsor",
          },
          {
            label: langDe ? "Anderer Empfänger…" : "Other recipient…",
            value: langDe ? "E-Mail schreiben" : "Write an email",
          },
        ],
        forTool: "compose_email",
        missingSlot: "to",
        utterance: userText,
      },
    };
  }

  if (!resolved) {
    return {
      message: {
        role: "assistant",
        text: langDe
          ? "An wen soll die Mail gehen? Nenn einen Namen oder eine Adresse."
          : "Who should it go to? Name a person or paste an email address.",
      },
      actionCards: [],
      toolUsed: "compose_email",
      composeDraft: { recipientHint, intent },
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
