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

function firstNameFromLocal(email: string): string {
  const local = email.split("@")[0] ?? "there";
  const part = local.split(/[._]/)[0] ?? local;
  return part.charAt(0).toUpperCase() + part.slice(1);
}

/**
 * Greeting name: prefer signature / display (“Tom”), never a domain word (“Selection”).
 * Falls back to a bare “Hi,” / “Hallo,” when only a role/domain local-part is known.
 */
function replyGreetingName(message: NormalizedMessage, body?: string): string | null {
  const blob = `${body ?? ""}\n${message.snippet ?? ""}`;
  // Signature: "Best,\nTom Berger" / "Viele Grüße\nTom"
  const sig =
    blob.match(
      /(?:^|\n)(?:best|regards|cheers|thanks|viele grüße|liebe grüße|mit freundlichen grüßen)[,!]?\s*\n+\s*([A-ZÄÖÜ][a-zäöüß]+)/i,
    )?.[1] ??
    blob.match(/\n([A-ZÄÖÜ][a-zäöüß]+)\s+[A-ZÄÖÜ][a-zäöüß]+\s*\n(?:ApexWear|Nike|Hydro|Partnerships)/i)?.[1];
  if (sig && !/^(hi|hello|dear|hallo|liebe|best|thanks)$/i.test(sig)) {
    return sig;
  }
  const providerName = message.fromName?.trim();
  if (providerName) {
    const first = providerName.replace(/["']/g, "").trim().split(/\s+/)[0];
    if (first && /^[\p{L}][\p{L}'’-]*$/u.test(first)) {
      return first.charAt(0).toLocaleUpperCase() + first.slice(1);
    }
  }
  const local = (message.from.split("@")[0] ?? "").toLowerCase();
  // Role / mailbox locals — never greet as “Hi Selection,”
  if (
    /^(selection|info|office|team|noreply|no-reply|mail|contact|partnerships|support|hello|hi)$/i.test(
      local,
    )
  ) {
    return null;
  }
  // t.berger → prefer longer given name from snippet if present
  const fromDisplay = message.from.match(/^"?([A-Za-zÄÖÜäöü][A-Za-zÄÖÜäöü.\- ]+)"?\s*</)?.[1];
  if (fromDisplay) {
    const first = fromDisplay.trim().split(/\s+/)[0]!;
    if (first.length > 1) return first.charAt(0).toUpperCase() + first.slice(1);
  }
  const part = local.split(/[._-]/)[0] ?? local;
  // Avoid greeting a person with a numeric or account-handle local part.
  if (/\d/.test(part) || !/^[a-zäöüß-]+$/i.test(part)) return null;
  if (part.length <= 1) return null; // "t" from t.berger
  return part.charAt(0).toUpperCase() + part.slice(1);
}

/** True when the user is clearly nudging an existing draft’s style/wording. */
export function isDraftRefineRequest(text?: string): boolean {
  const t = (text ?? "").toLowerCase().trim();
  if (!t) return false;
  // "Brief me for my next meeting" / "daily briefing" are not "make it brief".
  if (/\bbrief(?:ing)?\b.{0,30}\b(meeting|call|termin|day|today|morning|week)\b|\bbriefing\b|\bbrief me\b/i.test(t)) {
    return false;
  }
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
    /\b(warmer|friendlier|shorter|more formal|wärmer|freundlicher|kürzer|förmlicher)\b/i.test(t) ||
    /^(nicer|softer|warmer|wärmer|cooler|tighter|gentler|harsher|better|again|shorter|kürzer|formal|förmlicher|freundlicher|concise)\b/i.test(
      t,
    )
  );
}

/** Detect thread language from subject/body (reply should match the thread). */
export function detectThreadLang(text: string): "de" | "en" {
  const t = text.slice(0, 2000);
  const deHits = (
    t.match(
      /\b(der|die|das|und|ich|bitte|welche|was|wie|für|nicht|einen|eine|termin|frist|antwort|betreff|soll|zeig|meine|woche|danke|liegt|haben|habe|ausfüllen|fragebogen|nominierung|grüße|freundlichen)\b/gi,
    ) ?? []
  ).length;
  const enHits = (
    t.match(
      /\b(the|and|please|which|what|how|for|not|meeting|deadline|reply|subject|should|show|my|week|thanks|have|fill|questionnaire|regards)\b/gi,
    ) ?? []
  ).length;
  return deHits > enHits ? "de" : "en";
}

/** Core sentences in a draft body (excludes greeting + sign-off). */
export function draftCoreSentenceCount(body: string): number {
  const stripped = body
    .replace(/^(hi|hello|dear|hallo|liebe)[^\n]*,?\s*/i, "")
    .replace(/\n*(best|thanks|thank you|warmly|kind regards|best regards|viele grüße|liebe grüße|mit freundlichen grüßen),?\n[\s\S]*$/i, "")
    .trim();
  if (!stripped) return 0;
  const sentences = stripped
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return Math.max(1, sentences.length);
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
    /\b(formal|formally|oficial|offiziell|förmlicher|steifer|court(esy)?)\b/.test(t) ||
    /\btoo casual\b|\bless casual\b|\bmore official\b|\bmore formal\b/.test(t)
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
    /\b(friendly|friendlier|warm(er)?|wärmer|kind(er)?|soft(er)?|gentle(r)?|nice(r)?|herzlich|sympath|freundlicher)\b/.test(
      t,
    ) ||
    /\btoo (cold|harsh|blunt|sharp)\b|\bsoften\b|\blighten\b|\ba bit warmer\b/.test(t)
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
    // Prefer a single core sentence when shortening.
    const joined = lines.join(" ");
    const sentences = joined
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const core = (sentences[0] ?? lines[0] ?? stripped).trim();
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
  const threadLang = detectThreadLang(text);
  const de = threadLang === "de";
  const greetName = replyGreetingName(message, input.body);
  const hi = de
    ? greetName
      ? `Hallo ${greetName},`
      : "Hallo,"
    : greetName
      ? `Hi ${greetName},`
      : "Hi,";
  const intent = (input.intent ?? "").toLowerCase();
  const signOff = profile.name.split(" ")[0] ?? profile.name;
  const signBlock = de ? `Viele Grüße,\n${signOff}` : `Best,\n${signOff}`;
  let tone = detectDraftTone(intent);
  // Existing draft + vague refine (“softer”, “nicer please”) → polite/friendly default
  if (input.baseBody?.trim() && tone === "default" && isDraftRefineRequest(intent)) {
    tone = /\b(soft|nice|gentle|warm|wärm|kind|harsh|blunt|cold|freund)\b/i.test(intent)
      ? "friendly"
      : "natural";
  }

  let body: string;
  if (input.baseBody?.trim()) {
    body = applyTone(input.baseBody.trim(), tone === "default" ? "natural" : tone, signOff);
  } else if (looksLikePaymentOrWire(text)) {
    // Never agree to payment/wire mails or echo bank details.
    body = safeDraftBodyForPayment(
      greetName ?? firstNameFromLocal(message.from),
      profile.managerName,
      signOff,
    );
  } else if (
    /yes\/no|confirm|which works|available|verfügbar|attendance|campaign/i.test(text) ||
    intent.includes("accept")
  ) {
    if (intent.includes("declin") || /\b(can't|cannot|no thanks)\b/.test(intent)) {
      body = de
        ? `${hi}\n\nDanke für die Anfrage — aktuell passt das mit dem Trainingspensum nicht. Gerne später nochmal.\n\n${signBlock}`
        : `${hi}\n\nThanks for reaching out — I can't take this on right now with training load. Happy to revisit after the next block.\n\n${signBlock}`;
    } else if (/yes\/no|campaign|interested|slot goes/i.test(text) || intent.includes("accept")) {
      const thanks = greetName
        ? de
          ? `Danke ${greetName}`
          : `Thanks ${greetName}`
        : de
          ? "Danke"
          : "Thanks";
      body = de
        ? `${hi}\n\n${thanks} — ich bin interessiert; ${profile.managerName} bestätigt die Details bis Freitag.\n\n${signBlock}`
        : `${hi}\n\n${thanks} — I'm interested; ${profile.managerName} will confirm details by Friday.\n\n${signBlock}`;
    } else {
      body = de
        ? `${hi}\n\nDanke — das passt bei mir. Ich bestätige gleich.\n\n${signBlock}`
        : `${hi}\n\nThanks — that works on my side. I'll confirm shortly.\n\n${signBlock}`;
    }
  } else if (/interview|media|feature/i.test(text)) {
    body = de
      ? `${hi}\n\nDanke für die Anfrage. Ich hole meinen Manager (${profile.managerName}) dazu, damit wir einen Slot finden, der nicht ins Training fällt.\n\n${signBlock}`
      : `${hi}\n\nThanks for the request. I'm looping in my manager (${profile.managerName}) to find a slot that doesn't hit training.\n\n${signBlock}`;
  } else if (/contract|agreement|clause|vertrag/i.test(text)) {
    body = de
      ? `${hi}\n\nErhalten — ${profile.managerName} prüft das und meldet sich mit Anmerkungen.\n\n${signBlock}`
      : `${hi}\n\nReceived — ${profile.managerName} will review and come back with redlines.\n\n${signBlock}`;
  } else if (/lunch\?|sunday|family/i.test(text)) {
    body = de
      ? `Hallo — ja, Sonntagsmittagessen passt. Bis dann.\n\n${signOff}`
      : `Hi — yes, Sunday lunch works. See you then.\n\n${signOff}`;
  } else if (
    /priorit|apexwear|physio invoice|travel form|weekly priorities|fragebogen|nominier/i.test(text)
  ) {
    const bits: string[] = [];
    if (/apexwear/i.test(text)) bits.push(de ? "ApexWear-Antwort heute" : "ApexWear answer today");
    if (/physio|invoice|rechnung/i.test(text)) bits.push(de ? "Physio-Rechnung" : "physio invoice");
    if (/travel|reise/i.test(text)) bits.push(de ? "Reiseformular bis Mi" : "travel form by Wed");
    if (/fragebogen|nominier/i.test(text)) {
      bits.push(de ? "Nominierungsfragebogen bis Montag" : "selection questionnaire by Monday");
    }
    const listed =
      bits.length >= 2
        ? bits.join(", ").replace(/, ([^,]+)$/, de ? " und $1" : " and $1")
        : bits[0] ?? (de ? "die offenen Punkte" : "the open items");
    body = de
      ? `${hi}\n\nDanke — ich kümmere mich um: ${listed}.\n\n${signBlock}`
      : `${hi}\n\nThanks — on it: ${listed}.\n\n${signBlock}`;
  } else {
    const askLines = text
      .split(/\n+/)
      .map((l) => l.replace(/^[-•*\d.)\s]+/, "").trim())
      .filter(
        (l) =>
          l.length > 8 &&
          l.length < 120 &&
          (/[?？]$/.test(l) ||
            /\b(please|bitte|need|deadline|by |bis )\b/i.test(l) ||
            /^(confirm|send|reply|check|answer|ausfüll)/i.test(l)),
      )
      .slice(0, 3);
    if (askLines.length >= 2) {
      body = de
        ? `${hi}\n\nDanke — ich kümmere mich um: ${askLines.map((l) => l.replace(/\?$/, "")).join("; ")}.\n\n${signBlock}`
        : `${hi}\n\nThanks — on it: ${askLines.map((l) => l.replace(/\?$/, "")).join("; ")}.\n\n${signBlock}`;
    } else {
      body = de
        ? `${hi}\n\nDanke für die Nachricht — ich melde mich gleich.\n\n${signBlock}`
        : `${hi}\n\nThanks for the note — I'll come back shortly.\n\n${signBlock}`;
    }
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
