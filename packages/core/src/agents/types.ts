import type { ActionCard } from "../schemas.ts";
import type { AssistantTurnResult } from "../worker/assistantTypes.ts";
import type { ToolName } from "../worker/tools/registry.ts";

/** User-facing manager + specialists + background teacher. */
export type AgentId = "iselle" | "scheduler" | "mail" | "briefing" | "teacher";

export type SpecialistId = "scheduler" | "mail" | "briefing";

export const SPECIALIST_IDS: SpecialistId[] = ["scheduler", "mail", "briefing"];

export interface AgentTraceStep {
  agent: AgentId;
  tool?: string;
  ok: boolean;
  latencyMs: number;
  note?: string;
  error?: string;
}

export interface SpecialistResult {
  agent: SpecialistId;
  tool: ToolName;
  text: string;
  sources: string[];
  actionCards: ActionCard[];
  meetingIntake?: AssistantTurnResult["meetingIntake"];
  /** ISO day covered by daily_briefing. */
  briefingDate?: string;
  lastResult?: AssistantTurnResult["lastResult"];
  pendingClarification?: AssistantTurnResult["pendingClarification"];
  clarifyOptions?: AssistantTurnResult["message"]["clarifyOptions"];
  pendingTrackReply?: AssistantTurnResult["pendingTrackReply"];
  replyWatches?: AssistantTurnResult["replyWatches"];
  composeDraft?: AssistantTurnResult["composeDraft"];
  openReplyDraft?: AssistantTurnResult["openReplyDraft"];
  /** Extra structured bits for Iselle to compose. */
  meta?: Record<string, unknown>;
}

export interface OrchestratorResult extends AssistantTurnResult {
  viaAgent?: SpecialistId | "iselle";
  routeTrace: AgentTraceStep[];
  /** When multiple specialists ran in one hop. */
  specialists?: SpecialistId[];
}

export const AGENT_LABEL: Record<SpecialistId, string> = {
  scheduler: "Scheduler",
  mail: "Mail",
  briefing: "Briefing",
};
