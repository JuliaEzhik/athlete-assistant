import type { ActionDoc, DraftDoc } from "../model.ts";
import type { ActionCard, ActionStatus } from "../schemas.ts";
import {
  SchemaError,
  actionCardToProposedAction,
  assertActionDocShape,
  assertClientActionTransition,
  parseActionCard,
} from "../validate.ts";

export interface StoredAction {
  id: string;
  doc: ActionDoc;
}

export type ExecuteResult =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; error: string };

/** Pluggable executors — real adapters later; demo stubs never hit the network. */
export type ActionExecutor = (action: ActionDoc, actionId: string) => Promise<ExecuteResult>;

const defaultExecutors: Partial<Record<ActionDoc["type"], ActionExecutor>> = {
  async send_email(action) {
    const to = String(action.payload.to ?? "");
    const body = String(action.payload.body ?? "");
    if (!to || !body) return { ok: false, error: "send_email requires to + body" };
    return {
      ok: true,
      result: { simulated: true, to, subject: String(action.payload.subject ?? ""), sentAt: new Date().toISOString() },
    };
  },
  async create_event(action) {
    return {
      ok: true,
      result: {
        simulated: true,
        eventId: `sim_evt_${Date.now()}`,
        title: String(action.payload.title ?? "Untitled"),
      },
    };
  },
  async update_event(action) {
    const provider = String(action.payload.provider ?? "google");
    const eventId = String(action.payload.eventId ?? "");
    if (!eventId) return { ok: false, error: "update_event requires eventId" };
    // Federation Microsoft calendars are often not writable from the athlete app.
    if (provider === "microsoft" && action.payload.writable === false) {
      return {
        ok: false,
        error: "Microsoft federation calendar is read-only — create a reminder instead",
      };
    }
    return {
      ok: true,
      result: {
        simulated: true,
        provider,
        eventId,
        start: String(action.payload.start ?? ""),
        end: String(action.payload.end ?? ""),
        updatedAt: new Date().toISOString(),
      },
    };
  },
  async track_reply(action) {
    return {
      ok: true,
      result: { simulated: true, threadId: String(action.payload.threadId ?? ""), tracked: true },
    };
  },
  async create_reminder(action) {
    return {
      ok: true,
      result: { simulated: true, when: String(action.payload.when ?? ""), created: true },
    };
  },
  async cancel_reminder(action) {
    return {
      ok: true,
      result: {
        simulated: true,
        reminderId: String(action.payload.reminderId ?? ""),
        cancelled: true,
      },
    };
  },
  async create_task(action) {
    const title = String(action.payload.title ?? "").trim();
    if (!title) return { ok: false, error: "create_task requires title" };
    return {
      ok: true,
      result: {
        simulated: true,
        provider: "google_tasks",
        taskId: `sim_task_${Date.now()}`,
        title,
        due: action.payload.due ?? null,
        sourceMessageId: action.payload.messageId ?? null,
      },
    };
  },
};

function newId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * In-memory approval gate (spec §5 / §8.5).
 * Client: proposed ↔ approved / rejected. Server-only: executed | failed.
 */
export class ApprovalGate {
  private actions = new Map<string, ActionDoc>();
  private executors: Partial<Record<ActionDoc["type"], ActionExecutor>>;

  constructor(executors?: Partial<Record<ActionDoc["type"], ActionExecutor>>) {
    this.executors = { ...defaultExecutors, ...executors };
  }

  list(): StoredAction[] {
    return [...this.actions.entries()].map(([id, doc]) => ({ id, doc }));
  }

  get(id: string): ActionDoc | undefined {
    return this.actions.get(id);
  }

  /** Propose from a validated action card (chat or inbox draft). */
  proposeFromCard(
    cardInput: unknown,
    opts?: { chatId?: string; chatMessageId?: string; id?: string; at?: string },
  ): StoredAction {
    const card = parseActionCard(cardInput);
    if (card.status !== "proposed") {
      throw new SchemaError("New proposals must start as proposed", "status");
    }
    const doc = actionCardToProposedAction(card, opts);
    assertActionDocShape(doc);
    const id = opts?.id ?? card.actionId ?? newId("act");
    this.actions.set(id, doc);
    return { id, doc };
  }

  /** Propose a Google Task from an email (stretch §8.10) — still needs Approve. */
  proposeCreateTask(input: {
    title: string;
    notes?: string;
    due?: string;
    messageId?: string;
    sources?: string[];
    id?: string;
  }): StoredAction {
    const card: ActionCard = {
      type: "create_task",
      title: "Create Google Task",
      summary: input.title.slice(0, 120),
      payload: {
        title: input.title,
        notes: input.notes ?? "",
        due: input.due,
        messageId: input.messageId,
        list: "default",
      },
      status: "proposed",
      sources: input.sources ?? (input.messageId ? [input.messageId] : []),
    };
    return this.proposeFromCard(card, { id: input.id });
  }

  /** Turn a draft reply into a send_email proposal. */
  proposeSendDraft(
    draft: DraftDoc,
    opts?: {
      to: string;
      subject: string;
      provider?: "google" | "microsoft";
      accountId?: string;
      id?: string;
    },
  ): StoredAction {
    const card: ActionCard = {
      type: "send_email",
      title: "Send reply",
      summary: draft.body.slice(0, 120),
      payload: {
        to: opts?.to,
        subject: opts?.subject ?? "",
        provider: opts?.provider,
        accountId: opts?.accountId,
        body: draft.body,
        threadId: draft.threadId,
        messageId: draft.messageId,
        draftStatus: draft.status,
        sources: draft.sources,
      },
      status: "proposed",
      sources: draft.sources,
    };
    return this.proposeFromCard(card, { id: opts?.id });
  }

  /** Edit payload while still proposed (before Approve). */
  updatePayload(id: string, payload: Record<string, unknown>, note?: string): ActionDoc {
    const doc = this.actions.get(id);
    if (!doc) throw new SchemaError(`Unknown action ${id}`);
    if (doc.status !== "proposed") {
      throw new SchemaError(`Can only edit proposed actions (was ${doc.status})`);
    }
    const at = new Date().toISOString();
    const next: ActionDoc = {
      ...doc,
      payload,
      auditLog: [...doc.auditLog, { at, by: "user", note: note ?? "Edited proposal" }],
    };
    assertActionDocShape(next);
    this.actions.set(id, next);
    return next;
  }

  /** Client approval gate: Approve / Reject / back to proposed (after edit). */
  transition(id: string, to: ActionStatus, note?: string): ActionDoc {
    const doc = this.actions.get(id);
    if (!doc) throw new SchemaError(`Unknown action ${id}`);
    assertClientActionTransition(doc.status, to);
    const at = new Date().toISOString();
    const next: ActionDoc = {
      ...doc,
      status: to,
      approvedAt: to === "approved" ? at : doc.approvedAt,
      auditLog: [
        ...doc.auditLog,
        { at, by: "user", note: note ?? `User set status → ${to}` },
      ],
    };
    assertActionDocShape(next);
    this.actions.set(id, next);
    return next;
  }

  /**
   * Server-side execution — only after approved.
   * Demo stubs mark executed without calling real providers.
   */
  async execute(id: string): Promise<{ action: ActionDoc; result: ExecuteResult }> {
    const doc = this.actions.get(id);
    if (!doc) throw new SchemaError(`Unknown action ${id}`);
    if (doc.status !== "approved") {
      throw new SchemaError(`Cannot execute action in status ${doc.status}`);
    }
    const exec = this.executors[doc.type];
    const at = new Date().toISOString();
    if (!exec) {
      const failed: ActionDoc = {
        ...doc,
        status: "failed",
        auditLog: [...doc.auditLog, { at, by: "system", note: `No executor for ${doc.type}` }],
      };
      this.actions.set(id, failed);
      return { action: failed, result: { ok: false, error: `No executor for ${doc.type}` } };
    }
    const result = await exec(doc, id);
    const next: ActionDoc = {
      ...doc,
      status: result.ok ? "executed" : "failed",
      executedAt: result.ok ? at : undefined,
      lastError: result.ok ? undefined : result.error,
      result: result.ok ? result.result : doc.result,
      auditLog: [
        ...doc.auditLog,
        {
          at,
          by: "system",
          note: result.ok
            ? result.result?.simulated === false
              ? "Executed (live)"
              : "Executed (simulated)"
            : `Failed: ${result.error}`,
        },
      ],
    };
    this.actions.set(id, next);
    return { action: next, result };
  }
}
