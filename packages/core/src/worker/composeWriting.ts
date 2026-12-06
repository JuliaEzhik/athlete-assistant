/**
 * Gemini email compose polish + validation.
 * Online: optional IntentLlm.compose → validate → replace card subject/body.
 * Offline / failure: keep deterministic rewriteComposeEmail draft.
 */

import { z } from "zod";
import type { AssistantContext, AssistantTurnResult } from "./assistantTypes.ts";
import type { IntentLlm } from "./tools/intentRouter.ts";
import { composeRegisterFor, type ComposeRecipientHit } from "./composeEmail.ts";
import { detectReplyLang } from "./formatSections.ts";
import type { AgentTraceStep } from "../agents/types.ts";

/** Minimal shape so we don't import orchestrator (cycle). */
export type ComposePolishable = AssistantTurnResult & {
  viaAgent?: string;
  composeDraft?: AssistantTurnResult["composeDraft"];
  routeTrace?: AgentTraceStep[];
};

export const ComposeWrittenSchema = z.object({
  subject: z.string().min(1).max(120),
  greeting: z.string().min(1).max(80),
  body: z.string().min(1).max(4000),
  closing: z.string().min(1).max(80),
  language: z.enum(["en", "de"]),
});

export type ComposeWritten = z.infer<typeof ComposeWrittenSchema>;

/** Firebase / Gemini responseSchema (built directly — do not flatten via jsonSchemaToFirebaseSchema). */
export const COMPOSE_WRITTEN_JSON_SCHEMA = {
  type: "OBJECT" as const,
  properties: {
    subject: { type: "STRING" as const },
    greeting: { type: "STRING" as const },
    body: {
      type: "STRING" as const,
      description: "2-4 sentences, no greeting, no closing",
    },
    closing: { type: "STRING" as const },
    language: { type: "STRING" as const, enum: ["en", "de"] },
  },
  required: ["subject", "greeting", "body", "closing", "language"] as const,
};

const COMMAND_ECHO =
  /\b(write|send|draft|compose|email|mail|ask|tell|let know|schreib(?:e|en)?|frag(?:e|en)?|sag(?:e|en)?|schick(?:e|en)?)\s+(an?|to|him|her|ihn|ihr)\b/i;
const COMMAND_IF =
  /\b(write|ask|tell|schreib(?:e|en)?|frag(?:e|en)?)\s+(if|whether|ob|that|dass)\b/i;
const THIRD_PERSON =
  /\b(he|she|him|his|her|er|ihn|ihm)\b/i;
const MY_MANAGER = /\b(my manager|mein(?:en|em|e)? manager)\b/i;
const TEMPLATE_LEAK = /\babout\s+(write|ask|tell|schreib|frag|sag)\b/i;
const LOWER_NAMES = /\b(anna|markus|pia|tom|apexwear)\b/;
const TRAIL_PREP = /\b(on|am|at|um|für|for|to|with|mit|about|wegen)\??\s*$/i;

const KNOWN_PROPER = [
  "Anna",
  "Markus",
  "Pia",
  "Tom",
  "ApexWear",
  "HydroFuel",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
];

export function extractProperNouns(text: string): string[] {
  const found = new Set<string>();
  for (const name of KNOWN_PROPER) {
    if (new RegExp(`\\b${name}\\b`, "i").test(text)) found.add(name);
  }
  const caps = text.match(/\b[A-ZÄÖÜ][a-zäöüß]{2,}\b/g) ?? [];
  for (const c of caps) {
    if (!/^(Dear|Hi|Hallo|I|Ich|The|A|An|Der|Die|Das)$/i.test(c)) found.add(c);
  }
  const weeks = text.match(
    /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/gi,
  );
  for (const w of weeks ?? []) {
    found.add(w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  }
  const nums = text.match(/\b\d{1,2}(?::\d{2})?\b/g);
  for (const n of nums ?? []) found.add(n);
  return [...found];
}

export type ValidateEmailBodyInput = {
  subject: string;
  body: string; // full email or body-only
  language: "en" | "de";
  utterance: string;
  recipientName: string;
};

export type ValidateEmailBodyResult =
  | { ok: true }
  | { ok: false; reason: string };

export function validateEmailBody(input: ValidateEmailBodyInput): ValidateEmailBodyResult {
  const { subject, body, language, utterance, recipientName } = input;
  const blob = `${subject}\n${body}`;

  if (COMMAND_ECHO.test(body) || COMMAND_IF.test(body)) {
    return { ok: false, reason: "command_echo" };
  }
  if (THIRD_PERSON.test(body) || MY_MANAGER.test(body)) {
    return { ok: false, reason: "third_person" };
  }
  if (TEMPLATE_LEAK.test(body)) {
    return { ok: false, reason: "template_leak" };
  }
  if (LOWER_NAMES.test(body)) {
    return { ok: false, reason: "lowercase_name" };
  }

  const sentences = body
    .split(/[.!?]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 8);
  if (sentences.length < 1 || sentences.length > 8) {
    return { ok: false, reason: "sentence_count" };
  }

  const keys = extractProperNouns(utterance).filter(
    (k) =>
      !new RegExp(`\\b${k}\\b`, "i").test(recipientName) &&
      !/^(Write|Send|Email|Ask|Tell|Schreib|Frag|Sag)$/i.test(k),
  );
  for (const key of keys.slice(0, 6)) {
    if (!new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(blob)) {
      // Digits and weekdays must survive; soft names optional if many keys
      if (/^\d/.test(key) || /day|tag$/i.test(key) || keys.length <= 2) {
        return { ok: false, reason: `missing_key:${key}` };
      }
    }
  }

  const langDe = /[äöüß]|\b(ich|und|dass|ob|bitte|grüße)\b/i.test(body);
  if (language === "de" && !langDe && body.length > 40) {
    return { ok: false, reason: "wrong_language" };
  }
  if (language === "en" && langDe && /[äöüß]/.test(body)) {
    return { ok: false, reason: "wrong_language" };
  }

  const words = subject.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 8) {
    return { ok: false, reason: "subject_length" };
  }
  if (TRAIL_PREP.test(subject) || /on\?\s*$/i.test(subject)) {
    return { ok: false, reason: "subject_trail_prep" };
  }

  return { ok: true };
}

export function buildComposeWritingSystemPrompt(opts: {
  senderName: string;
  senderFirst: string;
  recipientName: string;
  recipientRole: string;
  recipientOrg: string;
  register: string;
  language: "en" | "de";
  styleLines?: string;
  utterance: string;
}): string {
  const style = opts.styleLines?.trim()
    ? `Her writing style:\n${opts.styleLines.trim()}`
    : "";
  return `You write one short email for ${opts.senderName} (an athlete) to ${opts.recipientName}.
You are not chatting with ${opts.senderName}: you output only the email as JSON.

Recipient: ${opts.recipientName} — ${opts.recipientRole}${opts.recipientOrg}. Register: ${opts.register}
Language: ${opts.language} (en|de). Write the whole email in this language.
${style}

What she asked for (her exact words, may be messy or a command): """${opts.utterance}"""

Rules
1. Speak TO the recipient in the second person. Never refer to them as he/she/him/her/er/sie/ihn, and never write "my manager".
   "ask him if he spoke with Anna" → "I was wondering whether you've already had a chance to speak with Anna?"
   "ask him to send me X" → "Could you please send me X?"   "tell him that I …" → "I wanted to let you know that I …"
   DE: "frag ihn, ob er schon … hat" → "Hast du schon … ?"  /  "sag ihm, dass …" → "Ich wollte dir kurz Bescheid geben, dass …"
2. Never echo her command words (write, send, email, mail, draft, ask, tell, let know, schreib, frag, sag, schick) as part of the message text.
3. Be polite and natural, 2–4 sentences total (greeting and closing excluded). One ask or one piece of information; add at most one short courtesy line.
4. Use only facts in her message and the context. Do not invent dates, prices, names, promises or reasons.
5. Fix capitalisation of names, brands, weekdays (anna → Anna, apexwear → ApexWear).
6. Subject: ≤6 words, a noun phrase or short question, no trailing preposition, no "?" truncation, same language, never starts with a verb in the imperative.
7. Greeting: "Dear {{first}}," / "Hi {{first}}," / DE "Hallo {{first}}," / "Guten Tag {{first}},". Closing: EN "Kind regards," (or "Best,") / DE "Viele Grüße," (or "Mit freundlichen Grüßen,"). Sign with ${opts.senderFirst}.
Return JSON only.`;
}

export function assembleComposeBody(
  written: ComposeWritten,
  senderFirst: string,
): string {
  const g = written.greeting.trim().replace(/,?\s*$/, ",");
  const c = written.closing.trim().replace(/,?\s*$/, ",");
  const body = written.body.trim();
  return `${g}\n\n${body}\n\n${c}\n${senderFirst}`;
}

function isFreshComposeCard(result: ComposePolishable): boolean {
  const card = result.actionCards?.find((c) => c.type === "send_email");
  if (!card || card.status === "done" || card.status === "rejected") return false;
  // Refine keeps an existing base body path — skip polish when clearly a tone refine only
  return true;
}

function isComposeRefineOnly(text: string): boolean {
  return /^(shorter|kürzer|warmer|friendlier|freundlicher|more formal|förmlicher|less formal|auf deutsch bitte|in english)\s*[!.]?$/i.test(
    text.trim(),
  );
}

export type PolishComposeOpts = {
  llm?: IntentLlm | null;
  text: string;
  ctx: AssistantContext;
  senderFirst?: string;
  senderName?: string;
  timeoutMs?: number;
};

/**
 * After a fresh compose card: optionally ask Gemini to rewrite subject/body.
 * On any failure keeps the deterministic draft. Mutates nothing; returns a new result.
 */
export async function polishComposeDraft<T extends ComposePolishable>(
  result: T,
  opts: PolishComposeOpts,
): Promise<T> {
  if (!isFreshComposeCard(result)) return result;
  if (result.toolUsed !== "compose_email" && result.viaAgent !== "mail") return result;

  const cardIdx = result.actionCards.findIndex((c) => c.type === "send_email");
  if (cardIdx < 0) return result;
  const card = result.actionCards[cardIdx]!;
  const payload = { ...(card.payload as { to?: string; subject?: string; body?: string }) };
  if (!payload.to || !payload.body) return result;

  const llm = opts.llm;
  if (!llm?.compose) {
    return tagComposeSource(result, "rules_compose");
  }

  // Short refine chips: only call compose when the method exists AND instruction is contentful
  if (isComposeRefineOnly(opts.text) && !/\b(add that|füge|mention|deutsch|english)\b/i.test(opts.text)) {
    // Still allow model refine if previousBody provided — optional
  }

  const langDe = detectReplyLang(opts.text) === "de";
  const toEmail = String(payload.to);
  const people = opts.ctx.people ?? [];
  const hitDoc = people.find((p) => p.emails.some((e) => e.toLowerCase() === toEmail.toLowerCase()));
  const hit: ComposeRecipientHit = {
    email: toEmail,
    name: hitDoc?.names[0] ?? toEmail.split("@")[0] ?? "there",
    formality: hitDoc?.formality,
    role: hitDoc?.role,
    fullName: hitDoc?.names.find((n) => n.includes(" ")) ?? hitDoc?.names[0],
  };
  const reg = composeRegisterFor(hit, langDe);
  const senderFirst = opts.senderFirst ?? "Ava";
  const senderName = opts.senderName ?? "Ava Lindgren";
  const registerLine =
    langDe
      ? reg.formality === "sie"
        ? "Sie (formal)"
        : "du (informal)"
      : reg.register === "dear"
        ? "Dear X for manager/sponsor"
        : "Hi X for physio/friends";

  const systemPrompt = buildComposeWritingSystemPrompt({
    senderName,
    senderFirst,
    recipientName: reg.recipientName,
    recipientRole: hit.role ? `${hit.role}` : "contact",
    recipientOrg: "",
    register: registerLine,
    language: langDe ? "de" : "en",
    utterance: opts.text,
  });

  const userPrompt = [
    `Write the email JSON now.`,
    opts.text.trim().length < 40 && payload.body
      ? `Previous draft body (refine if relevant):\n${payload.body}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const timeoutMs = opts.timeoutMs ?? 4000;
  let written: ComposeWritten | null = null;
  try {
    const decision = await Promise.race([
      llm.compose!({ systemPrompt, userPrompt }),
      new Promise<{ kind: "failed"; error: string }>((resolve) =>
        setTimeout(() => resolve({ kind: "failed", error: "compose_timeout" }), timeoutMs),
      ),
    ]);
    if (decision.kind === "json") {
      const parsed = ComposeWrittenSchema.safeParse(decision.json);
      if (parsed.success) written = parsed.data;
    }
  } catch {
    written = null;
  }

  if (!written) {
    return tagComposeSource(result, "rules_compose");
  }

  const fullBody = assembleComposeBody(written, senderFirst);
  const validation = validateEmailBody({
    subject: written.subject,
    body: fullBody,
    language: written.language,
    utterance: opts.text,
    recipientName: reg.recipientName,
  });
  if (!validation.ok) {
    return tagComposeSource(result, "rules_compose");
  }

  const nextCards = [...result.actionCards];
  nextCards[cardIdx] = {
    ...card,
    title: card.title?.includes(String(payload.subject ?? ""))
      ? card.title.replace(String(payload.subject), written.subject)
      : card.title,
    payload: {
      ...payload,
      subject: written.subject,
      body: fullBody,
    },
  };

  const draft = result.composeDraft
    ? { ...result.composeDraft, subject: written.subject, body: fullBody }
    : result.composeDraft;

  const msg = { ...result.message };
  if (/Draft ready|Entwurf bereit/i.test(msg.text) && payload.subject) {
    msg.text = msg.text.replace(String(payload.subject), written.subject);
  }

  return tagComposeSource(
    {
      ...result,
      message: msg,
      actionCards: nextCards,
      ...(draft !== undefined ? { composeDraft: draft } : {}),
    },
    "llm_compose",
  );
}

function tagComposeSource<T extends ComposePolishable>(
  result: T,
  source: "llm_compose" | "rules_compose",
): T {
  const trace: AgentTraceStep[] = [
    ...(result.routeTrace ?? []),
    {
      agent: "mail",
      tool: source,
      ok: true,
      latencyMs: 0,
    },
  ];
  return { ...result, routeTrace: trace };
}
