import type { ReminderDefaults, ReminderDoc } from "../model.ts";
import type { NormalizedEvent } from "../schemas.ts";
import { DEFAULT_SETTINGS } from "../model.ts";

export interface ReminderPlanInput {
  events: NormalizedEvent[];
  todos?: Array<{ id: string; title: string }>;
  settings?: ReminderDefaults;
  /** Day to schedule todo fires (UTC date). */
  day?: Date;
  now?: Date;
}

function atTimeOnDay(day: Date, hhmm: string): Date {
  const [h, m] = hhmm.split(":").map((x) => Number(x));
  const d = new Date(day);
  d.setUTCHours(h || 0, m || 0, 0, 0);
  return d;
}

function isOnline(event: NormalizedEvent): boolean {
  return Boolean(event.onlineMeetingUrl) || /teams|zoom|meet\.google|online/i.test(event.location ?? "");
}

/**
 * Build reminder docs for upcoming meetings + daily todo times.
 * DND: skip fires that land inside another meeting window.
 */
export function planReminders(input: ReminderPlanInput): ReminderDoc[] {
  const settings = input.settings ?? DEFAULT_SETTINGS.reminders;
  if (!settings.masterEnabled) return [];

  const now = input.now ?? new Date();
  const day = input.day ?? now;
  const out: ReminderDoc[] = [];

  const activeMeetings = input.events.filter((e) => e.status !== "cancelled");

  for (const event of activeMeetings) {
    const start = new Date(event.start).getTime();
    if (start <= now.getTime()) continue;
    const minutesBefore = isOnline(event)
      ? settings.onlineMeetingMinutesBefore
      : settings.onsiteMeetingMinutesBefore;
    const fireAt = new Date(start - minutesBefore * 60_000);
    if (fireAt.getTime() <= now.getTime()) continue;
    if (settings.doNotDisturbDuringMeetings && isInsideMeeting(fireAt, activeMeetings, event.sourceEventId)) {
      continue;
    }
    out.push({
      kind: "meeting",
      fireAt: fireAt.toISOString(),
      target: event.sourceEventId,
      status: "scheduled",
    });
  }

  for (const todo of input.todos ?? []) {
    for (const t of settings.todoTimes) {
      const fireAt = atTimeOnDay(day, t);
      if (fireAt.getTime() <= now.getTime()) continue;
      if (settings.doNotDisturbDuringMeetings && isInsideMeeting(fireAt, activeMeetings)) {
        continue;
      }
      out.push({
        kind: "todo",
        fireAt: fireAt.toISOString(),
        target: todo.id,
        status: "scheduled",
      });
    }
  }

  return out.sort((a, b) => a.fireAt.localeCompare(b.fireAt));
}

function isInsideMeeting(when: Date, events: NormalizedEvent[], excludeId?: string): boolean {
  const t = when.getTime();
  return events.some((e) => {
    if (excludeId && e.sourceEventId === excludeId) return false;
    // All-day blocks shouldn't suppress timed reminders
    if (e.isAllDay) return false;
    const s = new Date(e.start).getTime();
    const end = new Date(e.end).getTime();
    return t >= s && t < end;
  });
}

export function markReminderDone(doc: ReminderDoc, now: Date = new Date()): ReminderDoc {
  return { ...doc, status: "done", doneAt: now.toISOString() };
}
