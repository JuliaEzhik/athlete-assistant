import { describe, expect, it } from "vitest";
import { isUnderstandV2Enabled } from "./understandV2.ts";

describe("isUnderstandV2Enabled", () => {
  it("defaults ON when unset", () => {
    expect(isUnderstandV2Enabled({})).toBe(true);
    expect(isUnderstandV2Enabled({ ISELLE_UNDERSTAND_V2: undefined })).toBe(true);
  });

  it("stays ON for =1 / true / empty-ish truthy", () => {
    expect(isUnderstandV2Enabled({ ISELLE_UNDERSTAND_V2: "1" })).toBe(true);
    expect(isUnderstandV2Enabled({ ISELLE_UNDERSTAND_V2: "true" })).toBe(true);
    expect(isUnderstandV2Enabled({ ISELLE_UNDERSTAND_V2: "yes" })).toBe(true);
  });

  it("disables with =0 / false / off / no", () => {
    expect(isUnderstandV2Enabled({ ISELLE_UNDERSTAND_V2: "0" })).toBe(false);
    expect(isUnderstandV2Enabled({ ISELLE_UNDERSTAND_V2: "false" })).toBe(false);
    expect(isUnderstandV2Enabled({ ISELLE_UNDERSTAND_V2: "off" })).toBe(false);
    expect(isUnderstandV2Enabled({ ISELLE_UNDERSTAND_V2: "no" })).toBe(false);
    expect(isUnderstandV2Enabled({ ISELLE_UNDERSTAND_V2: " 0 " })).toBe(false);
  });
});
