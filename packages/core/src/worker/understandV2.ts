/**
 * Feature flag for understand_turn path (v4 §7).
 * Default ON after held-out scaffolding. Disable with ISELLE_UNDERSTAND_V2=0 (or false/off).
 * Browser-safe: never touch bare `process` (Vite client has no Node process).
 */
type EnvMap = Record<string, string | undefined>;

function readProcessEnv(): EnvMap {
  try {
    const g = globalThis as { process?: { env?: EnvMap } };
    return g.process?.env ?? {};
  } catch {
    return {};
  }
}

export function isUnderstandV2Enabled(
  env: NodeJS.ProcessEnv | EnvMap = readProcessEnv(),
): boolean {
  const raw = String(env.ISELLE_UNDERSTAND_V2 ?? "1").trim().toLowerCase();
  if (raw === "0" || raw === "false" || raw === "off" || raw === "no") return false;
  return true;
}
