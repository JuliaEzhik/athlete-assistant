import type { DraftDoc } from "../model.ts";
import type { NormalizedMessage } from "../schemas.ts";
import { DEFAULT_ATHLETE_PROFILE, type AthleteProfile } from "./profile.ts";
import { looksLikePaymentOrWire, safeDraftBodyForPayment } from "./trackReply.ts";

export type DraftTone =
  | "default"
  | "formal"
  | "friendly"
  | "concise"
  | "professional"
  | "casual_polite"
  | "polite"
  | "persuasive"
  | "natural";

export interface DraftReplyInput {
  message: NormalizedMessage;
  body?: string;
  profile?: AthleteProfile;
  /** Free-text ask — tone is inferred, not matched to fixed phrases. */
  intent?: string;
  /** Previous draft body to refine (tone / rewrite) while keeping meaning. */
  baseBody?: string;
}

function firstName(email: string): string {
  const local = email.split("@")[0] ?? "there";
  const part = local.split(/[._]/)[0] ?? local;
  return part.charAt(0).toUpperCase() + part.slice(1);
}

/** True when the user is clearly nudging an existing draft’s style/wording. */
export function isDraftRefineRequest(text?: string): boolean {
  const t = (text ?? "").toLowerCase().trim();
  if (!t) return false;
  if (detectDraftTone(t) !== "default") return true;
  // New-compose chip / typist must not look like a draft refine.
  if (
    /^(write an email|send an? e-?mails?|e-?mail schreiben|schreib(?:e)? (eine? )?e-?mails?)$/i.test(
      t,
    ) ||
    /\b(write|send|compose|schreib(?:e)?)\b.{0,20}\b(an? )?(e-?mail|mail)\b/i.test(t)
  ) {
    return false;
  }
  return (
    /\b(make (it|this|the draft)|rewrite|rephrase|reword|adjust|tweak|change|soften|harden|tone|wording|sound|sounds|feels|feeling|too (blunt|harsh|cold|stiff|long|short|formal|casual|soft)|a bit |bit more|bit less|can you|could you|please)\b/i.test(
      t,
    ) ||
    /^(nicer|softer|warmer|cooler|tighter|gentler|harsher|better|again)\b/i.test(t) ||
    (t.length <= 48 &&
      !/\?$/.test(t) &&
      !/\b(what|who|when|where|why|how|remind|track|meeting|calendar|conflict|email|mail)\b/i.test(
        t,
      ))
  );
}

/**
 * Infer tone from natural phrasing — people rarely repeat a canned line.
 * Order matters: more specific cues win.
 */
export function detectDraftTone(intent?: string): DraftTone {
  const t = (intent ?? "").toLowerCase().trim();
  if (!t) return "default";

  if (
    /\b(short|shorter|concise|brief|tighter|trim|cut (it )?down|tl;?dr|weniger|kürzer)\b/.test(t) ||
    /\btoo long\b|\blength\b/.test(t)
  ) {
    return "concise";
  }

  if (
    /\b(formal|formally|oficial|offiziell|steifer|steifer|court(esy)?)\b/.test(t) ||
    /\btoo casual\b|\bless casual\b|\bmore official\b/.test(t)
  ) {
    return "formal";
  }

  if (
    /\b(professional|business(-| )like|corporate|clean(er)?)\b/.test(t) ||
    /\btoo sloppy\b/.test(t)
  ) {
    return "professional";
  }

  if (
    /\b(polit(e|ely)|courteous|respectful|höflich|anständ)\b/.test(t) &&
    !/\bless formal\b/.test(t)
  ) {
    return "polite";
  }

  if (
    /\b(friendly|friendlier|warm(er)?|kind(er)?|soft(er)?|gentle(r)?|nice(r)?|herzlich|sympath)\b/.test(
      t,
    ) ||
    /\btoo (cold|harsh|blunt|sharp)\b|\bsoften\b|\blighten\b/.test(t)
  ) {
    return "friendly";
  }

  if (
    /\b(less formal|casual|relaxed|chill|locker)\b/.test(t) ||
    /\btoo stiff\b|\btoo formal\b/.test(t)
  ) {
    return "casual_polite";
  }

  if (
    /\b(confident|persuasive|assertive|stronger|convinc|push(y|ier)?|verkauf)\b/.test(t) ||
    /\bmore punch\b|\bsell it\b/.test(t)
  ) {
    return "persuasive";
  }

  if (
    /\b(natural|human|conversational|authentic|less robotic|weniger robot|klingt (komisch|steif))\b/.test(
      t,
    ) ||
    /\brewrite\b|\brephrase\b|\breword\b|\bsay it (differently|another way)\b/.test(t)
  ) {
    return "natural";
  }

  return "default";
}

export function describeDraftTone(tone: DraftTone): string {
  switch (tone) {
    case "formal":
      return "more formal";
    case "friendly":
      return "warmer";
    case "concise":
      return "shorter";
    case "professional":
      return "more professional";
    case "polite":
      return "more polite";
    case "casual_polite":
      return "more casual";
    case "persuasive":
      return "more confident";
    case "natural":
      return "more natural";
    default:
      return "adjusted";
  }
}

function applyTone(body: string, tone: DraftTone, signOff: string): string {
  if (tone === "default") return body;

  const stripped = body
    .replace(/\n*Best,?\n[\s\S]*$/i, "")
    .replace(/\n*Thanks,?\n[\s\S]*$/i, "")
    .replace(/\n*Warmly,?\n[\s\S]*$/i, "")
    .replace(/\n*Kind regards,?\n[\s\S]*$/i, "")
    .replace(/\n*Best regards,?\n[\s\S]*$/i, "")
    .trim();

  if (tone === "concise") {
    const lines = stripped
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const core = lines.slice(0, 3).join("\n");
    return `${core}\n\nBest,\n${signOff}`;
  }

  if (tone === "formal") {
    return stripped
      .replace(/^Hi\b/i, "Dear")
      .replace(/^Hello\b/i, "Dear")
      .replace(/\bThanks —/gi, "Thank you —")
      .replace(/\bThanks for\b/gi, "Thank you for")
      .replace(/\bI'll\b/g, "I will")
      .replace(/\bcan't\b/gi, "cannot")
      .concat(`\n\nKind regards,\n${signOff}`);
  }

  if (tone === "friendly") {
    const warm = stripped
      .replace(/^Dear\b/i, "Hi")
      .replace(/\bThank you for\b/gi, "Thanks so much for")
      .replace(/\bI will\b/g, "I'll");
    return `${warm}\n\nWarmly,\n${signOff}`;
  }

  if (tone === "professional") {
    return stripped
      .replace(/^Hi\b/i, "Hello")
      .replace(/\bThanks —/gi, "Thank you —")
      .concat(`\n\nBest regards,\n${signOff}`);
  }

  if (tone === "polite") {
    const polite = stripped
      .replace(/^Hi\b/i, "Hello")
      .replace(/\bThanks —/gi, "Thank you —")
      .replace(/\bThanks for\b/gi, "Thank you for")
      .replace(/\bGot it —/gi, "Thank you — noted.")
      .replace(/\bI'll come back shortly\b/gi, "I’ll follow up shortly with a proper reply");
    return `${polite}\n\nKind regards,\n${signOff}`;
  }

  if (tone === "casual_polite") {
    const casual = stripped
      .replace(/^Dear\b/i, "Hi")
      .replace(/^Hello\b/i, "Hi")
      .replace(/\bKind regards\b/gi, "Thanks");
    return `${casual}\n\nThanks,\n${signOff}`;
  }

  if (tone === "persuasive") {
    const boost = /come back|revert|loop/i.test(stripped)
      ? stripped
      : `${stripped}\n\nIf helpful, I'm happy to lock this in this week.`;
    return `${boost}\n\nBest,\n${signOff}`;
  }

  const natural = stripped
    .replace(/\bI am looping in\b/gi, "I'm looping in")
    .replace(
      /\bPlease send the final details and I will confirm\b/gi,
      "Send over the final details and I'll confirm",
    )
    .replace(/\bReceived —/gi, "Got it —");
  return `${natural}\n\nBest,\n${signOff}`;
}

/**
 * Deterministic draft reply (LOCAL). Cloud polish can replace body later.
 * Always proposed — send only via approval gate → actions.execute.
 */
export function draftReply(input: DraftReplyInput): DraftDoc {
  const profile = input.profile ?? DEFAULT_ATHLETE_PROFILE;
  const message = input.message;
  const text = `${message.subject}\n${message.snippet}\n${input.body ?? ""}`;
  const who = firstName(message.from);
  const intent = (input.intent ?? "").toLowerCase();
  const signOff = profile.name.split(" ")[0] ?? profile.name;
  let tone = detectDraftTone(intent);
  // Existing draft + vague refine (“softer”, “nicer please”) → polite/friendly default
  if (input.baseBody?.trim() && tone === "default" && isDraftRefineRequest(intent)) {
    tone = /\b(soft|nice|gentle|warm|kind|harsh|blunt|cold)\b/.test(intent)
      ? "friendly"
      : "natural";
  }

  let body: string;
  if (input.baseBody?.trim()) {
    body = applyTone(input.baseBody.trim(), tone === "default" ? "natural" : tone, signOff);
  } else if (looksLikePaymentOrWire(text)) {
    // Never agree to payment/wire mails or echo bank details.
    body = safeDraftBodyForPayment(who, profile.managerName, signOff);
  } else if (
    /yes\/no|confirm|which works|available|verfügbar|attendance/i.test(text) ||
    intent.includes("accept")
  ) {
    if (intent.includes("declin") || /\b(can't|cannot|no thanks)\b/.test(intent)) {
      body = `Hi ${who},\n\nThanks for reaching out — I can't take this on right now with training load. Happy to revisit after the next block.\n\nBest,\n${signOff}`;
    } else {
      body = `Hi ${who},\n\nThanks — that works on my side. Please send the final details and I'll confirm.\n\nBest,\n${signOff}`;
    }
  } else if (/interview|media|feature/i.test(text)) {
    body = `Hi ${who},\n\nThanks for the request. I'm looping in my manager (${profile.managerName}) to find a slot that doesn't hit training.\n\nBest,\n${signOff}`;
  } else if (/contract|agreement|clause/i.test(text)) {
    body = `Hi ${who},\n\nReceived — ${profile.managerName} will review and come back with redlines.\n\nBest,\n${signOff}`;
  } else if (/lunch\?|sunday|family/i.test(text)) {
    body = `Hi — yes, Sunday lunch works. See you then.\n\n${signOff}`;
  } else {
    body = `Hi ${who},\n\nThanks for the note — I'll come back shortly.\n\nBest,\n${signOff}`;
  }

  if (!input.baseBody?.trim() && tone !== "default") {
    body = applyTone(body, tone, signOff);
  }

  return {
    messageId: message.sourceMessageId,
    threadId: message.threadId,
    body,
    tone: profile.tone,
    status: "proposed",
    sources: [message.sourceMessageId],
  };
}
