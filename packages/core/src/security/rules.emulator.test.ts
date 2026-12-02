/**
 * Firestore rules isolation — runs only when the emulator is up:
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npx vitest run firestore.rules.test.ts
 *
 * Skips cleanly in default `npm test` so the suite stays green without emulators.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const EMULATOR = process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT_ID = "chief-rules-test";

describe.skipIf(!EMULATOR)("firestore.rules multi-user isolation", () => {
  // Lazy-require so default vitest import doesn't need the package installed for skip.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let testEnv: any;

  beforeAll(async () => {
    const { initializeTestEnvironment, assertFails, assertSucceeds } = await import(
      "@firebase/rules-unit-testing"
    );
    const rules = readFileSync(resolve(process.cwd(), "firestore.rules"), "utf8");
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules, host: "127.0.0.1", port: Number(String(EMULATOR).split(":")[1] || 8080) },
    });
    // Seed victim data as admin
    await testEnv.withSecurityRulesDisabled(async (ctx: { firestore: () => FirebaseFirestore }) => {
      const db = ctx.firestore();
      await db.doc("users/demo_markus/messages/m1").set({ subject: "secret" });
      await db.doc("users/demo_markus/accounts/acc1").set({ email: "m@example.com", permissionsPlain: [] });
      await db.doc("users/demo_markus/settings/default").set({ sessionLockMinutes: 15 });
      await db.doc("users/demo_markus/securityLog/e1").set({
        type: "sign_in",
        at: new Date().toISOString(),
        summary: "seed",
      });
    });
    // stash asserts on env for tests
    testEnv.__assertFails = assertFails;
    testEnv.__assertSucceeds = assertSucceeds;
  });

  afterAll(async () => {
    await testEnv?.cleanup();
  });

  it("user A cannot read user B messages", async () => {
    const ava = testEnv.authenticatedContext("demo_ava").firestore();
    await testEnv.__assertFails(ava.doc("users/demo_markus/messages/m1").get());
  });

  it("user A cannot write user B accounts", async () => {
    const ava = testEnv.authenticatedContext("demo_ava").firestore();
    await testEnv.__assertFails(
      ava.doc("users/demo_markus/accounts/acc1").set({ email: "hacked", permissionsPlain: [] }),
    );
  });

  it("user A cannot read user B securityLog", async () => {
    const ava = testEnv.authenticatedContext("demo_ava").firestore();
    await testEnv.__assertFails(ava.doc("users/demo_markus/securityLog/e1").get());
  });

  it("user A can read own settings", async () => {
    const ava = testEnv.authenticatedContext("demo_ava").firestore();
    await testEnv.__assertSucceeds(
      ava.doc("users/demo_ava/settings/default").set({ sessionLockMinutes: 15 }),
    );
    await testEnv.__assertSucceeds(ava.doc("users/demo_ava/settings/default").get());
  });

  it("client cannot write delegates", async () => {
    const ava = testEnv.authenticatedContext("demo_ava").firestore();
    await testEnv.__assertFails(
      ava.doc("users/demo_ava/delegates/other").set({ email: "x", role: "read_only" }),
    );
  });
});

// Satisfy TypeScript when package types aren't installed in default workspace
type FirebaseFirestore = {
  doc: (path: string) => { set: (data: unknown) => Promise<unknown>; get: () => Promise<unknown> };
};
