/**
 * Demo helper: inject a reply into the media interview thread (follow-up auto-close).
 *
 *   npm run simulate:reply
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NormalizedMessage } from "../packages/core/src/schemas.ts";
import { FIXTURES_DIR } from "./lib/writeFixtures.ts";

const messagesPath = join(FIXTURES_DIR, "google.messages.json");
const bodiesPath = join(FIXTURES_DIR, "bodies.json");
const messages = JSON.parse(readFileSync(messagesPath, "utf8")) as NormalizedMessage[];
const bodies = JSON.parse(readFileSync(bodiesPath, "utf8")) as Record<string, string>;

const id = `g_msg_followup_live_${Date.now()}`;
const reply: NormalizedMessage = {
  source: "google",
  accountId: "acc_google",
  sourceMessageId: id,
  threadId: "g_thr_media_interview",
  from: "elena.krueger@mediahaus.example",
  to: ["ava@lindgren-sport.example"],
  cc: ["markus@weber-mgmt.example"],
  subject: "Re: Interview window next week",
  receivedAt: new Date().toISOString(),
  snippet: "Also bringing a stills photographer — still ok?",
  hasAttachments: false,
  labels: ["INBOX"],
  isDeletedAtSource: false,
};

const body =
  "Hi Ava,\n\nAlso bringing a stills photographer for 5 minutes at the end — still ok?\n\nElena";

messages.push(reply);
bodies[id] = body;
writeFileSync(messagesPath, JSON.stringify(messages, null, 2));
writeFileSync(bodiesPath, JSON.stringify(bodies, null, 2));
writeFileSync(
  join(FIXTURES_DIR, "simulate-reply.last.json"),
  JSON.stringify({ reply, answerSummary: "Elena asks to add a stills photographer at the end." }, null, 2),
);

console.log(`Injected reply ${id} on thread g_thr_media_interview`);
