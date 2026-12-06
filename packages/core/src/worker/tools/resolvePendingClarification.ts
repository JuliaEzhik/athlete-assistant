/**
 * Resolve the user's reply against a pending clarification (option tap / ordinal / fuzzy).
 */

import type { PendingClarification } from "../context/clarifyTypes.ts";
import { normalizeIntentText } from "./regexFallback.ts";
import type { RegexRoute } from "./regexFallback.ts";
import type { ToolName } from "./registry.ts";
import { isToolName } from "./registry.ts";

const ORDINAL: Array<[RegExp, number]> = [
  [/\b(first|1st|erste[rn]?|die erste|der erste|das erste)\b/i, 0],
  [/\b(second|2nd|zweite[rn]?|die zweite|der zweite|das zweite)\b/i, 1],
  [/\b(third|3rd|dritte[rn]?|die dritte|der dritte|das dritte)\b/i, 2],
];

const RECAP_REPHRASE =
  /\b(miss|missed|catch me up|recap|what happened|anything important|open (deadlines?|tasks?|items?)|deadlines?|due|overdue|verpasst|zusammenfassung|fristen?|fällig(e|en)?|offen(e|en)? (fristen|aufgaben))\b/i;

/**
 * Full new request (verb + object + optional date) while a pending picker is open —
 * never treat as an answer to the old chips (e.g. cancel Fri Training ≠ pick Wed option).
 */
export function isFullNewRequest(userText: string): boolean {
  const t = normalizeIntentText(userText);
  if (!t || t.split(/\s+/).length < 3) return false;
  const hasVerb =
    /\b(cancel|absagen|streich(?:e|en)?|move|verschieb(?:en|e)?|rename|umbenennen|book|schedule|remind|erinnere|compose|schreib|sag)\b/i.test(
      t,
    ) || /\bsag\b[\s\S]{0,80}\bab\b/i.test(t);
  const hasObject =
    /\b(training|meeting|call|termin|event|physio|squad|medical|medizin|apex|mail|email|erinnerung)\b/i.test(
      t,
    );
  const hasDate =
    /\b(today|tomorrow|tonight|heute|morgen|monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i.test(
      t,
    );
  return hasVerb && (hasObject || hasDate);
}

/** True when the user clearly changed topic away from the pending question. */
export function isTopicChange(userText: string, pending: PendingClarification): boolean {
  const t = normalizeIntentText(userText);
  if (!t) return false;
  // Explicit cancel of the clarify
  if (/^(never ?mind|cancel|forget it|egal|abbruch|lass mal)\b/i.test(t)) return true;
  // Catch-up / deadline rephrase after an intent clarify → not an option answer
  if (pending.missingSlot === "intent" && RECAP_REPHRASE.test(t)) return true;
  // Full cancel/move/… with its own object/date → new request
  if (isFullNewRequest(userText)) return true;
  // Strong new intents that aren't answering the slot
  if (
    /\b(what('?s| is) on|was steht|brief|thanks|danke|hi\b|hallo|help|was kannst|wann ist|when is|bin ich|am i)\b/i.test(
      t,
    ) &&
    pending.missingSlot !== "intent"
  ) {
    return true;
  }
  return false;
}

function matchOption(
  userText: string,
  pending: PendingClarification,
): { value: string; label: string } | null {
  const t = normalizeIntentText(userText);
  const raw = userText.trim();

  // Exact value (button tap)
  for (const o of pending.options) {
    if (o.value === raw || o.value.toLowerCase() === t) return o;
    if (o.label.toLowerCase() === t) return o;
  }

  // Ordinal
  for (const [re, idx] of ORDINAL) {
    if (re.test(t) && pending.options[idx]) return pending.options[idx]!;
  }

  // Fuzzy: option label / value fragment — skip when utterance is a full new request
  if (!isFullNewRequest(userText)) {
    for (const o of pending.options) {
      const label = o.label.toLowerCase();
      const title = label.split("·")[0]?.trim() ?? label;
      if (title.length >= 3 && t.includes(title)) return o;
      if (o.value.length >= 4 && t.includes(o.value.toLowerCase())) return o;
      // Name token from label — only for short answers (≤ 4 words)
      if (t.split(/\s+/).length <= 4) {
        const nameTok = title.split(/\s+/)[0] ?? "";
        if (nameTok.length >= 3 && new RegExp(`\\b${escapeRe(nameTok)}\\b`, "i").test(t)) return o;
      }
    }
  }

  // Bare "yes" / "ja" → best guess
  if (/^(yes|yeah|yep|ok|okay|sure|ja|genau|passt)\b/i.test(t) && pending.bestGuess) {
    const hit = pending.options.find((o) => o.value === pending.bestGuess);
    if (hit) return hit;
  }

  return null;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function slotArgKey(slot: string | undefined): string {
  switch (slot) {
    case "event":
      return "eventId";
    case "message":
    case "recipient":
      return "messageId";
    case "date":
      return "date";
    case "new_time":
    case "time":
      return "newTime";
    case "duration":
      return "durationMinutes";
    case "participants":
    case "person":
      return "attendee";
    case "what":
      return "text";
    case "when":
      return "when";
    case "tone":
      return "intent";
    case "query":
      return "query";
    default:
      return slot ?? "value";
  }
}

function coerceSlotValue(slot: string | undefined, value: string): unknown {
  if (slot === "duration") {
    const n = Number(value);
    return Number.isFinite(n) ? n : value;
  }
  return value;
}

/**
 * If pending clarification exists, try to fill the missing slot and return a tool route.
 * Returns null if not applicable; { clear: true } if topic changed.
 */
export function resolvePendingClarification(
  userText: string,
  pending: PendingClarification | undefined,
):
  | { kind: "route"; route: RegexRoute; filled: Record<string, unknown>; lessonUtterance?: string }
  | { kind: "clear" }
  | {
      kind: "intent_shortcut";
      intent: "brief_today" | "check_mail" | "free_slot" | "recap_yesterday";
    }
  | { kind: "rephrase" }
  | null {
  if (!pending?.options?.length) return null;
  if (isTopicChange(userText, pending)) return { kind: "clear" };

  const matched = matchOption(userText, pending);
  // No option match → user rephrased the request; caller should clear pending and act.
  if (!matched) return { kind: "rephrase" };

  // Soft intents from "hmm" menu
  if (
    pending.missingSlot === "intent" ||
    matched.value === "brief_today" ||
    matched.value === "recap_yesterday"
  ) {
    if (matched.value === "recap_yesterday") {
      return { kind: "intent_shortcut", intent: "recap_yesterday" };
    }
    if (matched.value === "brief_today") return { kind: "intent_shortcut", intent: "brief_today" };
    if (matched.value === "check_mail") return { kind: "intent_shortcut", intent: "check_mail" };
    if (matched.value === "free_slot") return { kind: "intent_shortcut", intent: "free_slot" };
  }

  const key = slotArgKey(pending.missingSlot);
  const filled = {
    ...(pending.partialArgs ?? {}),
    [key]: coerceSlotValue(pending.missingSlot, matched.value),
  };

  const toolRaw = pending.forTool ?? "general_chat";
  const tool: ToolName = isToolName(toolRaw) ? toolRaw : "general_chat";

  return {
    kind: "route",
    route: { tool, args: filled },
    filled,
    lessonUtterance: pending.utterance,
  };
}
