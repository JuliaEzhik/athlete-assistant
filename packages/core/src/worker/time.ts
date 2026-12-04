/** Europe/Berlin-aware calendar helpers (no UTC day boundaries). */

export const DEFAULT_TZ = "Europe/Berlin";

export type LocalParts = {
  year: number;
  month: number; // 1–12
  day: number;
  hour: number;
  minute: number;
  weekday: string; // short en, e.g. Thu
};

const partsFmt = (tz: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  });

/** Calendar / clock parts of `date` in `tz`. */
export function localPartsInTz(date: Date, tz: string = DEFAULT_TZ): LocalParts {
  const bag: Record<string, string> = {};
  for (const p of partsFmt(tz).formatToParts(date)) {
    if (p.type !== "literal") bag[p.type] = p.value;
  }
  return {
    year: Number(bag.year),
    month: Number(bag.month),
    day: Number(bag.day),
    hour: Number(bag.hour),
    minute: Number(bag.minute),
    weekday: bag.weekday ?? "",
  };
}

/** YYYY-MM-DD in `tz`. */
export function localDateInTz(date: Date, tz: string = DEFAULT_TZ): string {
  const p = localPartsInTz(date, tz);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Format an instant in `tz` (default Berlin). */
export function formatInTz(
  date: Date | string,
  options: Intl.DateTimeFormatOptions,
  tz: string = DEFAULT_TZ,
): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return d.toLocaleString("en-GB", { timeZone: tz, ...options });
}

export function formatTimeInTz(date: Date | string, tz: string = DEFAULT_TZ): string {
  return formatInTz(date, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, tz);
}

/**
 * Convert a wall-clock local time in `tz` to a UTC `Date`.
 * Iteratively corrects for DST offset.
 */
export function zonedLocalToUtc(
  year: number,
  month: number, // 1–12
  day: number,
  hour = 12,
  minute = 0,
  tz: string = DEFAULT_TZ,
): Date {
  let guess = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
  for (let i = 0; i < 4; i++) {
    const p = localPartsInTz(guess, tz);
    const asUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0);
    const wantedMs = Date.UTC(year, month - 1, day, hour, minute, 0);
    const delta = wantedMs - asUtcMs;
    if (delta === 0) break;
    guess = new Date(guess.getTime() + delta);
  }
  return guess;
}

/** Add calendar days to a YYYY-MM-DD (Gregorian, no TZ). */
export function addDaysToIsoDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const utc = new Date(Date.UTC(y!, m! - 1, d! + days));
  return `${utc.getUTCFullYear()}-${String(utc.getUTCMonth() + 1).padStart(2, "0")}-${String(utc.getUTCDate()).padStart(2, "0")}`;
}

/** Start/end instants for the Berlin calendar day containing `date` (or of `isoDate`). */
export function dayBoundsInTz(
  date: Date | string,
  tz: string = DEFAULT_TZ,
): { start: Date; end: Date; isoDate: string } {
  const isoDate = typeof date === "string" && /^\d{4}-\d{2}-\d{2}/.test(date)
    ? date.slice(0, 10)
    : localDateInTz(typeof date === "string" ? new Date(date) : date, tz);
  const [y, m, d] = isoDate.split("-").map(Number);
  const start = zonedLocalToUtc(y!, m!, d!, 0, 0, tz);
  const next = addDaysToIsoDate(isoDate, 1);
  const [ny, nm, nd] = next.split("-").map(Number);
  const end = zonedLocalToUtc(ny!, nm!, nd!, 0, 0, tz);
  return { start, end, isoDate };
}

/** Weekday 0=Sun … 6=Sat for the calendar date in `tz`. */
export function weekdayInTz(date: Date, tz: string = DEFAULT_TZ): number {
  const iso = localDateInTz(date, tz);
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
}

/** Next occurrence of weekday (0=Sun…6=Sat) strictly after today in `tz`, as YYYY-MM-DD. */
export function nextWeekdayIso(now: Date, targetDow: number, tz: string = DEFAULT_TZ): string {
  const todayIso = localDateInTz(now, tz);
  const todayDow = weekdayInTz(now, tz);
  let delta = (targetDow - todayDow + 7) % 7;
  if (delta === 0) delta = 7;
  return addDaysToIsoDate(todayIso, delta);
}

/** Most recent occurrence of weekday (0=Sun…6=Sat) strictly before today in `tz`. */
export function previousWeekdayIso(now: Date, targetDow: number, tz: string = DEFAULT_TZ): string {
  const todayIso = localDateInTz(now, tz);
  const todayDow = weekdayInTz(now, tz);
  let delta = (todayDow - targetDow + 7) % 7;
  if (delta === 0) delta = 7;
  return addDaysToIsoDate(todayIso, -delta);
}
