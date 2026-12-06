import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { codeChallengeS256, generateCodeVerifier, randomNonce } from "./pkce.ts";

describe("pkce", () => {
  it("generates URL-safe verifier and matching S256 challenge", () => {
    const verifier = generateCodeVerifier();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    const challenge = codeChallengeS256(verifier);
    const expected = createHash("sha256").update(verifier).digest("base64url");
    expect(challenge).toBe(expected);
  });

  it("nonce is unique enough", () => {
    const a = randomNonce();
    const b = randomNonce();
    expect(a).not.toBe(b);
  });
});
