/**
 * Smoke checks for live vs demo gating (no Firebase).
 */
import { describe, expect, it } from "vitest";
import { createAccountDraft } from "@chief/core";

function isLiveSecretRef(ref: string | undefined): boolean {
  if (!ref) return false;
  return (
    ref.startsWith("projects/") ||
    ref.startsWith("firestore://") ||
    ref.includes("/secrets/")
  );
}

describe("live account gating", () => {
  it("treats SM and firestore secret refs as live", () => {
    expect(isLiveSecretRef("projects/p/secrets/chief-u-acc/versions/latest")).toBe(true);
    expect(isLiveSecretRef("firestore://users/u/_private/oauthSecrets/acc")).toBe(true);
    expect(isLiveSecretRef("sm://users/demo/google/acc1")).toBe(false);
  });

  it("demo drafts are not live", () => {
    const draft = createAccountDraft({
      provider: "google",
      email: "ava@example.com",
      secretRef: "sm://users/demo/google/acc1",
    });
    expect(isLiveSecretRef(draft.secretRef)).toBe(false);
  });
});
