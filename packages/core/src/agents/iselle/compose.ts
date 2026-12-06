import type { AssistantContext } from "../../worker/assistantTypes.ts";
import {
  fallbackWithSuggestions,
  isGenericFallbackText,
} from "../../worker/nextMeetingBrief.ts";
import { AGENT_LABEL, type SpecialistResult } from "../types.ts";

/** Combine specialist outputs into one Iselle-voice reply. */
export function composeIselleReply(
  results: SpecialistResult[],
  ctx: AssistantContext,
  opts?: { directText?: string },
): {
  text: string;
  sources: string[];
  actionCards: SpecialistResult["actionCards"];
  meetingIntake?: SpecialistResult["meetingIntake"];
  clarifyOptions?: Array<{ label: string; value: string }>;
} {
  void ctx;
  if (opts?.directText) {
    // Capability / generic blurbs → suggestions with chips (never “What would you like to do?.”)
    if (
      isGenericFallbackText(opts.directText) ||
      /i can brief|here — i can|what should we tackle|i can help with|what would you like to do/i.test(
        opts.directText,
      )
    ) {
      const fb = fallbackWithSuggestions("en");
      return {
        text: fb.text,
        sources: [],
        actionCards: [],
        clarifyOptions: fb.chips,
      };
    }
    return { text: opts.directText, sources: [], actionCards: [] };
  }

  if (results.length === 0) {
    const fb = fallbackWithSuggestions("en");
    return {
      text: fb.text,
      sources: [],
      actionCards: [],
      clarifyOptions: fb.chips,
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
  const clarifyOptions =
    results.find((r) => r.clarifyOptions?.length)?.clarifyOptions ??
    results.find((r) => r.pendingClarification?.options?.length)?.pendingClarification
      ?.options;

  return {
    text: [`I pulled this together from ${results.map((r) => AGENT_LABEL[r.agent]).join(" + ")}:`, "", ...parts].join(
      "\n",
    ),
    sources,
    actionCards,
    meetingIntake,
    clarifyOptions,
  };
}
