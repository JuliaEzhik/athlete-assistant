/**
 * Load functions/.env when running under the emulator (or any local Node run).
 * firebase-tools also injects .env, but this makes `node lib/index.js` / tests safe.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export function loadFunctionsEnv(): void {
  const candidates = [
    join(process.cwd(), ".env"),
    join(dirname(fileURLToPath(import.meta.url)), "..", ".env"),
  ];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = val;
    }
    break;
  }

  // Emulator defaults — real Gmail/Outlook without Secret Manager / Blaze.
  if (process.env.FUNCTIONS_EMULATOR === "true") {
    if (!process.env.OAUTH_DEV_STORE) process.env.OAUTH_DEV_STORE = "1";
    if (!process.env.APP_ORIGIN) process.env.APP_ORIGIN = "http://localhost:5173";
    if (!process.env.OAUTH_REDIRECT_URI) {
      const project =
        process.env.GCLOUD_PROJECT ||
        process.env.GCP_PROJECT ||
        process.env.GOOGLE_CLOUD_PROJECT ||
        "iselle-5339";
      process.env.OAUTH_REDIRECT_URI = `http://localhost:5001/${project}/europe-west3/oauthCallback`;
    }
  }
}
