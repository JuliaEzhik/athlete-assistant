import { ASSISTANT_NAME, DEFAULT_ATHLETE_PROFILE } from "../../worker/profile.ts";
import type { AssistantContext } from "../../worker/assistantTypes.ts";
import { formatHelpMenu } from "../../worker/tools/handlers.ts";
import { AGENT_LABEL, type SpecialistResult } from "../types.ts";

/** Combine specialist outputs into one Iselle-voice reply. */
export function composeIselleReply(
  results: SpecialistResult[],
  ctx: AssistantContext,
  opts?: { directText?: string },
): { text: string; sources: string[]; actionCards: SpecialistResult["actionCards"]; meetingIntake?: SpecialistResult["meetingIntake"] } {
  const profile = ctx.profile ?? DEFAULT_ATHLETE_PROFILE;
  const name = profile.assistantName ?? ASSISTANT_NAME;

  if (opts?.directText) {
    // Capability blurbs from the model → same structured help menu
    if (/i can brief|here — i can|what should we tackle/i.test(opts.directText)) {
      return { text: formatHelpMenu(name), sources: [], actionCards: [] };
    }
    return { text: opts.directText, sources: [], actionCards: [] };
  }

  if (results.length === 0) {
    return {
      text: formatHelpMenu(name),
      sources: [],
      actionCards: [],
    };
  }

  if (results.length === 1) {
    const r = results[0]!;
    return {
      text: r.text,
      sources: r.sources,
      actionCards: r.actionCards,
      meetingIntake: r.meetingIntake,
    };
  }

  // Multi-specialist hop (e.g. scheduler + mail)
  const parts = results.map((r) => {
    const label = AGENT_LABEL[r.agent];
    return `**${label}**\n${r.text}`;
  });
  const sources = [...new Set(results.flatMap((r) => r.sources))];
  const actionCards = results.flatMap((r) => r.actionCards);
  const meetingIntake = results.find((r) => r.meetingIntake)?.meetingIntake;

  return {
    text: [`I pulled this together from ${results.map((r) => AGENT_LABEL[r.agent]).join(" + ")}:`, "", ...parts].join(
      "\n",
    ),
    sources,
    actionCards,
    meetingIntake,
  };
}
