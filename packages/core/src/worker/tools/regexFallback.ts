import { isDraftRefineRequest } from "../draftReply.ts";
import { isAskingAboutEmailContent } from "./contextRoute.ts";
import type { ToolName } from "./registry.ts";

export interface RegexRoute {
  tool: ToolName;
  args: Record<string, unknown>;
}

/** Normalize casual typos before intent checks. */
export function normalizeIntentText(userText: string): string {
  return userText
    .trim()
    .toLowerCase()
    .replace(/tmorrow/g, "tomorrow")
    .replace(/tomorow/g, "tomorrow")
    .replace(/tommorow/g, "tomorrow")
    .replace(/tommorrow/g, "tomorrow")
    .replace(/’/g, "'");
}

const WEEKDAY =
  "monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag";

/** Day token for daily_briefing from casual phrasing (today/tomorrow only; weekdays via parseBriefingDateArg). */
export function briefingDateFromText(lower: string): "today" | "tomorrow" {
  if (/\btomorrow\b|\bmorgen\b/i.test(lower)) return "tomorrow";
  return "today";
}

function isBriefingExcluded(lower: string): boolean {
  if (/\bremind(er| me)?\b|\berinner/i.test(lower)) return true;
  if (/\bwhat's up with\b|\bwhats up with\b/i.test(lower)) return true;
  // Free-slot hunts (EN/DE) — leave for scheduler
  if (
    /\b(free|open|available|frei|gap|zeit)\b/i.test(lower) &&
    /\b(slot|spots?|spot|time|window|termin|termine|termini|afternoon|nachmittag|wed|wednesday|mittwoch)\b/i.test(
      lower,
    )
  ) {
    return true;
  }
  if (/\b(wann hab ich zeit|find .{0,40}(slot|spot|time)|availability|nachmittags zeit)\b/i.test(lower)) {
    return true;
  }
  if (/\b(draft|reply|track reply|follow.?up|search (mail|email))\b/i.test(lower)) return true;
  if (
    /\b(meeting with|meet with|book .{0,20}(meeting|call)|schedule a meeting|schedule coffee|set a meeting|set up a .{0,20}call|termin mit|move .{0,40}(call|meeting))\b/i.test(
      lower,
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Day-plan / agenda asks — require plan/agenda sense; bare “today” / “what's up” alone are not enough.
 */
export function wantsDailyBriefing(lower: string): boolean {
  const text = normalizeIntentText(lower);
  if (isBriefingExcluded(text)) return false;

  // Explicit urgency / briefing asks (still OK with “today”)
  if (
    /\b(urgent|briefing|priorit(?:y|ies)?|wichtig|heute wichtig|what's urgent|whats urgent)\b/i.test(
      text,
    )
  ) {
    return true;
  }

  const hasDay =
    /\b(tomorrow|today|tonight|morgen|heute|next week|nächste woche)\b/i.test(text) ||
    new RegExp(`\\b(${WEEKDAY})\\b`, "i").test(text);

  const hasPlanSense =
    /\b(plan|plans|agenda|schedule|calendar|appointments?|meetings?|termine|terminplan|programm|day|lined up|walk me through|how's my day|how is my day|what's on|whats on|what do i have|what i have|what have i|was steht|was hab ich|wie sieht)\b/i.test(
      text,
    );

  // “what i have tomorrow”, “anything tomorrow?”, “what's on Friday?”, “tell me about tomorrow”
  if (hasDay && hasPlanSense) return true;
  if (hasDay && /\b(have|has|got|having|anything|doing|happening|going on|look like|up to)\b/i.test(text)) {
    return true;
  }
  if (hasDay && /\b(tell me about|show me|walk me through|wie sieht)\b/i.test(text)) return true;
  if (
    hasDay &&
    (/\?/.test(text) ||
      /\b(what|whats|what's|which|any|tell|show|give|can you|could you|please|how|wie|was)\b/i.test(text)) &&
    hasPlanSense
  ) {
    return true;
  }

  if (
    /\b(my plan|the plan|plan for|day plan|agenda|what's on|whats on|what do i have|what i have|what have i|schedule for|terminplan|was steht|was hab ich|walk me through)\b/i.test(
      text,
    )
  ) {
    return true;
  }

  return false;
}

/**
 * Offline intent fallback when the LLM call fails.
 * Prefer the LLM path in production — this is a safety net only.
 */
export function regexRouteIntent(userText: string, opts?: { contextRef?: string }): RegexRoute {
  const text = userText.trim();
  const lower = normalizeIntentText(text);

  if (
    /^(thanks|thank you|thx|cool|nice|ok|okay|great|perfect|danke|dankeschön|super)[!?.]*$/i.test(
      lower,
    )
  ) {
    return { tool: "general_chat", args: { replyHint: "thanks" } };
  }

  // Waiting / needs-you inbox (not greeting — “which emails…” must not match hi)
  if (
    /\b(waiting on me|owing a reply|haven'?t answered|threads? i haven|emails? (are )?waiting|needs? (me|you)|unanswered)\b/i.test(
      lower,
    )
  ) {
    return { tool: "search_email", args: { query: "needs_you" } };
  }

  if (
    /^(hi|hello|hey|hallo|moin)\b/.test(lower) ||
    /\bwho are you\b/.test(lower) ||
    /\byour name\b/.test(lower) ||
    /\bhallo iselle\b/.test(lower)
  ) {
    return { tool: "general_chat", args: { replyHint: "greeting" } };
  }

  // Contact lookup (after “who are you” so that doesn’t match)
  const contactWho = lower.match(/\b(?:who is|who's|wer ist)\s+(.+?)\s*\??$/i);
  const contactFind = lower.match(
    /\b(?:find contact(?: for)?|lookup|look up|kontakt(?:daten)?(?: (?:von|für))?|contact for)\s+(.+)$/i,
  );
  if (contactWho?.[1] || contactFind?.[1]) {
    const q = (contactWho?.[1] ?? contactFind?.[1] ?? "").replace(/[?.!]+$/, "").trim();
    // Don’t steal free-slot / mail phrasing (“who is free…”, “who is waiting…”)
    if (
      q &&
      !/^(you|iselle|that|this|it)$/i.test(q) &&
      !/\b(free|slot|spot|waiting|owing|email|mail)\b/i.test(q)
    ) {
      return { tool: "find_contact", args: { query: q } };
    }
  }

  // One-word noise without day → chat
  if (/^(slot|spot|time|termin)\??$/.test(lower)) {
    return { tool: "general_chat", args: { replyHint: text.slice(0, 120) } };
  }

  // Show / explain original email text before draft heuristics
  if (isAskingAboutEmailContent(lower, { hasFocusedEmail: Boolean(opts?.contextRef) })) {
    return {
      tool: "read_email",
      args: {
        messageId: opts?.contextRef,
        query: undefined,
      },
    };
  }

  // Topic Ask / pinned email: infer draft + natural tone tweaks from context.
  if (
    opts?.contextRef &&
    (isDraftRefineRequest(text) ||
      /\b(reply|respond|accept|draft)\b/i.test(lower) ||
      (/^(yes|ok|okay|please|do it)\b/i.test(lower) && lower.length < 24))
  ) {
    return {
      tool: "draft_reply",
      args: {
        messageId: opts.contextRef,
        intent: text,
      },
    };
  }

  if (
    /\b(conflict|conflicts|overlap|overlaps|double[- ]?book(?:ing|ed)?|kollision|clashes?|clash)\b/i.test(
      lower,
    ) ||
    /überschneid/i.test(lower) ||
    (/calendar|termin|schedule/i.test(lower) && /clash|collide|same time|gleichzeitig/i.test(lower))
  ) {
    return {
      tool: "list_conflicts",
      args: {
        range: /\btoday\b|\bheute\b/i.test(lower)
          ? "today"
          : /\bweek\b|\bwoche\b/i.test(lower)
            ? "week"
            : "all",
      },
    };
  }

  if (wantsDailyBriefing(lower)) {
    return { tool: "daily_briefing", args: { date: briefingDateFromText(lower) } };
  }

  if (/track reply|watch (this|the) thread|follow.?up/i.test(lower)) {
    return {
      tool: "track_reply",
      args: {
        messageId: opts?.contextRef,
        query: /apex|sponsor/i.test(lower) ? "apexwear" : undefined,
      },
    };
  }

  // Draft / reply asks → mail specialist intake
  if (
    /\b(draft|write).{0,40}\b(email|mail|reply|antwort|einladung|invite)\b/i.test(lower) ||
    /\b(email|mail|reply|antwort).{0,20}\b(draft|schreiben|entwurf)\b/i.test(lower) ||
    /\b(draft a reply|reply to|antwort(en)? (auf|an)|entwurf)\b/i.test(lower) ||
    /\bcan you (write|draft)\b/i.test(lower) ||
    /\b(tell|sag)\s+\S+.{0,40}\b(i'?m in|yes|zu)\b/i.test(lower) ||
    /\breply to .{0,40}(saying|that)\b/i.test(lower)
  ) {
    const fromRaw =
      lower.match(/\b(?:from|von|by)\s+([a-z0-9._@+-]+(?:\s+[a-z0-9._@+-]+)?)/i)?.[1] ??
      lower.match(/\b(?:to|für|reply(?:ing)?\s+to)\s+([a-z0-9._@+-]+(?:\s+[a-z0-9._@+-]+)?)/i)?.[1] ??
      lower.match(/\ban\s+(?!email\b|mail\b|reply\b)([a-z0-9._@+-]+(?:\s+[a-z0-9._@+-]+)?)/i)?.[1] ??
      lower.match(/\b(?:tell|sag)\s+([a-z0-9._@+-]+)/i)?.[1];
    const from =
      fromRaw && !/^(email|mail|reply|a|an|the|for|of)$/i.test(fromRaw) ? fromRaw : undefined;
    const topic = lower.match(/\b(?:about|re|bezüglich|wegen)\s+(.+)$/i)?.[1]?.trim();
    return {
      tool: "draft_reply",
      args: {
        messageId: opts?.contextRef,
        fromHint: from,
        topic,
        query: from || topic || undefined,
        intent: text,
      },
    };
  }

  const hasDayHint =
    /\b(tomorrow|today|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tue|mon|wed|thu|fri|afternoon|morning|evening|next week|arvo|morgen|heute|mittwoch|nachmittag)\b/i.test(
      lower,
    );

  const wantsSlots =
    /\b(free\s*(slots?|spots?|times?)|open\s*(slots?|spots?)|availability|find .{0,40}(slot|spot|time)|gap|frei(e[rn])?\s*(termin|zeit|slot|spot)|termini|wann hab ich zeit|nachmittags zeit)\b/i.test(
      lower,
    ) ||
    (/\b(free|open|available|any|frei|gap)\b/i.test(lower) &&
      /\b(spot|slot|time|window|termin|zeit|afternoon|nachmittag)\b/i.test(lower) &&
      hasDayHint) ||
    (/\b(spot|slot)s?\b/i.test(lower) && hasDayHint) ||
    (/\b(wed|wednesday|mittwoch)\b/i.test(lower) &&
      /\b(free|gap|zeit|afternoon|nachmittag|after lunch)\b/i.test(lower));

  if (wantsSlots) {
    const date = /\btomorrow\b|\bmorgen\b/i.test(lower)
      ? "tomorrow"
      : /\btoday\b|\bheute\b/i.test(lower)
        ? "today"
        : /\bwed\b|\bwednesday\b|\bmittwoch\b/i.test(lower)
          ? "wednesday"
          : /\btue\b|\btuesday\b|\bdienstag\b/i.test(lower)
            ? "tuesday"
            : /\bnext week\b/i.test(lower)
              ? "next week"
              : "tomorrow";
    const partOfDay = /\barvo\b|\bafternoon\b|\bnachmittag\b|\bafter lunch\b/i.test(lower)
      ? "afternoon"
      : /\bmorning\b/i.test(lower)
        ? "morning"
        : /\bevening\b/i.test(lower)
          ? "evening"
          : undefined;
    const dur = lower.match(/(\d{1,3})\s*(min|minutes|mins)/);
    return {
      tool: "find_free_slots",
      args: {
        date,
        durationMinutes: dur ? Number(dur[1]) : undefined,
        partOfDay,
      },
    };
  }

  const wantsMeeting =
    /\b(schedule|set a meeting|book .{0,30}(meeting|call|coffee)|coffee with|meet with|meeting with|wanna schedule|want to schedule|termin .+ machen|termin mit|set up a .{0,20}call)\b/i.test(
      lower,
    ) ||
    (/\b(meeting|call|coffee|termin)\b/i.test(lower) && hasDayHint);

  if (wantsMeeting) {
    const dur = lower.match(/(\d{1,3})\s*(min|minutes|mins)/);
    const hasTitle = /coffee|sync|call with|meeting with|mit manager|with anna/i.test(lower);
    const hasClock = /\b([01]?\d|2[0-3])[:.][0-5]\d\b/.test(lower);
    if (!hasTitle || !dur || !hasClock) {
      return {
        tool: "find_free_slots",
        args: {
          date: /\btomorrow\b|\bmorgen\b/i.test(lower)
            ? "tomorrow"
            : /\btuesday\b|\btue\b/i.test(lower)
              ? "tuesday"
              : "next week",
          durationMinutes: dur ? Number(dur[1]) : undefined,
          partOfDay: /\bafternoon\b|\barvo\b/i.test(lower) ? "afternoon" : undefined,
        },
      };
    }
    return {
      tool: "create_meeting",
      args: {
        title: text.slice(0, 80),
        start: text,
        durationMinutes: dur ? Number(dur[1]) : 45,
        attendees: /manager/i.test(lower) ? "manager" : /anna/i.test(lower) ? "Anna" : undefined,
      },
    };
  }

  if (
    /\bremind(er| me)?\b|\bset a reminder\b|\berinner(e)?\s*mich\b|\berinnerung\b|\bdon'?t let me forget\b/i.test(
      lower,
    )
  ) {
    return {
      tool: "set_reminder",
      args: {
        text,
        when: /\btomorrow\b|\bmorgen\b/i.test(lower) ? "tomorrow" : "soon",
      },
    };
  }

  // Named meeting prep before brand search (so “prep me for the X interview” isn’t search_email)
  if (/\b(prep(?: me)? for|brief(?:ing)?(?: me)? for|meeting brief)\b/i.test(lower)) {
    return { tool: "general_chat", args: { replyHint: "meeting_prep" } };
  }

  // Word boundaries — don’t let “camp” match inside “campaign”.
  if (
    /\b(federation|camp|nominier|nike|apex(?:wear)?|hydro|interview|media|sagte|contract)\b/i.test(
      lower,
    )
  ) {
    const q =
      lower.match(
        /\b(federation|camp|nominier|nike|apex(?:wear)?|hydro|interview|media|contract)\b/i,
      )?.[0] ?? text;
    return { tool: "search_email", args: { query: q } };
  }

  // "search X" / bare brand queries
  if (/^search\s+\S+/i.test(lower)) {
    return { tool: "search_email", args: { query: text.replace(/^search\s+/i, "") } };
  }

  return { tool: "general_chat", args: { replyHint: text.slice(0, 120) } };
}
