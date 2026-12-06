import type { AssistantContext } from "../assistantTypes.ts";
import { wantsTrackReply } from "../trackReply.ts";
import {
  findMessageBySubject,
  looksLikePersonName,
  matchSubjectsForDraft,
} from "./handlers.ts";
import type { RegexRoute } from "./regexFallback.ts";

export type RecentTurn = {
  role: string;
  text: string;
  sources?: string[];
};

export function lastAssistantText(recentTurns?: RecentTurn[]): string | undefined {
  if (!recentTurns?.length) return undefined;
  for (let i = recentTurns.length - 1; i >= 0; i--) {
    const t = recentTurns[i];
    if (t?.role === "assistant" && t.text?.trim()) return t.text;
  }
  return undefined;
}

/** Previous Iselle turn was waiting for draft who/topic / which-mail. */
export function isAwaitingDraftDetails(recentTurns?: RecentTurn[]): boolean {
  const last = lastAssistantText(recentTurns);
  if (!last) return false;
  return /who is the email from|what.?s the topic|which (one|email)|couldn.?t find|couldn.?t lock|once i know|happy to draft|i can draft that|paste the subject|most likely matches|von wem ist die mail|welches thema|welche mail|welche meinst du/i.test(
    last,
  );
}

/** Draft / write intents — do not treat as “show me the original”. */
function looksLikeComposeIntent(t: string): boolean {
  return /\b(draft|write|compose|reply|antwort|schreib)\b/.test(t);
}

/**
 * True when she’s asking to see / recall the message text (any common paraphrase).
 * With a focused thread (prior draft/read), shorter “what’s it about?” forms also match.
 */
export function isAskingAboutEmailContent(
  userText: string,
  opts?: { hasFocusedEmail?: boolean },
): boolean {
  const t = userText
    .trim()
    .toLowerCase()
    .replace(/[’']/g, "'");
  if (!t || looksLikeComposeIntent(t)) return false;

  // Explicit original / open / show / read
  if (
    /\boriginal (e-?mail|mail|message|thread)\b/.test(t) ||
    /\b(show|open|read|display|pull up|bring up|view)\b[\s\S]{0,40}\b(e-?mail|mail|message|thread)\b/.test(
      t,
    ) ||
    /\b(e-?mail|mail|message|thread)\b[\s\S]{0,40}\b(show|open|read|display|text|body|content)\b/.test(
      t,
    )
  ) {
    return true;
  }

  // what was / is / did / what’s … about / say / write
  if (
    (/\bwhat(?:'s)?\b/.test(t) || /\bwhat (was|is|did)\b/.test(t)) &&
    /\b(e-?mail|mail|message|thread|it|they|them|he|she|that|this)\b/.test(t) &&
    /\b(about|say|said|write|wrote|mean|contain|ask)\b/.test(t)
  ) {
    return true;
  }

  // remind / tell / recap / summarize
  if (
    /\b(remind me|tell me|recap|summarize|sum up|repeat)\b/.test(t) &&
    /\b(e-?mail|mail|message|they wrote|they said|original|it)\b/.test(t)
  ) {
    return true;
  }

  if (/\b(what'?s|what is) in (the |that |this )?(e-?mail|mail|message)\b/.test(t)) {
    return true;
  }
  if (/\b(e-?mail|mail) (text|body|content)\b/.test(t)) return true;

  // German
  if (/worum (geht|ging)/.test(t) && /\b(mail|email|nachricht)\b/.test(t)) return true;
  if (/was stand/.test(t) && /\b(mail|email|nachricht)\b/.test(t)) return true;
  if (/zeig (mir )?(die )?(original )?(mail|email|nachricht)/.test(t)) return true;

  // With a focused draft/read thread, short deictic asks are enough
  if (opts?.hasFocusedEmail) {
    if (
      /^(what'?s|what is) (it|that|this) about\??$/.test(t) ||
      /^what (does|did) (it|they|he|she) (say|want|ask|write|mean)\??$/.test(t) ||
      /^what did they (write|ask|want)\??$/.test(t) ||
      /^(open|show|read) it\??$/.test(t) ||
      /^(remind me|recap( that)?|sum(marize)? (it|that))\??$/.test(t) ||
      /^was (stand|steht) (da|drin)\??$/.test(t) ||
      /^worum (geht|ging)('?s)?\s*(es|das|da)?\??$/.test(t) ||
      /^worum ging'?s da\??$/.test(t)
    ) {
      return true;
    }
  }

  // German without requiring “mail” when focused
  if (/worum (geht|ging)/.test(t) && (opts?.hasFocusedEmail || /\b(mail|email|nachricht|da)\b/.test(t))) {
    return true;
  }

  return false;
}

/** Message in focus from prior draft/read turns (sources, or “Draft ready for …” subject). */
export function focusedMessageId(
  ctx: AssistantContext,
  recentTurns?: RecentTurn[],
): string | undefined {
  if (ctx.contextRef) {
    const exists = ctx.messages.some((m) => m.sourceMessageId === ctx.contextRef);
    if (exists) return ctx.contextRef;
  }
  if (!recentTurns?.length) return undefined;
  for (let i = recentTurns.length - 1; i >= 0; i--) {
    const t = recentTurns[i]!;
    if (t.sources?.length) {
      const id = t.sources.find((s) => ctx.messages.some((m) => m.sourceMessageId === s));
      if (id) return id;
    }
    if (t.role === "assistant") {
      const quoted =
        t.text.match(/draft ready for [“"](.+?)[”"]/i)?.[1] ??
        t.text.match(/subject:\s*(.+)$/im)?.[1]?.trim();
      if (quoted) {
        const hit = findMessageBySubject(ctx, quoted);
        if (hit) return hit.messageId;
      }
    }
  }
  return undefined;
}

/**
 * Use chat + inbox context before blind regex/LLM.
 * After draft intake: person name → from search; otherwise subject-as-written.
 * “What was the original email about?” → read_email with focused message.
 */
/** Calendar write / pronoun edits — never cold-paste into draft_reply. */
function isCalendarWriteUtterance(text: string): boolean {
  const t = text.trim().toLowerCase();
  // Bare “cancel” is compose-draft cancel — not a calendar write
  if (/^(cancel|abbrechen|abort)[!?.]*$/i.test(t)) return false;
  return (
    /\b(move|push|shift|reschedule|verschieb(?:en|e)?|schieb(?:e)?|rename|umbenennen|nenn(?:e)?)\b/i.test(
      t,
    ) ||
    ((/\b(cancel|absagen|streich(?:e|en)?)\b/i.test(t) || /\bsag\b[\s\S]{0,80}\bab\b/i.test(t)) &&
      /\b(meeting|call|termin|event|physio|squad|training|medical|it|that|this|ihn|es|das|den|die)\b/i.test(
        t,
      ))
  );
}

export function resolveContextRoute(
  userText: string,
  ctx: AssistantContext,
  recentTurns?: RecentTurn[],
): RegexRoute | null {
  const text = userText.trim();
  if (!text) return null;

  // Never turn “track reply …” into draft_reply
  if (wantsTrackReply(text)) return null;

  // “move it to 16:30” after a rename must not match an email subject via “move”⊂“moved”
  if (isCalendarWriteUtterance(text)) return null;

  const focus = focusedMessageId(ctx, recentTurns);
  if (isAskingAboutEmailContent(text, { hasFocusedEmail: Boolean(focus) })) {
    return {
      tool: "read_email",
      args: focus ? { messageId: focus } : {},
    };
  }

  const awaitingDraft = isAwaitingDraftDetails(recentTurns);
  const subjectMatch = matchSubjectsForDraft(ctx, text);
  const exact = subjectMatch.kind === "exact" ? subjectMatch.item : findMessageBySubject(ctx, text);

  if (awaitingDraft) {
    if (looksLikePersonName(text)) {
      return {
        tool: "draft_reply",
        args: { fromHint: text, query: text, intent: text },
      };
    }
    return {
      tool: "draft_reply",
      args: {
        messageId: exact?.messageId,
        query: text,
        topic: text,
        intent: text,
      },
    };
  }

  // Cold paste of an exact known subject (not a name) → draft that thread.
  if (!looksLikePersonName(text) && exact && text.length >= 12) {
    return {
      tool: "draft_reply",
      args: {
        messageId: exact.messageId,
        query: exact.subject ?? text,
        topic: text,
        intent: text,
      },
    };
  }

  return null;
}
