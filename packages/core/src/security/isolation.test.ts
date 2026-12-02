import { describe, expect, it } from "vitest";
import { DEMO_UIDS, USER_COLLECTIONS, userCol, userDoc } from "../index.ts";
import {
  DEMO_USERS,
  HACKATHON_DEMO_ACCOUNT,
  crossUserPaths,
  demoIdentityFromPersona,
  pathBelongsToUid,
} from "./isolation.ts";

describe("multi-user isolation", () => {
  it("pitch demo is one account; email sign-in gets a stable isolated uid", async () => {
    expect(DEMO_USERS).toHaveLength(1);
    expect(HACKATHON_DEMO_ACCOUNT.uid).toBe(DEMO_UIDS.ava);
    expect(demoIdentityFromPersona().displayName).toBe("Ava Lindgren");
    expect(DEMO_UIDS.markus).not.toBe(DEMO_UIDS.ava);

    const { demoUidFromEmail, buildDemoIdentityFromEmail } = await import("./demoIdentity.ts");
    const a = demoUidFromEmail("jordan@team.example");
    const b = demoUidFromEmail("Jordan@team.example");
    const c = demoUidFromEmail("other@team.example");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a.startsWith("demo_mail_")).toBe(true);
    expect(buildDemoIdentityFromEmail("sam@club.test").email).toBe("sam@club.test");

    const { buildDemoIdentityFromProfile } = await import("./demoIdentity.ts");
    const profile = buildDemoIdentityFromProfile({
      firstName: "Jordan",
      lastName: "Lee",
      email: "jordan@team.example",
    });
    expect(profile.displayName).toBe("Jordan Lee");
    expect(profile.firstName).toBe("Jordan");
    expect(profile.lastName).toBe("Lee");
    expect(profile.uid).toBe(a);
  });

  it("every user collection path is scoped under users/{uid}/", () => {
    for (const col of USER_COLLECTIONS) {
      const path = userCol("user_a", col);
      expect(pathBelongsToUid(path, "user_a")).toBe(true);
      expect(pathBelongsToUid(path, "user_b")).toBe(false);
    }
  });

  it("pathBelongsToUid never grants another user's mail/calendar/chat tree", () => {
    expect(pathBelongsToUid(userCol(DEMO_UIDS.ava, "messages"), DEMO_UIDS.ava)).toBe(true);
    expect(pathBelongsToUid(userDoc(DEMO_UIDS.ava, "settings", "default"), DEMO_UIDS.ava)).toBe(true);
    expect(pathBelongsToUid(userCol(DEMO_UIDS.ava, "messages"), DEMO_UIDS.markus)).toBe(false);
    expect(pathBelongsToUid(userCol(DEMO_UIDS.ava, "accounts"), DEMO_UIDS.markus)).toBe(false);
    expect(pathBelongsToUid(userCol(DEMO_UIDS.ava, "chats"), DEMO_UIDS.markus)).toBe(false);
  });

  it("crossUserPaths lists victim collections an attacker must not touch", () => {
    const paths = crossUserPaths(DEMO_UIDS.ava, DEMO_UIDS.markus);
    expect(paths.length).toBeGreaterThan(4);
    expect(paths.every((p) => p.startsWith(`users/${DEMO_UIDS.markus}/`))).toBe(true);
    expect(paths.some((p) => p.includes("/messages"))).toBe(true);
    expect(paths.some((p) => p.includes("/accounts"))).toBe(true);
    expect(paths.some((p) => p.includes("/securityLog"))).toBe(true);
  });
});
