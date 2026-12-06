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
  durationMinutes: z.number().positive().max(480).optional(),
  attendees: z.string().optional(),
  location: z.string().optional(),
  conferenceLink: z.string().optional(),
});

export const SetReminderArgs = z.object({
  text: z.string().min(1),
  when: z.string().min(1),
});

export const ListRemindersArgs = z.object({});

export const CancelReminderArgs = z.object({
  query: z.string().optional(),
  reminderId: z.string().optional(),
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

export const ComposeEmailArgs = z.object({
  to: z.string().optional(),
  intent: z.string().optional(),
  subject: z.string().optional(),
  body: z.string().optional(),
});

export const ReadEmailArgs = z.object({
  messageId: z.string().optional(),
  query: z.string().optional(),
});

export const DailyBriefingArgs = z.object({
  mode: z.string().optional(),
  date: z.string().optional(),
});

export const RecapArgs = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  /** Optional focus: "deadlines" puts Deadlines first. */
  focus: z.string().optional(),
});

export const PrepNextMeetingArgs = z.object({
  titleHint: z.string().optional(),
  ordinal: z.number().int().positive().max(20).optional(),
});

export const ListConflictsArgs = z.object({
  range: z.string().optional(),
  /** Weekday / today / tomorrow / YYYY-MM-DD — filter conflicts to that day. */
  day: z.string().optional(),
  /** Optional daypart filter (morning / afternoon / evening). */
  partOfDay: z.enum(["morning", "afternoon", "evening"]).optional(),
  /** "fix" → per-conflict move/keep/decline chips; default is list. */
  mode: z.enum(["list", "fix"]).optional(),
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

export const PrioritizeEmailsArgs = z.object({
  ordinal: z.number().int().positive().max(20).optional(),
  focus: z.string().optional(),
});

export const MoveMeetingArgs = z.object({
  eventId: z.string().optional(),
  newTime: z.string().optional(),
  titleHint: z.string().optional(),
});

export const EditEventArgs = z.object({
  eventId: z.string().optional(),
  change: z.enum(["duration", "move", "add_attendee", "rename", "location"]),
  durationMinutes: z.number().positive().max(480).optional(),
  newStart: z.string().optional(),
  attendee: z.string().optional(),
  newTitle: z.string().optional(),
  titleHint: z.string().optional(),
});

export const CheckAttendeeAvailabilityArgs = z.object({
  email: z.string().min(1),
  date: z.string().min(1),
  start: z.string().optional(),
  durationMinutes: z.number().positive().max(480).optional(),
});

export const AskClarificationArgs = z.object({
  question: z.string().min(1),
  options: z
    .array(
      z.object({
        label: z.string().min(1),
        value: z.string().min(1),
      }),
    )
    .min(2)
    .max(3),
  best_guess: z.string().optional(),
  missing_slot: z.string().optional(),
  for_tool: z.string().optional(),
});

export const TOOL_ZOD: Record<ToolName, z.ZodTypeAny> = {
  find_free_slots: FindFreeSlotsArgs,
  create_meeting: CreateMeetingArgs,
  move_meeting: MoveMeetingArgs,
  edit_event: EditEventArgs,
  set_reminder: SetReminderArgs,
  list_reminders: ListRemindersArgs,
  cancel_reminder: CancelReminderArgs,
  check_attendee_availability: CheckAttendeeAvailabilityArgs,
  search_email: SearchEmailArgs,
  draft_reply: DraftReplyArgs,
  compose_email: ComposeEmailArgs,
  read_email: ReadEmailArgs,
  daily_briefing: DailyBriefingArgs,
  recap: RecapArgs,
  prep_next_meeting: PrepNextMeetingArgs,
  list_conflicts: ListConflictsArgs,
  track_reply: TrackReplyArgs,
  find_contact: FindContactArgs,
  prioritize_emails: PrioritizeEmailsArgs,
  ask_clarification: AskClarificationArgs,
  general_chat: GeneralChatArgs,
};

export type FindFreeSlotsArgsT = z.infer<typeof FindFreeSlotsArgs>;
export type CreateMeetingArgsT = z.infer<typeof CreateMeetingArgs>;
export type SetReminderArgsT = z.infer<typeof SetReminderArgs>;
export type ListRemindersArgsT = z.infer<typeof ListRemindersArgs>;
export type CancelReminderArgsT = z.infer<typeof CancelReminderArgs>;
export type SearchEmailArgsT = z.infer<typeof SearchEmailArgs>;
export type DraftReplyArgsT = z.infer<typeof DraftReplyArgs>;
export type ComposeEmailArgsT = z.infer<typeof ComposeEmailArgs>;
export type ReadEmailArgsT = z.infer<typeof ReadEmailArgs>;
export type DailyBriefingArgsT = z.infer<typeof DailyBriefingArgs>;
export type RecapArgsT = z.infer<typeof RecapArgs>;
export type PrepNextMeetingArgsT = z.infer<typeof PrepNextMeetingArgs>;
export type ListConflictsArgsT = z.infer<typeof ListConflictsArgs>;
export type TrackReplyArgsT = z.infer<typeof TrackReplyArgs>;
export type FindContactArgsT = z.infer<typeof FindContactArgs>;
export type PrioritizeEmailsArgsT = z.infer<typeof PrioritizeEmailsArgs>;
export type MoveMeetingArgsT = z.infer<typeof MoveMeetingArgs>;
export type EditEventArgsT = z.infer<typeof EditEventArgs>;
export type CheckAttendeeAvailabilityArgsT = z.infer<typeof CheckAttendeeAvailabilityArgs>;
export type AskClarificationArgsT = z.infer<typeof AskClarificationArgs>;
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
