/**
 * Resolve casual deadline phrases ("by Friday", "bis Montag") to YYYY-MM-DD
 * relative to a message's receivedAt (Europe/Berlin).
 */

import {
  DEFAULT_TZ,
  addDaysToIsoDate,
  localDateInTz,
  nextWeekdayIso,
} from "../time.ts";

const WEEKDAY_NAME: Record<string, number> = {
  sunday: 0,
  sun: 0,
  sonntag: 0,
  monday: 1,
  mon: 1,
  montag: 1,
  tuesday: 2,
  tue: 2,
  dienstag: 2,
  wednesday: 3,
  wed: 3,
  mittwoch: 3,
  thursday: 4,
  thu: 4,
  donnerstag: 4,
  friday: 5,
  fri: 5,
  freitag: 5,
  saturday: 6,
  sat: 6,
  samstag: 6,
};

/** Best-effort ISO due date from free-text deadline relative to `anchor`. */
export function resolveDeadlineTextToIso(
  raw: string,
  anchor: Date,
  tz = DEFAULT_TZ,
): string | null {
  const t = raw.toLowerCase().trim();
  if (!t) return null;

  const iso = t.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  const dotted = t.match(/\b(\d{1,2})[./](\d{1,2})(?:[./](20\d{2}|\d{2}))?\b/);
  if (dotted) {
    const day = Number(dotted[1]);
    const month = Number(dotted[2]) - 1;
    let year = dotted[3]
      ? Number(dotted[3].length === 2 ? `20${dotted[3]}` : dotted[3])
      : localDateInTz(anchor, tz).slice(0, 4);
    year = Number(year);
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31) {
      return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  for (const [name, dow] of Object.entries(WEEKDAY_NAME)) {
    if (new RegExp(`\\b${name}\\b`, "i").test(t)) {
      // Prefer the next occurrence from the message day (typical "by Friday").
      return nextWeekdayIso(anchor, dow, tz);
    }
  }

  if (/\btoday\b|\bheute\b/.test(t)) return localDateInTz(anchor, tz);
  if (/\btomorrow\b|\bmorgen\b/.test(t)) {
    return addDaysToIsoDate(localDateInTz(anchor, tz), 1);
  }

  return null;
}

/** True if due ISO falls in [from, to], or was mentioned and still open (due >= from). */
export function deadlineInRecapWindow(
  dueIso: string | null,
  rangeStart: string,
  rangeEnd: string,
  mentionedInRange: boolean,
): boolean {
  if (!dueIso) return mentionedInRange;
  if (dueIso >= rangeStart && dueIso <= rangeEnd) return true;
  // Still open deadline that was mentioned in the window
  if (mentionedInRange && dueIso >= rangeStart) return true;
  return false;
}

export function formatDeadlineDay(iso: string, tz = DEFAULT_TZ): string {
  const [y, m, d] = iso.split("-").map(Number);
  const day = new Date(Date.UTC(y!, m! - 1, d!, 12, 0, 0));
  return day.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: tz,
  });
}
