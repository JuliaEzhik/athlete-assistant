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
import type { GraphApiClient } from "./client.ts";
import { mapGraphMailMessage, type GraphDeltaPage, type GraphMailMessage } from "./map.ts";

const SELECT =
  "id,conversationId,subject,bodyPreview,receivedDateTime,from,toRecipients,ccRecipients,hasAttachments,isRead,isDraft";

export class MicrosoftMailAdapter implements MailAdapter {
  readonly id = "microsoft" as const;

  constructor(private readonly api: GraphApiClient) {}

  async listChanges(account: Account, cursor?: string): Promise<MailChangePage> {
    try {
      if (cursor?.includes("http")) {
        return await this.consumeDelta(account, cursor);
      }
      // First sync or opaque token — start inbox delta
      return await this.consumeDelta(
        account,
        `/me/mailFolders/inbox/messages/delta?$select=${encodeURIComponent(SELECT)}`,
      );
    } catch (err) {
      // Delta token expired / invalid → restart delta (full from scratch)
      const status = (err as { status?: number })?.status;
      if (status === 410 || status === 400) {
        return await this.consumeDelta(
          account,
          `/me/mailFolders/inbox/messages/delta?$select=${encodeURIComponent(SELECT)}`,
        );
      }
      throw err;
    }
  }

  async fetchBody(_account: Account, messageId: string): Promise<string> {
    const msg = await this.api.request<GraphMailMessage>({
      path: `/me/messages/${encodeURIComponent(messageId)}`,
      query: { $select: "body" },
      headers: { Prefer: 'outlook.body-content-type="text"' },
    });
    return msg.body?.content ?? "";
  }

  async createDraft(_account: Account, input: CreateDraftInput): Promise<CreateDraftResult> {
    const draft = await this.api.request<{ id: string }>({
      method: "POST",
      path: "/me/messages",
      body: {
        subject: input.subject,
        body: { contentType: "Text", content: input.body },
        toRecipients: input.to.map((address) => ({ emailAddress: { address } })),
        ccRecipients: (input.cc ?? []).map((address) => ({ emailAddress: { address } })),
        conversationId: input.threadId,
      },
    });
    return { draftId: draft.id };
  }

  async send(_account: Account, input: SendMailInput): Promise<SendMailResult> {
    if (input.draftId) {
      await this.api.request({
        method: "POST",
        path: `/me/messages/${encodeURIComponent(input.draftId)}/send`,
      });
      return { messageId: input.draftId, threadId: input.threadId ?? input.draftId };
    }

    const created = await this.api.request<{ id: string; conversationId?: string }>({
      method: "POST",
      path: "/me/messages",
      body: {
        subject: input.subject ?? "",
        body: { contentType: "Text", content: input.body ?? "" },
        toRecipients: (input.to ?? []).map((address) => ({ emailAddress: { address } })),
        ccRecipients: (input.cc ?? []).map((address) => ({ emailAddress: { address } })),
      },
    });
    await this.api.request({
      method: "POST",
      path: `/me/messages/${encodeURIComponent(created.id)}/send`,
    });
    return { messageId: created.id, threadId: created.conversationId ?? created.id };
  }

  private async consumeDelta(account: Account, pathOrUrl: string): Promise<MailChangePage> {
    const messages = [];
    const deleted: string[] = [];
    let next: string | undefined = pathOrUrl;
    let deltaLink = "";

    // Follow nextLink pages; stop when deltaLink appears
    while (next) {
      const page: GraphDeltaPage<GraphMailMessage> = await this.api.request({ path: next });
      for (const item of page.value ?? []) {
        if (item["@removed"]) {
          deleted.push(item.id);
          continue;
        }
        messages.push(parseNormalizedMessage(mapGraphMailMessage(account.id, item)));
      }
      if (page["@odata.deltaLink"]) {
        deltaLink = page["@odata.deltaLink"];
        next = undefined;
      } else {
        next = page["@odata.nextLink"];
      }
    }

    return { messages, deleted, nextCursor: deltaLink };
  }
}
