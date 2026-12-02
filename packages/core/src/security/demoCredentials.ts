/**
 * Offline demo credentials (local only).
 * Real deployments use Firebase Auth passwords — this is for hackathon without a project.
 */

export interface DemoCredentialRecord {
  email: string;
  uid: string;
  salt: string;
  passwordHash: string;
  updatedAt: string;
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function createSalt(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return toHex(bytes.buffer);
}

export async function hashPassword(password: string, salt: string): Promise<string> {
  const data = new TextEncoder().encode(`${salt}:${password}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return toHex(digest);
}

export async function verifyPassword(
  password: string,
  record: Pick<DemoCredentialRecord, "salt" | "passwordHash">,
): Promise<boolean> {
  const next = await hashPassword(password, record.salt);
  return next === record.passwordHash;
}

export async function buildCredentialRecord(input: {
  email: string;
  uid: string;
  password: string;
}): Promise<DemoCredentialRecord> {
  const salt = createSalt();
  const passwordHash = await hashPassword(input.password, salt);
  return {
    email: input.email.trim().toLowerCase(),
    uid: input.uid,
    salt,
    passwordHash,
    updatedAt: new Date().toISOString(),
  };
}

export function assertPasswordPolicy(password: string): string | null {
  if (password.length < 6) return "Password must be at least 6 characters.";
  return null;
}
