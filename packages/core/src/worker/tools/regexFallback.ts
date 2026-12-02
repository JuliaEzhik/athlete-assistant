import type { ToolName } from "./registry.ts";

export interface RegexRoute {
  tool: ToolName;
  args: Record<string, unknown>;
}

/**
 * Offline intent fallback when the LLM call fails.
 * Prefer the LLM path in production — this is a safety net only.
 */
export function regexRouteIntent(userText: string, opts?: { contextRef?: string }): RegexRoute {
  const text = userText.trim();
  const lower = text
    .toLowerCase()
    .replace(/tmorrow/g, "tomorrow")
    .replace(/tomorow/g, "tomorrow")
    .replace(/tommorow/g, "tomorrow");

  if (
    /^(hi|hello|hey|hallo|moin|who are you)\b/.test(lower) ||
    /\byour name\b/.test(lower) ||
    /\bhallo iselle\b/.test(lower)
  ) {
    return { tool: "general_chat", args: { replyHint: "greeting" } };
  }

  // One-word noise without day → chat
  if (/^(slot|spot|time|termin)\??$/.test(lower)) {
    return { tool: "general_chat", args: { replyHint: text.slice(0, 120) } };
  }

  if (opts?.contextRef && (/reply|respond|accept|draft/i.test(lower) || lower.length < 8)) {
    return {
      tool: "search_email",
      args: { query: opts.contextRef },
    };
  }

  if (
    /urgent|today|briefing|what's up|whats up|priorit|wichtig|heute wichtig/i.test(lower)
  ) {
    return { tool: "daily_briefing", args: { date: "today" } };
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

  const hasDayHint =
    /\b(tomorrow|today|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tue|mon|wed|thu|fri|afternoon|morning|evening|next week|arvo|morgen|heute)\b/i.test(
      lower,
    );

  const wantsSlots =
    /\b(free\s*(slots?|spots?|times?)|open\s*(slots?|spots?)|availability|find .{0,40}(slot|spot|time)|frei(e[rn])?\s*(termin|zeit|slot|spot)|termini|wann hab ich zeit)\b/i.test(
      lower,
    ) ||
    (/\b(free|open|available|any|frei)\b/i.test(lower) &&
      /\b(spot|slot|time|window|termin|zeit)\b/i.test(lower) &&
      hasDayHint) ||
    (/\b(spot|slot)s?\b/i.test(lower) && hasDayHint);

  if (wantsSlots) {
    const date = /\btomorrow\b|\bmorgen\b/i.test(lower)
      ? "tomorrow"
      : /\btoday\b|\bheute\b/i.test(lower)
        ? "today"
        : /\btue\b|\btuesday\b/i.test(lower)
          ? "tuesday"
          : /\bnext week\b/i.test(lower)
            ? "next week"
            : "tomorrow";
    const partOfDay = /\barvo\b|\bafternoon\b/i.test(lower)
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
    /\b(schedule|set a meeting|book .{0,30}(meeting|call|coffee)|coffee with|meet with|meeting with|wanna schedule|want to schedule|termin .+ machen|termin mit)\b/i.test(
      lower,
    ) ||
    (/\b(meeting|call|coffee|termin)\b/i.test(lower) && hasDayHint);

  if (wantsMeeting) {
    const dur = lower.match(/(\d{1,3})\s*(min|minutes|mins)/);
    const hasTitle = /coffee|sync|call with|meeting with|mit manager/i.test(lower);
    const hasClock = /\b([01]?\d|2[0-3])[:.][0-5]\d\b/.test(lower);
    // Without a concrete clock time, collect free slots first (intake UI).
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
        attendees: /manager/i.test(lower) ? "manager" : undefined,
      },
    };
  }

  if (
    /\bremind(er| me)?\b|\bset a reminder\b|\berinner(e)?\s*mich\b|\berinnerung\b/i.test(lower)
  ) {
    return {
      tool: "set_reminder",
      args: {
        text,
        when: /\btomorrow\b|\bmorgen\b/i.test(lower) ? "tomorrow" : "soon",
      },
    };
  }

  if (/federation|camp|nominier|nike|apex|hydro|interview|media|sagte/i.test(lower)) {
    const q =
      lower.match(/federation|camp|nominier|nike|apex|hydro|interview|media/)?.[0] ?? text;
    return { tool: "search_email", args: { query: q } };
  }

  // "search X" / bare brand queries
  if (/^search\s+\S+/i.test(lower)) {
    return { tool: "search_email", args: { query: text.replace(/^search\s+/i, "") } };
  }

  return { tool: "general_chat", args: { replyHint: text.slice(0, 120) } };
}
