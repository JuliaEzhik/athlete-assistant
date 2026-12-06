/**
 * Feature flag for understand_turn path (v4 §7 step 3).
 * Default OFF — demo stays on the old pre-emption ladder + regexRouteIntent.
 */
export function isUnderstandV2Enabled(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): boolean {
  return env.ISELLE_UNDERSTAND_V2 === "1";
}
