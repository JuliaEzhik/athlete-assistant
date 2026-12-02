/**
 * Demo helper: move the federation squad meeting (same id, new time) in fixtures.
 *
 *   npm run simulate:reschedule
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NormalizedEvent } from "../packages/core/src/schemas.ts";
import { FIXTURES_DIR } from "./lib/writeFixtures.ts";

const eventsPath = join(FIXTURES_DIR, "microsoft.events.json");
const events = JSON.parse(readFileSync(eventsPath, "utf8")) as NormalizedEvent[];
const idx = events.findIndex((e) => e.sourceEventId === "ms_evt_squad");
if (idx < 0) {
  console.error("ms_evt_squad not found — run npm run seed first");
  process.exit(1);
}

const prev = { ...events[idx] };
const start = new Date(prev.start);
const oldHour = start.toISOString();
// Bump +30 minutes and sequence for a visible reschedule
start.setUTCMinutes(start.getUTCMinutes() + 30);
const end = new Date(start.getTime() + 60 * 60_000);
events[idx] = {
  ...prev,
  start: start.toISOString(),
  end: end.toISOString(),
  sequence: prev.sequence + 1,
  lastModified: new Date().toISOString(),
  title: prev.title,
};

writeFileSync(eventsPath, JSON.stringify(events, null, 2));
writeFileSync(
  join(FIXTURES_DIR, "simulate-reschedule.last.json"),
  JSON.stringify(
    {
      sourceEventId: prev.sourceEventId,
      from: oldHour,
      to: events[idx].start,
      note: `moved from ${oldHour} to ${events[idx].start}`,
      sequence: events[idx].sequence,
    },
    null,
    2,
  ),
);

console.log(`Rescheduled ${prev.sourceEventId}`);
console.log(`moved from ${oldHour} to ${events[idx].start}`);
