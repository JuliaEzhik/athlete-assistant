/**
 * Post-create meeting edits — “make a duration 1 hour”, move, add attendee, rename.
 * Mirrors Gmail lastResult follow-ups for the event she just created.
 */

import type { ClarifyOption, NormalizedEvent } from "../schemas.ts";
import type { ActionCard } from "../schemas.ts";
import type { AssistantContext } from "./assistantTypes.ts";
import type { AssistantTurnResult } from "./assistantTypes.ts";
import { findFreeSlots } from "./scheduleMeeting.ts";
import {
  DEFAULT_TZ,
  formatInTz,
  formatTimeInTz,
  zonedLocalToUtc,
} from "./time.ts";
import { normalizeIntentText, parseDurationMinutes } from "./tools/regexFallback.ts";

export type LastCreatedEventAttendee = { name: string; email?: string };

export type LastCreatedEvent = {
  id?: string;
  title: string;
  start: string; // ISO UTC
  end: string; // ISO UTC
  durationMinutes: number;
  attendees: LastCreatedEventAttendee[];
  date: string; // YYYY-MM-DD Berlin
  createdAt: string;
  approved: boolean;
  /** Pending create_event action id when not yet approved. */
  pendingActionId?: string;
};

export type EditEventChange =
  | "duration"
  | "move"
  | "add_attendee"
  | "rename"
  | "location"
  | "clarify"
  | "extend_anyway"
  | "move_to_free"
  | "keep_as_is"
  | "pick_slot";

export type ParsedEditEvent = {
  change: EditEventChange;
  durationMinutes?: number;
  newStartHhmm?: string;
  attendee?: string;
  newTitle?: string;
  location?: string;
};

function de(text: string): boolean {
  return /\b(der|die|das|und|für|heute|morgen|termin|dauer|stunde|verschieb|länger|nenn|füg|änder)\b/i.test(
    text,
  );
}

/** True when text looks like an edit of the last created meeting. */
export function isPostCreateEditAsk(text: string): boolean {
  const t = normalizeIntentText(text);
  if (!t) return false;
  if (
    /^(extend_anyway|move_to_free|keep_as_is|trotzdem verlängern|so lassen)[.!?]*$/i.test(t)
  ) {
    return true;
  }
  if (/^\d{1,2}:\d{2}$/.test(t.trim())) return true; // slot chip after move_to_free
  if (
    /make (a |the )?duration|change (the )?duration|extend|länger|laenger|verläng|verlaeng|dauer|mach(e)? die dauer/i.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /make it|mach (es|ihn|sie)|extend (it )?to|verläng|verlaeng/i.test(t) &&
    parseDurationMinutes(t)
  ) {
    return true;
  }
  if (/\b(move (it )?to|verschieb(en)?|verschiebe)\b/i.test(t)) return true;
  if (/\b(add |füg |fueg |mit )\b/i.test(t) && /\b[a-zäöü]{2,}/i.test(t)) {
    if (/\b(add|füg|fueg)\b/i.test(t)) return true;
  }
  if (/\b(rename|nenn(e)? es|titel:|title:)\b/i.test(t)) return true;
  if (/^(change it|change that|änder das|aendere das|ändere das|ändern)[.!?]*$/i.test(t)) {
    return true;
  }
  if (/\b(make it longer|länger machen|mach (es )?länger)\b/i.test(t)) return true;
  return false;
}

export function parseEditEventIntent(text: string): ParsedEditEvent | null {
  const lower = normalizeIntentText(text);
  if (!lower) return null;

  if (/^(extend_anyway|trotzdem verlängern|trotzdem verlaengern)[.!?]*$/i.test(lower)) {
    return { change: "extend_anyway" };
  }
  if (
    /^(move_to_free|move to a free|in einen freien|freien .+ slot)[.!?]*$/i.test(lower) ||
    /\bmove to a free 1[- ]?hour slot\b/i.test(lower) ||
    /\bin einen freien .+ slot verschieben\b/i.test(lower)
  ) {
    return { change: "move_to_free" };
  }
  if (/^(keep_as_is|keep as is|so lassen)[.!?]*$/i.test(lower)) {
    return { change: "keep_as_is" };
  }
  const slotOnly = lower.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (slotOnly) {
    return {
      change: "pick_slot",
      newStartHhmm: `${String(Number(slotOnly[1])).padStart(2, "0")}:${slotOnly[2]}`,
    };
  }

  if (/^(change it|change that|änder das|aendere das|ändere das|ändern)[.!?]*$/i.test(lower)) {
    return { change: "clarify" };
  }
  if (/\b(make it longer|länger machen|mach (es )?länger)\b/i.test(lower) && !parseDurationMinutes(lower)) {
    return { change: "clarify" };
  }

  const dur = parseDurationMinutes(lower);
  if (
    dur != null &&
    (/duration|dauer|extend|verläng|verlaeng|make it|mach |länger|laenger|hour|stunde|\bmin\b/i.test(
      lower,
    ) ||
      /\bmake a duration\b/i.test(lower) ||
      /\bmach(e)? die dauer\b/i.test(lower))
  ) {
    return { change: "duration", durationMinutes: dur };
  }
  if (dur != null && /make it|extend|verläng|verlaeng/i.test(lower)) {
    return { change: "duration", durationMinutes: dur };
  }

  const move =
    lower.match(/\b(?:move(?:\s+it)?\s+to|verschieb(?:e|en)?(?:\s+es)?\s+auf)\s+(.+)$/i) ||
    lower.match(/\b(?:to|auf)\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm|uhr)?)\b/i);
  if (/\b(move|verschieb)/i.test(lower) && (move || /\d/.test(lower))) {
    const clock = resolveEditClock(lower);
    if (clock) return { change: "move", newStartHhmm: clock };
  }

  // Preserve original casing for the new title
  const renameOrig = text.match(
    /\b(?:rename(?:\s+it)?\s+to|nenn(?:e)?\s+es|titel:|title:)\s+["']?(.+?)["']?\s*$/i,
  );
  if (renameOrig?.[1]) {
    return { change: "rename", newTitle: renameOrig[1].trim().slice(0, 120) };
  }

  const add =
    lower.match(/\b(?:add|füg(?:e)?|fueg(?:e)?)\s+([a-zäöü][a-zäöüß.\-]+(?:\s+[a-zäöü][a-zäöüß.\-]+)?)\b/i) ||
    lower.match(/\bmit\s+([a-zäöü][a-zäöüß.\-]+)\b/i);
  if (add?.[1] && /\b(add|füg|fueg)\b/i.test(lower)) {
    const name = add[1].trim().replace(/\s+hinzu$/i, "");
    if (name && !/^(it|es|das|the)$/i.test(name)) {
      return { change: "add_attendee", attendee: name };
    }
  }

  return null;
}

function resolveEditClock(lower: string): string | undefined {
  const hm = lower.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (hm) return `${hm[1]!.padStart(2, "0")}:${hm[2]}`;
  const ampm = lower.match(/\b([01]?\d)\s*(am|pm)\b/i);
  if (ampm) {
    let h = Number(ampm[1]);
    const ap = ampm[2]!.toLowerCase();
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    return `${String(h).padStart(2, "0")}:00`;
  }
  const uhr = lower.match(/\b([01]?\d|2[0-3])\s*uhr\b/i);
  if (uhr) return `${uhr[1]!.padStart(2, "0")}:00`;
  return undefined;
}

function sameEvent(
  ev: NormalizedEvent,
  created: LastCreatedEvent,
): boolean {
  if (created.id && ev.sourceEventId === created.id) return true;
  const startMs = new Date(created.start).getTime();
  const evStart = new Date(ev.start).getTime();
  return (
    Math.abs(startMs - evStart) <= 60_000 &&
    ev.title.trim().toLowerCase() === created.title.trim().toLowerCase()
  );
}

function findClash(
  events: NormalizedEvent[],
  startIso: string,
  endIso: string,
  created: LastCreatedEvent,
): NormalizedEvent | undefined {
  const s = new Date(startIso).getTime();
  const e = new Date(endIso).getTime();
  return events.find((ev) => {
    if (ev.status === "cancelled" || ev.isAllDay) return false;
    if (sameEvent(ev, created)) return false;
    const es = new Date(ev.start).getTime();
    const ee = new Date(ev.end).getTime();
    return s < ee && e > es;
  });
}

function resolvePerson(
  name: string,
  ctx: AssistantContext,
): LastCreatedEventAttendee {
  const lower = name.toLowerCase();
  for (const p of ctx.people ?? []) {
    if (p.names.some((n) => n.toLowerCase() === lower || n.toLowerCase().includes(lower))) {
      return { name: p.names[0] ?? name, email: p.emails[0] };
    }
  }
  return { name };
}

function updateEventCard(input: {
  eventId: string;
  title: string;
  start: string;
  end: string;
  durationMinutes: number;
  attendees?: string[];
  summary?: string;
}): ActionCard {
  return {
    type: "update_event",
    title: `Update “${input.title}”`,
    summary:
      input.summary ??
      `${input.durationMinutes} min · ${formatTimeInTz(input.start)}–${formatTimeInTz(input.end)}`,
    payload: {
      eventId: input.eventId,
      title: input.title,
      start: input.start,
      end: input.end,
      durationMinutes: input.durationMinutes,
      ...(input.attendees ? { attendees: input.attendees } : {}),
    },
    status: "proposed",
    sources: [input.eventId],
    viaAgent: "scheduler",
  };
}

function createEventCard(input: {
  title: string;
  start: string;
  end: string;
  durationMinutes: number;
  attendees?: string[];
}): ActionCard {
  const attendees = (input.attendees ?? []).filter((s) =>
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(s.trim()),
  );
  return {
    type: "create_event",
    title: input.title,
    summary: `${input.durationMinutes} min · ${formatTimeInTz(input.start)}–${formatTimeInTz(input.end)} · Google Calendar`,
    payload: {
      title: input.title,
      start: input.start,
      end: input.end,
      timeZone: "Europe/Berlin",
      durationMinutes: input.durationMinutes,
      provider: "google",
      calendar: "google",
      attendees,
    },
    status: "proposed",
    sources: [],
    viaAgent: "scheduler",
  };
}

function conflictChips(langDe: boolean, durationMinutes: number): ClarifyOption[] {
  return langDe
    ? [
        { label: "Trotzdem verlängern", value: "extend_anyway" },
        {
          label: `In einen freien ${durationMinutes}-Min-Slot verschieben`,
          value: "move_to_free",
        },
        { label: "So lassen", value: "keep_as_is" },
      ]
    : [
        { label: "Extend anyway", value: "extend_anyway" },
        {
          label: `Move to a free ${durationMinutes}-min slot`,
          value: "move_to_free",
        },
        { label: "Keep as is", value: "keep_as_is" },
      ];
}

function dayLabel(isoStart: string, tz: string): string {
  return formatInTz(isoStart, { weekday: "short", day: "numeric", month: "short" }, tz);
}

/** Build LastCreatedEvent from a confirmed meeting draft. */
export function lastCreatedFromDraft(input: {
  title: string;
  date: string;
  startHhmm: string;
  durationMinutes: number;
  attendees: LastCreatedEventAttendee[];
  tz?: string;
  approved?: boolean;
}): LastCreatedEvent {
  const tz = input.tz ?? DEFAULT_TZ;
  const [hh, mm] = input.startHhmm.split(":").map(Number);
  const [y, m, d] = input.date.split("-").map(Number);
  const startDt = zonedLocalToUtc(y!, m!, d!, hh!, mm!, tz);
  const endDt = new Date(startDt.getTime() + input.durationMinutes * 60_000);
  return {
    title: input.title,
    start: startDt.toISOString(),
    end: endDt.toISOString(),
    durationMinutes: input.durationMinutes,
    attendees: input.attendees,
    date: input.date,
    createdAt: new Date().toISOString(),
    approved: input.approved ?? false,
  };
}

export function formatLastCreatedEventPromptLine(
  ev: LastCreatedEvent,
  tz = DEFAULT_TZ,
): string {
  const when = `${dayLabel(ev.start, tz)} ${formatTimeInTz(ev.start, tz)}–${formatTimeInTz(ev.end, tz)} (${ev.durationMinutes} min)`;
  const who = ev.attendees.length
    ? ` · with ${ev.attendees.map((a) => a.name).join(", ")}`
    : "";
  const id = ev.id ? `id=${ev.id}` : "id=(pending)";
  return `${id} · “${ev.title}” · ${when}${who} · approved: ${ev.approved ? "yes" : "no"}`;
}

export function runEditEvent(
  userText: string,
  ctx: AssistantContext,
  created: LastCreatedEvent,
  parsed?: ParsedEditEvent | null,
): AssistantTurnResult {
  const langDe = de(userText);
  const tz = ctx.timeZone ?? DEFAULT_TZ;
  const intent = parsed ?? parseEditEventIntent(userText);
  const eventId = created.id || ctx.focus?.focusedEventId || `pending_${created.date}_${formatTimeInTz(created.start, tz)}`;

  if (!intent || intent.change === "clarify") {
    return {
      message: {
        role: "assistant",
        text: langDe
          ? `Was soll ich an „${created.title}“ ändern — Dauer, Zeit, Teilnehmer oder Titel?`
          : `What should I change on “${created.title}” — duration, time, attendees or title?`,
        clarifyOptions: langDe
          ? [
              { label: "Dauer", value: "make a duration 1 hour" },
              { label: "Zeit", value: "move it to 3pm" },
              { label: "Teilnehmer", value: "add Anna" },
              { label: "Titel", value: "rename to " },
            ].slice(0, 3)
          : [
              { label: "Duration", value: "make a duration 1 hour" },
              { label: "Time", value: "move it to 3pm" },
              { label: "Attendees", value: "add Anna" },
            ],
      },
      actionCards: [],
      toolUsed: "edit_event",
      viaAgent: "scheduler",
      routeSource: "orchestrator",
      lastCreatedEvent: created,
    };
  }

  if (intent.change === "keep_as_is") {
    return {
      message: {
        role: "assistant",
        text: langDe
          ? `Alles klar — „${created.title}“ bleibt wie es ist.`
          : `Okay — leaving “${created.title}” as is.`,
      },
      actionCards: [],
      toolUsed: "edit_event",
      viaAgent: "scheduler",
      routeSource: "orchestrator",
      lastCreatedEvent: created,
    };
  }

  if (intent.change === "rename" && intent.newTitle) {
    const card = updateEventCard({
      eventId,
      title: intent.newTitle,
      start: created.start,
      end: created.end,
      durationMinutes: created.durationMinutes,
      attendees: created.attendees.map((a) => a.email || a.name),
      summary: `Rename to “${intent.newTitle}”`,
    });
    if (!created.approved) {
      const create = createEventCard({
        title: intent.newTitle,
        start: created.start,
        end: created.end,
        durationMinutes: created.durationMinutes,
        attendees: created.attendees.map((a) => a.email || a.name),
      });
      return {
        message: {
          role: "assistant",
          text: langDe
            ? `Titel wird „${intent.newTitle}“ — der ausstehende Create-Vorschlag ist aktualisiert.`
            : `Title becomes “${intent.newTitle}” — I've updated the pending create card.`,
        },
        actionCards: [create],
        toolUsed: "edit_event",
        viaAgent: "scheduler",
        routeSource: "orchestrator",
        lastCreatedEvent: { ...created, title: intent.newTitle },
      };
    }
    return {
      message: {
        role: "assistant",
        text: langDe
          ? `Ich habe „${created.title}“ → „${intent.newTitle}“ vorbereitet — Approve zum Speichern.`
          : `I've prepared renaming “${created.title}” to “${intent.newTitle}” — Approve to save.`,
      },
      actionCards: [card],
      toolUsed: "edit_event",
      viaAgent: "scheduler",
      routeSource: "orchestrator",
      lastCreatedEvent: created,
    };
  }

  if (intent.change === "add_attendee" && intent.attendee) {
    const person = resolvePerson(intent.attendee, ctx);
    const nextAttendees = [...created.attendees];
    if (!nextAttendees.some((a) => a.name.toLowerCase() === person.name.toLowerCase())) {
      nextAttendees.push(person);
    }
    const attendeePayload = nextAttendees.map((a) => a.email || a.name);
    if (!created.approved) {
      const create = createEventCard({
        title: created.title,
        start: created.start,
        end: created.end,
        durationMinutes: created.durationMinutes,
        attendees: attendeePayload,
      });
      return {
        message: {
          role: "assistant",
          text: langDe
            ? `„${person.name}“ ist dabei — Create-Vorschlag aktualisiert.`
            : `Added ${person.name} — pending create card updated.`,
        },
        actionCards: [create],
        toolUsed: "edit_event",
        viaAgent: "scheduler",
        routeSource: "orchestrator",
        lastCreatedEvent: { ...created, attendees: nextAttendees },
      };
    }
    const card = updateEventCard({
      eventId,
      title: created.title,
      start: created.start,
      end: created.end,
      durationMinutes: created.durationMinutes,
      attendees: attendeePayload,
      summary: `Add ${person.name}`,
    });
    return {
      message: {
        role: "assistant",
        text: langDe
          ? `Ich füge „${person.name}“ zu „${created.title}“ hinzu — Approve zum Speichern.`
          : `I'll add ${person.name} to “${created.title}” — Approve to save.`,
      },
      actionCards: [card],
      toolUsed: "edit_event",
      viaAgent: "scheduler",
      routeSource: "orchestrator",
      lastCreatedEvent: created,
    };
  }

  // Duration / move / extend_anyway / move_to_free / pick_slot
  if (intent.change === "duration" && intent.durationMinutes != null) {
    const durationMinutes = intent.durationMinutes;
    if (durationMinutes === created.durationMinutes) {
      return {
        message: {
          role: "assistant",
          text: langDe
            ? `Es ist schon ${durationMinutes} Min.`
            : `It's already ${durationMinutes} min.`,
        },
        actionCards: [],
        toolUsed: "edit_event",
        viaAgent: "scheduler",
        routeSource: "orchestrator",
        lastCreatedEvent: created,
      };
    }
    const newEnd = new Date(
      new Date(created.start).getTime() + durationMinutes * 60_000,
    ).toISOString();
    return proposeDurationOrMove({
      created,
      ctx,
      langDe,
      tz,
      eventId,
      newStart: created.start,
      newEnd,
      durationMinutes,
      forceExtend: false,
    });
  }

  if (intent.change === "extend_anyway") {
    const dur =
      parseDurationMinutes(userText) ??
      // fall back to pending clarify / assume 60 if last ask was 1 hour
      Math.max(60, created.durationMinutes + 30);
    const pendingDur =
      (ctx.focus?.pendingClarification &&
        typeof ctx.focus.pendingClarification !== "string" &&
        Number(ctx.focus.pendingClarification.partialArgs?.durationMinutes)) ||
      dur;
    const duration = Number(pendingDur) || 60;
    const newEnd = new Date(
      new Date(created.start).getTime() + duration * 60_000,
    ).toISOString();
    return proposeDurationOrMove({
      created,
      ctx,
      langDe,
      tz,
      eventId,
      newStart: created.start,
      newEnd,
      durationMinutes: duration,
      forceExtend: true,
    });
  }

  if (intent.change === "move_to_free") {
    const duration =
      (ctx.focus?.pendingClarification &&
        typeof ctx.focus.pendingClarification !== "string" &&
        Number(ctx.focus.pendingClarification.partialArgs?.durationMinutes)) ||
      created.durationMinutes;
    const slots = findFreeSlots({
      events: ctx.events.filter((e) => !sameEvent(e, created)),
      now: ctx.now ?? new Date(),
      durationMinutes: Number(duration) || created.durationMinutes,
      targetDateIso: created.date,
      count: 3,
    });
    const starts = slots.map((s) => formatTimeInTz(s.start, tz));
    if (!starts.length) {
      return {
        message: {
          role: "assistant",
          text: langDe
            ? "Heute sehe ich keinen freien Slot in dieser Länge."
            : "I don't see a free slot of that length today.",
        },
        actionCards: [],
        toolUsed: "edit_event",
        viaAgent: "scheduler",
        routeSource: "orchestrator",
        lastCreatedEvent: created,
      };
    }
    return {
      message: {
        role: "assistant",
        text: langDe
          ? `Freie ${duration}-Min-Slots heute: ${starts.join(", ")} — welche Zeit?`
          : `Free ${duration}-min slots today: ${starts.join(", ")} — which time?`,
        clarifyOptions: starts.map((t) => ({ label: t, value: t })),
      },
      actionCards: [],
      toolUsed: "edit_event",
      viaAgent: "scheduler",
      routeSource: "orchestrator",
      lastCreatedEvent: created,
      pendingClarification: {
        question: langDe ? "Welche Zeit?" : "Which time?",
        options: starts.map((t) => ({ label: t, value: t })),
        forTool: "edit_event",
        missingSlot: "new_time",
        partialArgs: {
          change: "pick_slot",
          durationMinutes: Number(duration) || created.durationMinutes,
          eventId,
        },
      },
    };
  }

  if (
    (intent.change === "move" || intent.change === "pick_slot") &&
    intent.newStartHhmm
  ) {
    const fromPending =
      ctx.focus?.pendingClarification &&
      typeof ctx.focus.pendingClarification !== "string"
        ? Number(ctx.focus.pendingClarification.partialArgs?.durationMinutes)
        : undefined;
    const duration = intent.durationMinutes ?? fromPending ?? created.durationMinutes;
    const [y, m, d] = created.date.split("-").map(Number);
    const [hh, mm] = intent.newStartHhmm.split(":").map(Number);
    const newStartDt = zonedLocalToUtc(y!, m!, d!, hh!, mm!, tz);
    const newEndDt = new Date(newStartDt.getTime() + Number(duration) * 60_000);
    return proposeDurationOrMove({
      created,
      ctx,
      langDe,
      tz,
      eventId,
      newStart: newStartDt.toISOString(),
      newEnd: newEndDt.toISOString(),
      durationMinutes: Number(duration),
      forceExtend: intent.change === "pick_slot",
      isMove: true,
    });
  }

  return {
    message: {
      role: "assistant",
      text: langDe
        ? `Was soll ich an „${created.title}“ ändern — Dauer, Zeit, Teilnehmer oder Titel?`
        : `What should I change on “${created.title}” — duration, time, attendees or title?`,
      clarifyOptions: conflictChips(langDe, created.durationMinutes).slice(0, 3),
    },
    actionCards: [],
    toolUsed: "edit_event",
    viaAgent: "scheduler",
    routeSource: "orchestrator",
    lastCreatedEvent: created,
  };
}

function proposeDurationOrMove(input: {
  created: LastCreatedEvent;
  ctx: AssistantContext;
  langDe: boolean;
  tz: string;
  eventId: string;
  newStart: string;
  newEnd: string;
  durationMinutes: number;
  forceExtend: boolean;
  isMove?: boolean;
}): AssistantTurnResult {
  const { created, ctx, langDe, tz, eventId, newStart, newEnd, durationMinutes, forceExtend, isMove } =
    input;
  const clash = forceExtend
    ? undefined
    : findClash(ctx.events, newStart, newEnd, created);

  if (clash) {
    const clashStart = formatTimeInTz(clash.start, tz);
    const clashEnd = formatTimeInTz(clash.end, tz);
    return {
      message: {
        role: "assistant",
        text: langDe
          ? `„${clash.title}“ liegt schon ${clashStart}–${clashEnd}. Was soll ich tun?`
          : `“${clash.title}” is already at ${clashStart}–${clashEnd}. What should I do?`,
        clarifyOptions: conflictChips(langDe, durationMinutes),
      },
      actionCards: [],
      toolUsed: "edit_event",
      viaAgent: "scheduler",
      routeSource: "orchestrator",
      lastCreatedEvent: created,
      pendingClarification: {
        question: langDe ? "Was soll ich tun?" : "What should I do?",
        options: conflictChips(langDe, durationMinutes),
        forTool: "edit_event",
        partialArgs: {
          change: "duration",
          durationMinutes,
          eventId,
          newStart,
          newEnd,
        },
      },
    };
  }

  const startLabel = formatTimeInTz(newStart, tz);
  const endLabel = formatTimeInTz(newEnd, tz);
  const oldStart = formatTimeInTz(created.start, tz);
  const oldEnd = formatTimeInTz(created.end, tz);

  if (!created.approved) {
    const create = createEventCard({
      title: created.title,
      start: newStart,
      end: newEnd,
      durationMinutes,
      attendees: created.attendees.map((a) => a.email || a.name),
    });
    const nextCreated: LastCreatedEvent = {
      ...created,
      start: newStart,
      end: newEnd,
      durationMinutes,
    };
    return {
      message: {
        role: "assistant",
        text: langDe
          ? isMove
            ? `Ja — ich verschiebe „${created.title}“ auf ${startLabel}–${endLabel}. Der ausstehende Create-Vorschlag ist aktualisiert.`
            : `Ja — ich kann „${created.title}“ von ${oldStart}–${oldEnd} auf ${startLabel}–${endLabel} (${durationMinutes} Min) verlängern. Create-Vorschlag aktualisiert.`
          : isMove
            ? `Yes — I'll move “${created.title}” to ${startLabel}–${endLabel}. Pending create card updated.`
            : `Yes — I can extend “${created.title}” from ${oldStart}–${oldEnd} to ${startLabel}–${endLabel} (${durationMinutes} min). Pending create card updated.`,
      },
      actionCards: [create],
      toolUsed: "edit_event",
      viaAgent: "scheduler",
      routeSource: "orchestrator",
      lastCreatedEvent: nextCreated,
    };
  }

  const card = updateEventCard({
    eventId,
    title: created.title,
    start: newStart,
    end: newEnd,
    durationMinutes,
    attendees: created.attendees.map((a) => a.email || a.name),
  });
  return {
    message: {
      role: "assistant",
      text: langDe
        ? isMove
          ? `Ja — ich verschiebe „${created.title}“ auf ${startLabel}–${endLabel}. Approve zum Speichern.`
          : `Ja — ich kann „${created.title}“ von ${oldStart}–${oldEnd} auf ${startLabel}–${endLabel} (${durationMinutes} Min) verlängern. Approve zum Speichern.`
        : isMove
          ? `Yes — I'll move “${created.title}” to ${startLabel}–${endLabel}. Approve to update.`
          : `Yes — I can extend “${created.title}” from ${oldStart}–${oldEnd} to ${startLabel}–${endLabel} (${durationMinutes} min). Approve to update.`,
    },
    actionCards: [card],
    toolUsed: "edit_event",
    viaAgent: "scheduler",
    routeSource: "orchestrator",
    lastCreatedEvent: {
      ...created,
      start: newStart,
      end: newEnd,
      durationMinutes,
    },
  };
}
