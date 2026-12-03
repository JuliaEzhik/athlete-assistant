import { z } from "zod";
import type { ToolName } from "./registry.ts";

export const FindFreeSlotsArgs = z.object({
  date: z.string().min(1),
  range: z.string().optional(),
  durationMinutes: z.number().positive().max(480).optional(),
  partOfDay: z.enum(["morning", "afternoon", "evening"]).optional(),
  attendee: z.string().optional(),
});

export const CreateMeetingArgs = z.object({
  title: z.string().min(1),
  start: z.string().min(1),
  durationMinutes: z.number().positive().max(480),
  attendees: z.string().optional(),
  location: z.string().optional(),
  conferenceLink: z.string().optional(),
});

export const SetReminderArgs = z.object({
  text: z.string().min(1),
  when: z.string().min(1),
});

export const SearchEmailArgs = z.object({
  query: z.string().min(1),
});

export const DraftReplyArgs = z.object({
  messageId: z.string().optional(),
  query: z.string().optional(),
  fromHint: z.string().optional(),
  topic: z.string().optional(),
  intent: z.string().optional(),
});

export const ReadEmailArgs = z.object({
  messageId: z.string().optional(),
  query: z.string().optional(),
});

export const DailyBriefingArgs = z.object({
  date: z.string().optional(),
});

export const ListConflictsArgs = z.object({
  range: z.string().optional(),
});

export const TrackReplyArgs = z.object({
  threadId: z.string().optional(),
  messageId: z.string().optional(),
  query: z.string().optional(),
});

export const GeneralChatArgs = z.object({
  replyHint: z.string().optional(),
  eventName: z.string().optional(),
});

export const FindContactArgs = z.object({
  query: z.string().min(1),
});

export const TOOL_ZOD: Record<ToolName, z.ZodTypeAny> = {
  find_free_slots: FindFreeSlotsArgs,
  create_meeting: CreateMeetingArgs,
  set_reminder: SetReminderArgs,
  search_email: SearchEmailArgs,
  draft_reply: DraftReplyArgs,
  read_email: ReadEmailArgs,
  daily_briefing: DailyBriefingArgs,
  list_conflicts: ListConflictsArgs,
  track_reply: TrackReplyArgs,
  find_contact: FindContactArgs,
  general_chat: GeneralChatArgs,
};

export type FindFreeSlotsArgsT = z.infer<typeof FindFreeSlotsArgs>;
export type CreateMeetingArgsT = z.infer<typeof CreateMeetingArgs>;
export type SetReminderArgsT = z.infer<typeof SetReminderArgs>;
export type SearchEmailArgsT = z.infer<typeof SearchEmailArgs>;
export type DraftReplyArgsT = z.infer<typeof DraftReplyArgs>;
export type ReadEmailArgsT = z.infer<typeof ReadEmailArgs>;
export type DailyBriefingArgsT = z.infer<typeof DailyBriefingArgs>;
export type ListConflictsArgsT = z.infer<typeof ListConflictsArgs>;
export type TrackReplyArgsT = z.infer<typeof TrackReplyArgs>;
export type FindContactArgsT = z.infer<typeof FindContactArgs>;
export type GeneralChatArgsT = z.infer<typeof GeneralChatArgs>;

export function validateToolArgs(
  name: ToolName,
  args: unknown,
): { ok: true; data: unknown } | { ok: false; missing: string[]; error: string } {
  const schema = TOOL_ZOD[name];
  const parsed = schema.safeParse(args ?? {});
  if (parsed.success) return { ok: true, data: parsed.data };
  const missing = parsed.error.issues
    .filter((i) => i.code === "invalid_type" || i.code === "too_small")
    .map((i) => i.path.join(".") || "args");
  return {
    ok: false,
    missing: [...new Set(missing.length ? missing : parsed.error.issues.map((i) => i.path.join(".")))],
    error: parsed.error.message,
  };
}
