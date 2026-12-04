/**
 * Build 2–3 tappable clarify options from real calendar / inbox / contacts.
 */

import type { AssistantContext } from "../assistantTypes.ts";
import { addDaysToIsoDate, DEFAULT_TZ, formatTimeInTz, localDateInTz } from "../time.ts";
import type { ClarifyOption, ClarifySlot, PendingClarification } from "./clarifyTypes.ts";

function shortDay(isoStart: string, tz: string): string {
  return new Date(isoStart).toLocaleDateString("en-GB", {
    weekday: "short",
    timeZone: tz,
  });
}

/** Upcoming non-cancelled events (soonest first), capped. */
export function upcomingEvents(ctx: AssistantContext, limit = 3) {
  const now = ctx.now ?? new Date();
  return [...ctx.events]
    .filter((e) => e.status !== "cancelled" && new Date(e.end).getTime() >= now.getTime())
    .sort((a, b) => a.start.localeCompare(b.start))
    .slice(0, limit);
}

export function buildClarifyOptions(
  slot: ClarifySlot | string,
  ctx: AssistantContext,
  opts?: { nameFragment?: string; lastDate?: string },
): ClarifyOption[] {
  const tz = ctx.timeZone ?? DEFAULT_TZ;
  const now = ctx.now ?? new Date();
  const today = localDateInTz(now, tz);

  switch (slot) {
    case "event": {
      return upcomingEvents(ctx, 3).map((e) => {
        const day = shortDay(e.start, tz);
        const time = e.isAllDay ? "all-day" : formatTimeInTz(e.start, tz);
        return {
          label: `${e.title} · ${day} ${time}`,
          value: e.sourceEventId,
        };
      });
    }
    case "message":
    case "recipient": {
      const inbox = ctx.inbox?.length
        ? ctx.inbox
        : ctx.messages
            .filter((m) => !m.labels.includes("SENT"))
            .slice(0, 8)
            .map((m) => ({
              messageId: m.sourceMessageId,
              from: m.from,
              subject: m.subject,
              summary: m.snippet ?? m.subject,
              bucket: "needs_you" as const,
              deadlines: [] as string[],
              receivedAt: m.receivedAt,
            }));
      const seen = new Set<string>();
      const optsOut: ClarifyOption[] = [];
      for (const item of inbox) {
        const key = item.from.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const name = item.from.split("@")[0]?.replace(/[._]/g, " ") ?? item.from;
        optsOut.push({
          label: `${name} · ${item.subject.slice(0, 36)}`,
          value: item.messageId,
        });
        if (optsOut.length >= 3) break;
      }
      return optsOut;
    }
    case "person": {
      const people = ctx.people ?? [];
      const frag = (opts?.nameFragment ?? "").toLowerCase().trim();
      const hits = people
        .filter((p) => {
          if (!frag) return true;
          return (
            p.names.some((n) => n.toLowerCase().includes(frag)) ||
            p.emails.some((e) => e.toLowerCase().includes(frag))
          );
        })
        .slice(0, 3);
      return hits.map((p) => ({
        label: `${p.names[0] ?? p.emails[0]}${p.role ? ` · ${p.role}` : ""}`,
        value: p.emails[0] ?? p.names[0] ?? "?",
      }));
    }
    case "date": {
      const out: ClarifyOption[] = [];
      if (opts?.lastDate) {
        out.push({ label: `Last discussed · ${opts.lastDate}`, value: opts.lastDate });
      }
      out.push({ label: `Today · ${today}`, value: today });
      const tom = addDaysToIsoDate(today, 1);
      out.push({ label: `Tomorrow · ${tom}`, value: tom });
      return out.slice(0, 3);
    }
    case "time":
    case "new_time": {
      // Suggest a few fixed afternoon/morning slots as placeholders from calendar gaps.
      const day = opts?.lastDate ?? today;
      return [
        { label: `${day} · 10:00`, value: `${day}T10:00` },
        { label: `${day} · 14:00`, value: `${day}T14:00` },
        { label: `${day} · 16:00`, value: `${day}T16:00` },
      ];
    }
    case "duration":
      return [
        { label: "30 min", value: "30" },
        { label: "45 min", value: "45" },
        { label: "60 min", value: "60" },
      ];
    case "tone":
      return [
        { label: "Short", value: "short" },
        { label: "Warm", value: "warm" },
        { label: "Formal", value: "formal" },
      ];
    case "intent":
      return [
        { label: "Catch me up (yesterday)", value: "recap_yesterday" },
        { label: "Brief today", value: "brief_today" },
        { label: "Check mail", value: "check_mail" },
      ];
    default:
      return [
        { label: "Catch me up (yesterday)", value: "recap_yesterday" },
        { label: "Brief today", value: "brief_today" },
        { label: "Check mail", value: "check_mail" },
      ];
  }
}

/** Build a ready-to-return ask_clarification turn. */
export function makeAskClarification(input: {
  question: string;
  slot: ClarifySlot | string;
  ctx: AssistantContext;
  forTool?: string;
  partialArgs?: Record<string, unknown>;
  bestGuess?: string;
  utterance?: string;
  lastDate?: string;
  nameFragment?: string;
  options?: ClarifyOption[];
}): {
  question: string;
  options: ClarifyOption[];
  missing_slot: string;
  for_tool?: string;
  best_guess?: string;
  partialArgs: Record<string, unknown>;
  pending: PendingClarification;
} {
  const options =
    input.options && input.options.length >= 2
      ? input.options.slice(0, 3)
      : buildClarifyOptions(input.slot, input.ctx, {
          lastDate: input.lastDate,
          nameFragment: input.nameFragment,
        });
  const best = input.bestGuess ?? options[0]?.value;
  const ordered =
    best && options.some((o) => o.value === best)
      ? [options.find((o) => o.value === best)!, ...options.filter((o) => o.value !== best)].slice(
          0,
          3,
        )
      : options.slice(0, 3);

  return {
    question: input.question,
    options: ordered,
    missing_slot: input.slot,
    for_tool: input.forTool,
    best_guess: best,
    partialArgs: input.partialArgs ?? {},
    pending: {
      question: input.question,
      forTool: input.forTool,
      missingSlot: input.slot,
      options: ordered,
      partialArgs: input.partialArgs ?? {},
      bestGuess: best,
      askedAt: (input.ctx.now ?? new Date()).toISOString(),
      utterance: input.utterance,
    },
  };
}
