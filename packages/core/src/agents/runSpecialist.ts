import { applyAgentMemoryToReply } from "../worker/agentMemory.ts";
import type { AssistantContext } from "../worker/assistantTypes.ts";
import type { ToolName } from "../worker/tools/registry.ts";
import { runBriefingSpecialist } from "./briefing/index.ts";
import { runMailSpecialist } from "./mail/index.ts";
import { runSchedulerSpecialist } from "./scheduler/index.ts";
import type { SpecialistId, SpecialistResult } from "./types.ts";

export function runSpecialist(
  agent: SpecialistId,
  tool: ToolName,
  args: unknown,
  ctx: AssistantContext,
  userText: string,
): SpecialistResult {
  let result: SpecialistResult;
  switch (agent) {
    case "scheduler":
      result = runSchedulerSpecialist(tool, args, ctx, userText);
      break;
    case "mail":
      result = runMailSpecialist(tool, args, ctx, userText);
      break;
    case "briefing":
      result = runBriefingSpecialist(tool, args, ctx, userText);
      break;
    default: {
      const _e: never = agent;
      void _e;
      throw new Error(`Unknown specialist: ${String(agent)}`);
    }
  }
  return {
    ...result,
    text: applyAgentMemoryToReply(agent, result.text, ctx.agentMemory),
  };
}
