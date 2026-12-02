import { describe, expect, it } from "vitest";
import { createAccountDraft, disconnectReceipt, permissionsForProvider } from "./connectedAccounts.ts";

describe("connected accounts helpers", () => {
  it("builds google account without tokens", () => {
    const a = createAccountDraft({
      provider: "google",
      email: "ava@gmail.example",
      secretRef: "sm://users/demo_ava/google/acc1",
      now: new Date("2026-12-02T12:00:00.000Z"),
    });
    expect(a.status).toBe("connected");
    expect(a.permissionsPlain.length).toBeGreaterThan(0);
    expect(a.secretRef).toContain("sm://");
    expect(JSON.stringify(a)).not.toMatch(/refreshToken|accessToken/);
  });

  it("plain permissions differ by provider", () => {
    expect(permissionsForProvider("google").join(" ")).toMatch(/Gmail/i);
    expect(permissionsForProvider("microsoft").join(" ")).toMatch(/Outlook/i);
  });

  it("disconnect receipt names the account", () => {
    const r = disconnectReceipt("acc1", { email: "x@y.z", provider: "google" });
    expect(r.summary).toContain("x@y.z");
    expect(r.accountId).toBe("acc1");
  });
});
