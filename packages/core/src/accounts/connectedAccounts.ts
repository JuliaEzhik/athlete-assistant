import {
  GOOGLE_PERMISSIONS_PLAIN,
  MICROSOFT_PERMISSIONS_PLAIN,
  type AccountDoc,
  type AdapterId,
} from "../model.ts";

export function permissionsForProvider(provider: AdapterId): string[] {
  if (provider === "google") return [...GOOGLE_PERMISSIONS_PLAIN];
  if (provider === "microsoft") return [...MICROSOFT_PERMISSIONS_PLAIN];
  return ["Parse forwarded calendar invites (.ics)"];
}

export function createAccountDraft(input: {
  provider: AdapterId;
  email: string;
  displayName?: string;
  secretRef?: string;
  now?: Date;
}): AccountDoc {
  const now = (input.now ?? new Date()).toISOString();
  return {
    provider: input.provider,
    email: input.email,
    displayName: input.displayName,
    scopes:
      input.provider === "google"
        ? ["gmail.readonly", "calendar.events", "calendar.readonly"]
        : input.provider === "microsoft"
          ? ["Mail.Read", "Calendars.ReadWrite", "offline_access"]
          : ["ics.parse"],
    permissionsPlain: permissionsForProvider(input.provider),
    status: "connected",
    connectedAt: now,
    lastSyncAt: now,
    secretRef: input.secretRef,
    paused: false,
  };
}

export interface DisconnectReceipt {
  accountId: string;
  email: string;
  provider: AdapterId;
  deletedAt: string;
  summary: string;
}

export function disconnectReceipt(
  accountId: string,
  account: Pick<AccountDoc, "email" | "provider">,
  now: Date = new Date(),
): DisconnectReceipt {
  return {
    accountId,
    email: account.email,
    provider: account.provider,
    deletedAt: now.toISOString(),
    summary: `Disconnected ${account.provider} account ${account.email}; tokens revoked and local data for this account queued for deletion.`,
  };
}
