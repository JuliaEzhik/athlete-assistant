import { describe, expect, it } from "vitest";
import { lockAfterMs, shouldAutoLock, verifyUnlockPin } from "./session.ts";

describe("session lock", () => {
  it("defaults to 15 minutes", () => {
    expect(lockAfterMs()).toBe(15 * 60_000);
    expect(lockAfterMs(5)).toBe(5 * 60_000);
  });

  it("detects inactivity", () => {
    const start = 1_000_000;
    expect(shouldAutoLock(start, start + 14 * 60_000, 15)).toBe(false);
    expect(shouldAutoLock(start, start + 15 * 60_000, 15)).toBe(true);
  });

  it("verifies unlock PIN", () => {
    expect(verifyUnlockPin("1234", "1234")).toBe(true);
    expect(verifyUnlockPin("0000", "1234")).toBe(false);
  });
});
