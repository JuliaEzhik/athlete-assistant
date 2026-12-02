/**
 * Generate synthetic mailboxes + calendars for two demo users (data isolation).
 *
 *   npm run seed
 *   npm run seed -- --fresh
 *
 * Writes demo/fixtures/generated/{demo_ava,demo_markus}/.
 */
import { DEMO_UIDS } from "../packages/core/src/model.ts";
import { generateManagerSandboxSeed, generateSeed } from "../packages/core/src/seed/generate.ts";
import { writeUserFixtures } from "./lib/writeFixtures.ts";

const args = process.argv.slice(2);
const fresh = args.includes("--fresh") || !args.includes("--no-fresh");
const anchor = new Date();

const ava = generateSeed({ anchor, fresh, uid: DEMO_UIDS.ava, athleteId: "ava-lindgren" });
const markus = generateManagerSandboxSeed({
  anchor,
  fresh,
  uid: DEMO_UIDS.markus,
  athleteId: "markus-weber-sandbox",
});

const dirA = writeUserFixtures(ava);
const dirB = writeUserFixtures(markus);

console.log(`Seed Ava → ${dirA}`);
console.log(JSON.stringify(ava.meta, null, 2));
console.log(`Seed Markus → ${dirB}`);
console.log(JSON.stringify(markus.meta, null, 2));
console.log(fresh ? "Dates anchored to today (--fresh)." : "Dates anchored without fresh flag.");
