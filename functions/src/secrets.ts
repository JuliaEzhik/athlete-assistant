/**
 * Refresh-token storage: Secret Manager in production, Firestore admin path in emulator.
 */
import { SecretManagerServiceClient } from "@google-cloud/secret-manager";
import { getFirestore } from "firebase-admin/firestore";
import { gcpProjectId, useFirestoreSecretFallback } from "./config.ts";

export type StoredOAuthSecret = {
  provider: "google" | "microsoft";
  refreshToken: string;
  accessToken?: string;
  accessTokenExpiresAt?: number;
  scope?: string;
  tokenType?: string;
  email?: string;
};

const smClient = new SecretManagerServiceClient();

function secretIdFor(uid: string, accountId: string): string {
  // Secret Manager ids: letters, numbers, hyphens; max 255
  const raw = `chief-${uid}-${accountId}`.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 255);
  return raw;
}

function firestoreSecretPath(uid: string, accountId: string): string {
  // Must be even path segments (collection/doc/...). `_private/{accountId}` is a doc under the user.
  return `users/${uid}/_private/${accountId}`;
}

export function secretRefFor(uid: string, accountId: string): string {
  if (useFirestoreSecretFallback()) {
    return `firestore://${firestoreSecretPath(uid, accountId)}`;
  }
  const project = gcpProjectId();
  const id = secretIdFor(uid, accountId);
  return `projects/${project}/secrets/${id}/versions/latest`;
}

export async function writeOAuthSecret(
  uid: string,
  accountId: string,
  payload: StoredOAuthSecret,
): Promise<string> {
  const ref = secretRefFor(uid, accountId);
  if (ref.startsWith("firestore://")) {
    const path = ref.slice("firestore://".length);
    await getFirestore().doc(path).set({ ...payload, updatedAt: new Date().toISOString() });
    return ref;
  }

  const project = gcpProjectId();
  const id = secretIdFor(uid, accountId);
  const parent = `projects/${project}`;
  const secretPath = `${parent}/secrets/${id}`;
  try {
    await smClient.getSecret({ name: secretPath });
  } catch {
    await smClient.createSecret({
      parent,
      secretId: id,
      secret: { replication: { automatic: {} } },
    });
  }
  await smClient.addSecretVersion({
    parent: secretPath,
    payload: { data: Buffer.from(JSON.stringify(payload), "utf8") },
  });
  return `${secretPath}/versions/latest`;
}

export async function readOAuthSecret(secretRef: string): Promise<StoredOAuthSecret> {
  if (secretRef.startsWith("firestore://")) {
    const path = secretRef.slice("firestore://".length);
    const snap = await getFirestore().doc(path).get();
    if (!snap.exists) throw new Error(`OAuth secret missing: ${path}`);
    return snap.data() as StoredOAuthSecret;
  }

  const [version] = await smClient.accessSecretVersion({ name: secretRef });
  const data = version.payload?.data;
  if (!data) throw new Error(`Empty secret payload: ${secretRef}`);
  const text = typeof data === "string" ? data : Buffer.from(data as Uint8Array).toString("utf8");
  return JSON.parse(text) as StoredOAuthSecret;
}

export async function updateOAuthSecret(secretRef: string, payload: StoredOAuthSecret): Promise<void> {
  if (secretRef.startsWith("firestore://")) {
    const path = secretRef.slice("firestore://".length);
    await getFirestore().doc(path).set({ ...payload, updatedAt: new Date().toISOString() });
    return;
  }
  // New version under same secret
  const parent = secretRef.replace(/\/versions\/[^/]+$/, "");
  await smClient.addSecretVersion({
    parent,
    payload: { data: Buffer.from(JSON.stringify(payload), "utf8") },
  });
}

export async function deleteOAuthSecret(secretRef: string | undefined, uid: string, accountId: string): Promise<void> {
  if (!secretRef) return;
  if (secretRef.startsWith("firestore://")) {
    const path = secretRef.slice("firestore://".length);
    await getFirestore().doc(path).delete().catch(() => undefined);
    return;
  }
  try {
    const parent = secretRef.replace(/\/versions\/[^/]+$/, "");
    await smClient.deleteSecret({ name: parent });
  } catch {
    // Best-effort; also try by constructed id
    try {
      await smClient.deleteSecret({
        name: `projects/${gcpProjectId()}/secrets/${secretIdFor(uid, accountId)}`,
      });
    } catch {
      /* ignore */
    }
  }
}
