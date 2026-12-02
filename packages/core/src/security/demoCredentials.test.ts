import { describe, expect, it } from "vitest";
import {
  assertPasswordPolicy,
  buildCredentialRecord,
  verifyPassword,
} from "./demoCredentials.ts";

describe("demo credentials", () => {
  it("rejects short passwords", () => {
    expect(assertPasswordPolicy("12345")).toMatch(/6/);
    expect(assertPasswordPolicy("123456")).toBeNull();
  });

  it("verifies hashed passwords", async () => {
    const record = await buildCredentialRecord({
      email: "jordan@team.test",
      uid: "demo_mail_jordan_abc",
      password: "secret1",
    });
    expect(await verifyPassword("secret1", record)).toBe(true);
    expect(await verifyPassword("wrong", record)).toBe(false);
  });
});
