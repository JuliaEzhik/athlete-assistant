/**
 * Required semantic slots per tool — checked before execute.
 * Missing slots → ask_clarification for that slot only.
 */

import type { ToolName } from "./registry.ts";

export type SlotName =
  | "date"
  | "participants"
  | "duration"
  | "event"
  | "new_time"
  | "message"
  | "tone"
  | "what"
  | "when"
  | "query"
  | "title"
  | "start";

/** Semantic slots the user must satisfy (beyond Zod required fields). */
export const TOOL_REQUIRED_SLOTS: Partial<Record<ToolName, SlotName[]>> = {
  // daily_briefing date defaults to today when omitted (read-only assume).
  find_free_slots: ["date"],
  create_meeting: ["title", "start"],
  move_meeting: ["event", "new_time"],
  draft_reply: ["message"],
  set_reminder: ["what", "when"],
  read_email: ["message"],
  search_email: ["query"],
  find_contact: ["query"],
};

export function missingSlotsForTool(
  tool: ToolName,
  args: Record<string, unknown>,
  ctx?: {
    focusedMessageId?: string;
    focusedEventId?: string;
    activeEmailId?: string;
  },
): SlotName[] {
  const needed = TOOL_REQUIRED_SLOTS[tool];
  if (!needed?.length) return [];

  const has = (v: unknown) =>
    v !== undefined && v !== null && String(v).trim() !== "";

  const missing: SlotName[] = [];
  for (const slot of needed) {
    switch (slot) {
      case "date":
        if (!has(args.date) && !has(args.start)) missing.push(slot);
        break;
      case "participants":
        if (!has(args.attendee) && !has(args.attendees) && !has(args.participants)) {
          missing.push(slot);
        }
        break;
      case "duration":
        if (!has(args.durationMinutes) && !has(args.duration)) missing.push(slot);
        break;
      case "event":
        if (!has(args.eventId) && !ctx?.focusedEventId) missing.push(slot);
        break;
      case "new_time":
        if (!has(args.newTime) && !has(args.start)) missing.push(slot);
        break;
      case "message":
        if (
          !has(args.messageId) &&
          !has(args.query) &&
          !has(args.fromHint) &&
          !ctx?.focusedMessageId &&
          !ctx?.activeEmailId
        ) {
          missing.push(slot);
        }
        break;
      case "what":
        if (!has(args.text) && !has(args.what)) missing.push(slot);
        break;
      case "when":
        if (!has(args.when)) missing.push(slot);
        break;
      case "query":
        if (!has(args.query)) missing.push(slot);
        break;
      case "title":
        if (!has(args.title)) missing.push(slot);
        break;
      case "start":
        if (!has(args.start)) missing.push(slot);
        break;
      case "tone":
        break;
      default:
        break;
    }
  }
  return missing;
}

export function questionForSlot(slot: SlotName, langHint?: string): string {
  const de = langHint && /\b(der|die|das|und|auf|verschieb|antworte|was)\b/i.test(langHint);
  switch (slot) {
    case "event":
      return de ? "Welchen Termin meinst du?" : "Which meeting do you mean?";
    case "message":
      return de ? "Welche Mail meinst du?" : "Which email do you mean?";
    case "date":
      return de ? "Für welchen Tag?" : "Which day?";
    case "new_time":
      return de ? "Wann soll es sein?" : "What time works?";
    case "duration":
      return de ? "Wie lange?" : "How long should it be?";
    case "participants":
      return de ? "Mit wem?" : "Who should I book with?";
    case "title":
      return de ? "Wie soll der Termin heißen?" : "What's the meeting called?";
    case "start":
      return de ? "Wann soll der Termin sein?" : "What time works?";
    case "what":
      return de ? "Woran soll ich dich erinnern?" : "What should I remind you about?";
    case "when":
      return de ? "Wann erinnern?" : "When should I remind you?";
    case "query":
      return de ? "Wonach soll ich suchen?" : "What should I search for?";
    default:
      return de ? "Was meinst du genau?" : "What did you mean?";
  }
}
