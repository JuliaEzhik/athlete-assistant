/**
 * Offline / fallback twin of Gemini `understand_turn`.
 * Wraps regexFallback + wants* predicates into the Understanding shape.
 * confidence ≤ 0.7 unless an exact fast-path form (greeting/thanks/chip/confirm).
 */
import type { ConversationFocus } from "../context/buildTurnContext.ts";
import { isDraftRefineRequest } from "../draftReply.ts";
import { wantsNextMeetingBrief } from "../nextMeetingBrief.ts";
import { parseComposeSlots, wantsComposeEmail } from "../composeEmail.ts";
import { trackReplyQuery, wantsTrackReply } from "../trackReply.ts";
import {
  extractEventTitleHint,
  isCancelEventPhrase,
  isEmojiOnly,
  isFillerOnlyMessage,
  isGreetingOnly,
  isScheduleMeetingIntent,
  meetingDateFromText,
  normalizeIntentText,
  parseReminderSlots,
  resolveRecapArgs,
  wantsCancelReminder,
  wantsDailyBriefing,
  wantsListReminders,
  wantsSetReminder,
  wantsAvailabilityCheck,
  wantsDurationSlotSearch,
  isSlotDurationAsk,
  briefingDateFromText,
} from "./regexFallback.ts";
import { extractTemporalSlots } from "./extractTemporalSlots.ts";
import type {
  UnderstandContinuation,
  UnderstandIntent,
  UnderstandLanguage,
  Understanding,
  UnderstandingSlots,
} from "./planFromUnderstanding.ts";

const OFFLINE_CONF = 0.7;
const FAST_CONF = 1;

const CONFIRM_ONLY =
  /^(yes|yep|yeah|y|ja|jo|ok|okay|confirm|bestätigen|bestaetigen|passt(?:\s+so)?|book it|yes,?\s*book it|looks good|sounds good|ja,?\s*so passt das|perfekt,?\s*so|sieht gut aus|buchen|nimm(?:\s+das)?|take it)[.!]*$/i;

const CANCEL_ONLY =
  /^(cancel|absagen|abbrechen|never ?mind|doch nicht|nö|nope|no)[.!]*$/i;

const CHIP_ORDINAL =
  /^(the\s+)?(first|second|third|1st|2nd|3rd|erste[rn]?|zweite[rn]?|dritte[rn]?|erste|zweite|dritte)(\s+one)?[.!]*$/i;

const TIME_CHIP = /^([01]?\d|2[0-3])([:.][0-5]\d)?\s*(uhr|am|pm)?$/i;

function detectLanguage(text: string): UnderstandLanguage {
  if (
    /\b(bitte|termin|erinnerung|wann|heute|morgen|schreib|antwort|verschieb|absagen|was\s+steht|meine|mein|danke|hallo|freitag|donnerstag|mittwoch)\b/i.test(
      text,
    ) ||
    /[äöüß]/i.test(text)
  ) {
    return "de";
  }
  return "en";
}

function wordCount(text: string): number {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

function hasOpenQuestion(focus: ConversationFocus | null | undefined): boolean {
  if (!focus) return false;
  if (focus.pendingClarification) return true;
  if (focus.meetingDraft?.status === "collecting" || focus.meetingDraft?.status === "summary") {
    return true;
  }
  if (focus.composeDraft) return true;
  if (focus.pendingTrackReply) return true;
  if (focus.openReplyDraft) return true;
  if (focus.lastResult?.emails?.length || focus.lastResult?.events?.length) return true;
  return false;
}

function detectContinuation(
  text: string,
  focus: ConversationFocus | null | undefined,
): UnderstandContinuation {
  const open = hasOpenQuestion(focus);
  if (!open) return "new_request";

  const t = text.trim();
  const words = wordCount(t);
  const shortAnswer =
    words <= 3 ||
    CONFIRM_ONLY.test(t) ||
    CANCEL_ONLY.test(t) ||
    CHIP_ORDINAL.test(t) ||
    TIME_CHIP.test(t) ||
    /^[a-zäöüß][\wäöüß.'-]{0,30}$/i.test(t);

  if (shortAnswer) {
    if (focus?.openReplyDraft || focus?.composeDraft) {
      if (isDraftRefineRequest(t) || /\b(add that|kürzer|shorter|warmer|deutsch|english)\b/i.test(t)) {
        return "refines_open_draft";
      }
    }
    return "answers_open_question";
  }

  // Verb + object / question / new person-event → new request (section 1.4 offline rule).
  // Only ≤3-word answers (handled above) continue open state.
  if (
    /\?/.test(t) ||
    /\b(wann|when|what|what's|whats|welche|which|how|how's|hows|cancel|absagen|remind|erinner|meeting|termin|email|mail|schreib|write|verschieb|move|book|schedule|sag|frag|drop|ping|open|free|frei|busy)\b/i.test(
      t,
    )
  ) {
    return "new_request";
  }

  if (focus?.composeDraft || focus?.openReplyDraft) {
    if (isDraftRefineRequest(t)) return "refines_open_draft";
  }
  return "new_request";
}

function personSlotsFromName(name?: string): UnderstandingSlots["person"] {
  if (!name?.trim()) return undefined;
  const n = name.trim();
  const role =
    /manager|chef/i.test(n)
      ? ("manager" as const)
      : /physio/i.test(n)
        ? ("physio" as const)
        : undefined;
  return [{ name: n.replace(/^my\s+/i, "").replace(/^mein(?:en|e|em)?\s+/i, ""), ...(role ? { role } : {}) }];
}

function weekdayDateHint(lower: string, now: Date): string | undefined {
  const temporal = extractTemporalSlots(lower, now);
  if (temporal.dayIso) return temporal.dayIso;
  if (/\b(today|heute|tonight)\b/i.test(lower)) {
    return briefingDateFromText(lower, now);
  }
  if (/\b(tomorrow|morgen)\b/i.test(lower)) {
    return meetingDateFromText(lower);
  }
  if (
    /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/i.test(
      lower,
    )
  ) {
    return meetingDateFromText(lower);
  }
  return undefined;
}

function isExactFastPath(
  text: string,
  focus: ConversationFocus | null | undefined,
): { intent: UnderstandIntent; slots: UnderstandingSlots; replyHint?: string } | null {
  const t = text.trim();
  if (!t) return { intent: "unclear", slots: {} };

  if (isGreetingOnly(t)) {
    return { intent: "smalltalk", slots: {}, replyHint: "greeting" };
  }
  if (isFillerOnlyMessage(t) || (isEmojiOnly(t) && /[👍👌✅🙏❤️❤]/u.test(t))) {
    return { intent: "smalltalk", slots: {}, replyHint: "thanks" };
  }
  if (isEmojiOnly(t)) {
    return { intent: "smalltalk", slots: {}, replyHint: "hmm" };
  }

  if (CONFIRM_ONLY.test(t) && hasOpenQuestion(focus)) {
    return { intent: "smalltalk", slots: {}, replyHint: "confirm" };
  }
  if (CANCEL_ONLY.test(t) && hasOpenQuestion(focus)) {
    return { intent: "smalltalk", slots: {}, replyHint: "cancel" };
  }

  // Short chips / ordinals / bare times while a list or draft is open
  if (hasOpenQuestion(focus) && wordCount(t) <= 3) {
    if (CHIP_ORDINAL.test(t) || TIME_CHIP.test(t) || /^[a-zäöüß][\wäöüß.'-]{1,24}$/i.test(t)) {
      return { intent: "smalltalk", slots: {}, replyHint: "chip" };
    }
  }

  if (/^\/\w+/.test(t)) {
    return { intent: "smalltalk", slots: {}, replyHint: "command" };
  }

  return null;
}

/**
 * Produce the same Understanding shape as Gemini `understand_turn`.
 * Fast-path exact forms get confidence 1; everything else ≤ 0.7.
 */
export function regexUnderstand(
  text: string,
  focus: ConversationFocus | null | undefined,
  now: Date,
): Understanding {
  const raw = text.trim();
  const lower = normalizeIntentText(raw);
  const language = detectLanguage(raw);
  const continuation = detectContinuation(raw, focus);

  const fast = isExactFastPath(raw, focus);
  if (fast) {
    return {
      intent: fast.intent,
      continuation: hasOpenQuestion(focus) && fast.replyHint !== "greeting"
        ? "answers_open_question"
        : continuation === "new_request" && !hasOpenQuestion(focus)
          ? "new_request"
          : continuation,
      confidence: FAST_CONF,
      language,
      slots: fast.slots,
    };
  }

  const temporal = extractTemporalSlots(lower, now);
  const date = weekdayDateHint(lower, now) ?? temporal.dayIso;
  const baseSlots: UnderstandingSlots = {
    ...(date ? { date } : {}),
    ...(temporal.time ? { time: temporal.time } : {}),
    ...(temporal.daypart ? { daypart: temporal.daypart } : {}),
    ...(temporal.durationMin != null ? { duration_minutes: temporal.durationMin } : {}),
    ...(temporal.range ? { range: temporal.range } : {}),
  };

  const conf = OFFLINE_CONF;

  if (wantsTrackReply(raw) || wantsTrackReply(lower)) {
    return {
      intent: "track_reply",
      continuation,
      confidence: conf,
      language,
      slots: {
        ...baseSlots,
        email_ref: { topic_hint: trackReplyQuery(raw) },
      },
    };
  }

  // Extra offline compose cues from v4 few-shots (not all are in wantsComposeEmail yet).
  const dropLine =
    raw.match(
      /\bdrop\s+([a-zäöüß][\wäöüß.\-]{1,40})\s+a\s+line\s+(?:that\s+)?(.+)$/i,
    ) ??
    raw.match(
      /\bsag\s+([a-zäöüß][\wäöüß.\-]{1,40})\s+bescheid,?\s*(?:dass\s+)?(.+)$/i,
    ) ??
    raw.match(
      /\bfrag\s+([a-zäöüß][\wäöüß.\-]{1,40}),?\s*(?:ob\s+)?(.+)$/i,
    );
  if (wantsComposeEmail(raw) || wantsComposeEmail(lower) || dropLine) {
    const parsed = parseComposeSlots(raw);
    const who = dropLine?.[1] ?? parsed.recipientHint;
    const body = dropLine?.[2]?.replace(/[?.!]+$/, "").trim() ?? parsed.intent;
    return {
      intent: "compose_email",
      continuation,
      confidence: conf,
      language,
      slots: {
        ...baseSlots,
        ...(who ? { person: personSlotsFromName(who) } : {}),
        ...(body ? { body_points: [body] } : {}),
      },
    };
  }

  if (wantsListReminders(raw) || wantsListReminders(lower)) {
    return { intent: "list_reminders", continuation, confidence: conf, language, slots: baseSlots };
  }
  if (wantsCancelReminder(raw) || wantsCancelReminder(lower)) {
    return { intent: "cancel_reminder", continuation, confidence: conf, language, slots: baseSlots };
  }
  if (wantsSetReminder(raw) || wantsSetReminder(lower)) {
    const rem = parseReminderSlots(raw, now);
    return {
      intent: "set_reminder",
      continuation,
      confidence: conf,
      language,
      slots: {
        ...baseSlots,
        reminder_text: rem.text,
        when: rem.when,
      },
    };
  }

  if (isCancelEventPhrase(lower)) {
    const titleHint = extractEventTitleHint(lower);
    return {
      intent: "cancel_event",
      continuation,
      confidence: conf,
      language,
      slots: {
        ...baseSlots,
        event_ref: {
          ...(titleHint ? { title_hint: titleHint } : {}),
          ...(date ? { date } : {}),
          ...(/(?:\bit\b|\bes\b|\bden\b|\bdas\b|\bthat\b|\bthis\b)/i.test(lower)
            ? { pronoun: true }
            : {}),
        },
      },
    };
  }

  if (
    /\b(rename|umbenennen|nenn(?:e)?)\b/i.test(lower) &&
    /\b(to|in|zu|als)\b/i.test(lower)
  ) {
    const newTitle =
      raw.match(
        /\b(?:rename|umbenennen|nenn(?:e)?)\s+(?:the\s+)?(?:.+?)\s+(?:to|in|zu|als)\s+["']?(.+?)["']?\s*$/i,
      )?.[1]?.replace(/[?.!]+$/, "").trim();
    return {
      intent: "rename_event",
      continuation,
      confidence: conf,
      language,
      slots: {
        ...baseSlots,
        ...(newTitle ? { new_title: newTitle } : {}),
        event_ref: {
          title_hint: extractEventTitleHint(lower),
          ...(/(?:\bit\b|\bes\b|\bden\b|\bdas\b)/i.test(lower) ? { pronoun: true } : {}),
        },
      },
    };
  }

  if (
    /\b(move|push|shift|reschedule|verschieb(?:en|e)?|schieb(?:e)?|leg(?:e)?)\b/i.test(lower) &&
    !/\b(remind|draft|brief)\b/i.test(lower)
  ) {
    return {
      intent: "move_event",
      continuation,
      confidence: conf,
      language,
      slots: {
        ...baseSlots,
        event_ref: {
          title_hint: extractEventTitleHint(lower),
          ...(date ? { date } : {}),
          ...(/(?:\bit\b|\bes\b|\bden\b|\bdas\b|\bthat\b|\bthis\b)/i.test(lower)
            ? { pronoun: true }
            : {}),
        },
      },
    };
  }

  if (
    /\b(reply|respond|answer|antworte|beantworte)\b/i.test(lower) ||
    /\b(antworte|beantworte)\s+auf\b/i.test(lower)
  ) {
    const fromHint =
      lower.match(/\b([a-zäöüß][\wäöüß.-]*)['’]s\s+(?:e-?mail|mail)/i)?.[1] ??
      lower.match(/\b(?:from|von)\s+([a-zäöüß][\wäöüß.-]+)/i)?.[1];
    const topicHint =
      lower.match(/\b(nominier\w*|priorit\w*|selection|fragebogen)\b/i)?.[1] ??
      lower.match(/\b(?:about|wegen|re)\s+([a-zäöüß][\wäöüß.-]+)/i)?.[1];
    const body =
      raw.match(/:\s*(.+)$/)?.[1]?.trim() ||
      raw.match(/\b(?:saying|that|dass)\s+(.+)$/i)?.[1]?.trim();
    return {
      intent: "reply_email",
      continuation,
      confidence: conf,
      language,
      slots: {
        ...baseSlots,
        email_ref: {
          ...(fromHint ? { from_hint: fromHint } : {}),
          ...(topicHint ? { topic_hint: topicHint } : {}),
        },
        ...(body ? { body_points: [body.replace(/[?.!]+$/, "").trim()] } : {}),
      },
    };
  }

  if (focus?.openReplyDraft && isDraftRefineRequest(raw)) {
    const tone = /\b(shorter|kürzer)\b/i.test(lower)
      ? ("shorter" as const)
      : /\b(warmer|wärmer)\b/i.test(lower)
        ? ("warmer" as const)
        : /\b(more formal|förmlicher)\b/i.test(lower)
          ? ("more_formal" as const)
          : /\b(less formal)\b/i.test(lower)
            ? ("less_formal" as const)
            : undefined;
    const replyLang = /\b(deutsch|german|auf deutsch)\b/i.test(lower)
      ? ("de" as const)
      : /\b(english|auf englisch)\b/i.test(lower)
        ? ("en" as const)
        : undefined;
    const addPoint = raw.match(/\badd that\s+(.+)$/i)?.[1]?.trim();
    return {
      intent: "refine_draft",
      continuation: "refines_open_draft",
      confidence: conf,
      language,
      slots: {
        ...(tone ? { tone } : {}),
        ...(replyLang ? { reply_language: replyLang } : {}),
        ...(addPoint ? { body_points: [addPoint] } : {}),
      },
    };
  }

  const RECAP_CUES =
    /\b(miss|missed|catch me up|recap|what happened|anything important|deadlines?|verpasst|zusammenfassung|fristen?)\b/i;
  if (RECAP_CUES.test(lower) || /\bwas war\b.{0,40}\blos\b/i.test(lower)) {
    const args = resolveRecapArgs(lower, now);
    return {
      intent: "recap",
      continuation,
      confidence: conf,
      language,
      slots: {
        ...baseSlots,
        ...(args.from ? { date: args.from } : {}),
      },
    };
  }

  if (
    /\b(conflict|conflicts|overlap|konflikte?|clashes?|überschneid)\b/i.test(lower)
  ) {
    return {
      intent: "conflicts",
      continuation,
      confidence: conf,
      language,
      slots: baseSlots,
    };
  }

  if (wantsDailyBriefing(lower, now)) {
    return {
      intent: "briefing",
      continuation,
      confidence: conf,
      language,
      slots: {
        ...baseSlots,
        date: baseSlots.date ?? briefingDateFromText(lower, now),
      },
    };
  }

  if (wantsAvailabilityCheck(raw, now) || wantsAvailabilityCheck(lower, now)) {
    return {
      intent: "availability_check",
      continuation,
      confidence: conf,
      language,
      slots: baseSlots,
    };
  }

  if (
    isSlotDurationAsk(lower) ||
    wantsDurationSlotSearch(lower, now) ||
    /\b(free\s*(slots?|times?)|frei(?:e(?:[rn])?)?\s*(termine?|zeit)|wann hab ich zeit|luft)\b/i.test(
      lower,
    )
  ) {
    return {
      intent: "free_time",
      continuation,
      confidence: conf,
      language,
      slots: baseSlots,
    };
  }

  if (isScheduleMeetingIntent(lower) || /\b(termin mit|meeting with|meet with|grab .{0,20}with)\b/i.test(lower)) {
    const who =
      lower.match(/\b(?:with|mit)\s+([a-zäöüß][a-zäöüß\-']+)/i)?.[1] ??
      (/manager/i.test(lower) ? "manager" : undefined);
    return {
      intent: "book_meeting",
      continuation,
      confidence: conf,
      language,
      slots: {
        ...baseSlots,
        ...(who ? { person: personSlotsFromName(who) } : {}),
      },
    };
  }

  if (wantsNextMeetingBrief(raw) || wantsNextMeetingBrief(lower) ||
      /\b(nächstes meeting|next meeting|wann ist mein nächstes)\b/i.test(lower)) {
    return {
      intent: "next_meeting",
      continuation,
      confidence: conf,
      language,
      slots: baseSlots,
    };
  }

  if (
    /\b(most important|priorit|welche mail|wichtigst)\b/i.test(lower) ||
    (/\b(important|wichtig)\b/i.test(lower) && /\b(email|mail)\b/i.test(lower))
  ) {
    return {
      intent: "prioritize_emails",
      continuation,
      confidence: conf,
      language,
      slots: baseSlots,
    };
  }

  if (
    /\b(summarize|summary|zusammenfass|worum|what did .+ (want|say)|read .+ (email|mail))\b/i.test(
      lower,
    )
  ) {
    return {
      intent: "read_email",
      continuation,
      confidence: conf,
      language,
      slots: baseSlots,
    };
  }

  if (
    /\b(search|find|what's up with|was sagte|nike|federation|apexwear|hydro)\b/i.test(lower) &&
    /\b(email|mail|contract|thread|inbox)?/i.test(lower)
  ) {
    const q =
      lower.match(
        /\b(federation|camp|nominier\w*|nike|apex(?:wear)?|hydro|interview|media|contract)\b/i,
      )?.[0] ?? raw.slice(0, 80);
    return {
      intent: "search_email",
      continuation,
      confidence: conf,
      language,
      slots: {
        ...baseSlots,
        email_ref: { topic_hint: q },
      },
    };
  }

  if (
    /\b(how are you|wie geht|what can you do|was kannst du|who are you)\b/i.test(lower) ||
    /^help\??$/i.test(lower)
  ) {
    return {
      intent: "smalltalk",
      continuation,
      confidence: conf,
      language,
      slots: {},
    };
  }

  return {
    intent: "unclear",
    continuation,
    confidence: Math.min(conf, 0.4),
    language,
    slots: baseSlots,
  };
}
