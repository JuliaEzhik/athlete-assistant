/**
 * Demo helper: inject a *new* Microsoft invitation into generated fixtures.
 * Run during the live demo after the baseline seed.
 *
 *   npm run simulate:invite
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { NormalizedEvent, NormalizedMessage } from "../packages/core/src/schemas.ts";
import { FIXTURES_DIR } from "./lib/writeFixtures.ts";

const now = new Date();
const start = new Date(now.getTime() + 5 * 24 * 3600_000);
start.setUTCHours(13, 0, 0, 0);
const end = new Date(start.getTime() + 3600_000);

const eventId = `ms_evt_live_${Date.now()}`;
const iCalUID = `${eventId}@federation-sport.example`;

const event: NormalizedEvent = {
  source: "microsoft",
  accountId: "acc_microsoft",
  sourceEventId: eventId,
  iCalUID,
  title: "Live demo: nutrition workshop",
  start: start.toISOString(),
  end: end.toISOString(),
  timeZone: "Europe/Berlin",
  isAllDay: false,
  location: "Federation HQ room 2",
  organizer: "office@federation-sport.example",
  attendees: ["ava.lindgren@federation-sport.example"],
  status: "confirmed",
  sequence: 0,
  lastModified: now.toISOString(),
};

const message: NormalizedMessage = {
  source: "microsoft",
  accountId: "acc_microsoft",
  sourceMessageId: `ms_msg_live_${Date.now()}`,
  threadId: `ms_thr_live_${Date.now()}`,
  from: "office@federation-sport.example",
  to: ["ava.lindgren@federation-sport.example"],
  cc: [],
  subject: "Invitation: nutrition workshop",
  receivedAt: now.toISOString(),
  snippet: "Please accept the attached invitation for the nutrition workshop.",
  hasAttachments: true,
  labels: ["Inbox"],
  isDeletedAtSource: false,
};

const ics = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "METHOD:REQUEST",
  "BEGIN:VEVENT",
  `UID:${iCalUID}`,
  `DTSTART:${event.start.replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`,
  `DTEND:${event.end.replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`,
  `SUMMARY:${event.title}`,
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

const eventsPath = join(FIXTURES_DIR, "microsoft.events.json");
const messagesPath = join(FIXTURES_DIR, "microsoft.messages.json");
const events = JSON.parse(readFileSync(eventsPath, "utf8")) as NormalizedEvent[];
const messages = JSON.parse(readFileSync(messagesPath, "utf8")) as NormalizedMessage[];
events.push(event);
messages.push(message);
writeFileSync(eventsPath, JSON.stringify(events, null, 2));
writeFileSync(messagesPath, JSON.stringify(messages, null, 2));
mkdirSync(join(FIXTURES_DIR, "ics"), { recursive: true });
writeFileSync(join(FIXTURES_DIR, "ics", `${eventId}.ics`), ics);
writeFileSync(join(FIXTURES_DIR, "simulate-invite.last.json"), JSON.stringify({ event, message }, null, 2));

console.log(`Injected MS invite ${eventId} → ${event.title}`);
console.log(`Starts ${event.start}`);
