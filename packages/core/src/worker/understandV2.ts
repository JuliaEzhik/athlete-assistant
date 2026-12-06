/**
 * Feature flag for understand_turn path (v4 §7).
 * Default ON after held-out scaffolding. Disable with ISELLE_UNDERSTAND_V2=0 (or false/off).
 */
export function isUnderstandV2Enabled(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): boolean {
  const raw = (env.ISELLE_UNDERSTAND_V2 ?? "1").trim().toLowerCase();
  if (raw === "0" || raw === "false" || raw === "off" || raw === "no") return false;
  return true;
}
