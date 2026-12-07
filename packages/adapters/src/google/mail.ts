import { parseNormalizedMessage } from "@chief/core";
import type {
  Account,
  CreateDraftInput,
  CreateDraftResult,
  MailAdapter,
  MailChangePage,
  SendMailInput,
  SendMailResult,
} from "../types.ts";
import type { GoogleApiClient } from "./client.ts";
import {
  encodeBase64Url,
  extractGmailBody,
  mapGmailMessage,
  type GmailHistoryList,
  type GmailMessageResource,
  type GmailProfile,
} from "./map.ts";

const GMAIL = "/gmail/v1/users/me";

export class GoogleMailAdapter implements MailAdapter {
  readonly id = "google" as const;

  constructor(private readonly api: GoogleApiClient) {}

  async listChanges(account: Account, cursor?: string): Promise<MailChangePage> {
    if (cursor) {
      try {
        return await this.listFromHistory(account, cursor);
      } catch (err) {
        // History expired / invalid → full resync
        const status = (err as { status?: number })?.status;
        if (status === 404 || status === 400) {
          return await this.listFull(account);
        }
        throw err;
      }
    }
    return this.listFull(account);
  }

  async fetchBody(_account: Account, messageId: string): Promise<string> {
    const msg = await this.api.request<GmailMessageResource>({
      path: `${GMAIL}/messages/${encodeURIComponent(messageId)}`,
      query: { format: "full" },
    });
    return extractGmailBody(msg);
  }

  async createDraft(_account: Account, input: CreateDraftInput): Promise<CreateDraftResult> {
    const raw = await this.api.request<{ id: string }>({
      method: "POST",
      path: `${GMAIL}/drafts`,
      body: {
        message: {
          threadId: input.threadId,
          raw: encodeRawMime(input),
        },
      },
    });
    return { draftId: raw.id };
  }

  async send(account: Account, input: SendMailInput): Promise<SendMailResult> {
    if (input.draftId) {
      const sent = await this.api.request<{ id: string; threadId: string }>({
        method: "POST",
        path: `${GMAIL}/drafts/send`,
        body: { id: input.draftId },
      });
      return { messageId: sent.id, threadId: sent.threadId };
    }
    const sent = await this.api.request<{ id: string; threadId: string }>({
      method: "POST",
      path: `${GMAIL}/messages/send`,
      body: {
        raw: encodeRawMime({
          from: account.email,
          fromName: input.fromName,
          to: input.to ?? [],
          cc: input.cc,
          subject: input.subject ?? "",
          body: input.body ?? "",
          threadId: input.threadId,
        }),
        threadId: input.threadId,
      },
    });
    return { messageId: sent.id, threadId: sent.threadId };
  }

  private async listFromHistory(account: Account, historyId: string): Promise<MailChangePage> {
    const page = await this.api.request<GmailHistoryList>({
      path: `${GMAIL}/history`,
      query: {
        startHistoryId: historyId,
        historyTypes: "messageAdded",
      },
    });

    const addedIds = new Set<string>();
    const deleted: string[] = [];
    for (const h of page.history ?? []) {
      for (const a of h.messagesAdded ?? []) addedIds.add(a.message.id);
      for (const d of h.messagesDeleted ?? []) deleted.push(d.message.id);
    }

    const messages = [];
    for (const id of addedIds) {
      const msg = await this.api.request<GmailMessageResource>({
        path: `${GMAIL}/messages/${encodeURIComponent(id)}`,
        // Full format reliably includes headers even when metadataHeaders is
        // ignored by an intermediary. The body is used only in memory here.
        query: { format: "full" },
      });
      messages.push(parseNormalizedMessage(mapGmailMessage(account.id, msg)));
    }

    const profile = await this.api.request<GmailProfile>({ path: `${GMAIL}/profile` });
    return {
      messages,
      deleted,
      nextCursor: page.historyId ?? profile.historyId ?? historyId,
    };
  }

  private async listFull(account: Account): Promise<MailChangePage> {
    const list = await this.api.request<{ messages?: Array<{ id: string }>; resultSizeEstimate?: number }>({
      path: `${GMAIL}/messages`,
      query: { maxResults: 50, q: "in:inbox OR in:sent" },
    });

    const messages = [];
    for (const ref of list.messages ?? []) {
      const msg = await this.api.request<GmailMessageResource>({
        path: `${GMAIL}/messages/${encodeURIComponent(ref.id)}`,
        query: { format: "full" },
      });
      messages.push(parseNormalizedMessage(mapGmailMessage(account.id, msg)));
    }

    const profile = await this.api.request<GmailProfile>({ path: `${GMAIL}/profile` });
    return {
      messages,
      deleted: [],
      nextCursor: profile.historyId ?? "",
    };
  }
}

function encodeRawMime(input: {
  from?: string;
  fromName?: string;
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  threadId?: string;
  inReplyTo?: string;
}): string {
  const lines = [
    ...(input.from ? [`From: ${input.fromName ? `=?UTF-8?B?${Buffer.from(input.fromName, "utf8").toString("base64")}?= <${input.from}>` : input.from}`] : []),
    `To: ${input.to.join(", ")}`,
    ...(input.cc?.length ? [`Cc: ${input.cc.join(", ")}`] : []),
    `Subject: ${input.subject}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "",
    input.body,
  ];
  return encodeBase64Url(lines.join("\r\n"));
}
