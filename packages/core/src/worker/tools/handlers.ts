import type { ActionCard } from "../../schemas.ts";
import type { BriefingDoc, MeetingBriefDoc } from "../../model.ts";
import { buildDailyBriefing, type BriefingInboxItem } from "../dailyBriefing.ts";
import { draftReply } from "../draftReply.ts";
import { buildMeetingBrief } from "../meetingBrief.ts";
import { ASSISTANT_NAME, DEFAULT_ATHLETE_PROFILE } from "../profile.ts";
import { triageMessageSync } from "../hybrid.ts";
import {
  buildMeetingIntake,
  meetingIntakeToActionCard,
  parseMeetingRequest,
} from "../scheduleMeeting.ts";
import type { AssistantContext, AssistantTurnResult } from "../assistantTypes.ts";
import type { ToolName } from "./registry.ts";
import type {
  CreateMeetingArgsT,
  DailyBriefingArgsT,
  FindFreeSlotsArgsT,
  GeneralChatArgsT,
  SearchEmailArgsT,
  SetReminderArgsT,
  TrackReplyArgsT,
} from "./zodSchemas.ts";

function triagedInbox(ctx: AssistantContext): BriefingInboxItem[] {
  if (ctx.inbox?.length) return ctx.inbox;
  return ctx.messages
    .filter((m) => !m.labels.includes("SENT") && !m.labels.includes("CATEGORY_PROMOTIONS"))
    .map((message) => {
      const triage = triageMessageSync({ message, body: ctx.bodies?.[message.sourceMessageId] });
      return {
        messageId: message.sourceMessageId,
        bucket: triage.bucket,
        summary: triage.summary,
        deadlines: triage.deadlines,
        subject: message.subject,
        from: message.from,
        receivedAt: message.receivedAt,
      };
    });
}

function searchEmails(ctx: AssistantContext, query: string, limit = 5): BriefingInboxItem[] {
  const q = query.toLowerCase();
  return triagedInbox(ctx)
    .filter((i) => {
      const body = ctx.bodies?.[i.messageId] ?? "";
      return `${i.subject} ${i.from} ${i.summary} ${body}`.toLowerCase().includes(q);
    })
    .slice(0, limit);
}

function formatBriefing(b: BriefingDoc): string {
  const lines = [
    `Schedule: ${b.scheduleSummary}`,
    b.conflicts[0] ? `Conflict: ${b.conflicts[0].note}` : null,
    b.topEmails.length
      ? `Top emails:\n${b.topEmails.map((t, i) => `${i + 1}. ${t.summary}`).join("\n")}`
      : null,
    b.deadlines.length ? `Deadlines: ${b.deadlines.join("; ")}` : null,
    b.restGaps.length ? `Protect: ${b.restGaps[0]}` : null,
  ].filter(Boolean);
  return lines.join("\n");
}

function resolveDateToken(token: string | undefined, now: Date): string {
  const t = (token ?? "today").toLowerCase().trim();
  if (t === "today" || t === "heute") return now.toISOString().slice(0, 10);
  if (t === "tomorrow" || t === "morgen") {
    const d = new Date(now);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  return t;
}

export function runToolHandler(
  tool: ToolName,
  args: unknown,
  ctx: AssistantContext,
  userText: string,
): AssistantTurnResult {
  const profile = ctx.profile ?? DEFAULT_ATHLETE_PROFILE;
  const assistantName = profile.assistantName ?? ASSISTANT_NAME;
  const now = ctx.now ?? new Date();
  const sources: string[] = [];
  const actionCards: ActionCard[] = [];

  switch (tool) {
    case "find_free_slots": {
      const a = args as FindFreeSlotsArgsT;
      const dateHint =
        a.date.toLowerCase() === "tomorrow" || a.date.toLowerCase() === "morgen"
          ? "tomorrow"
          : a.date.toLowerCase().includes("tuesday")
            ? "tuesday"
            : a.date.toLowerCase().includes("monday")
              ? "monday"
              : undefined;
      const proposal = parseMeetingRequest({
        text: [
          userText,
          a.durationMinutes ? `${a.durationMinutes} min` : "",
          a.partOfDay ?? "",
          dateHint === "tomorrow" ? "tomorrow" : a.date,
        ]
          .filter(Boolean)
          .join(" "),
        events: ctx.events,
        profile,
        now,
      });
      if (a.durationMinutes) proposal.durationMinutes = a.durationMinutes;
      if (a.partOfDay) proposal.partOfDay = a.partOfDay;
      const intake = buildMeetingIntake(proposal);
      return {
        message: {
          role: "assistant",
          text: [
            `Here are free times around ${resolveDateToken(a.date, now)} (Europe/Berlin).`,
            "Pick a slot, name, duration — Skip optional attendees/location — then Propose → Approve.",
          ].join("\n"),
          sources,
          contextRef: ctx.contextRef,
        },
        actionCards: [],
        meetingIntake: intake,
      };
    }
    case "create_meeting": {
      const a = args as CreateMeetingArgsT;
      const proposal = parseMeetingRequest({
        text: `${a.title} ${a.start} ${a.durationMinutes} min ${a.attendees ?? ""}`,
        events: ctx.events,
        profile,
        now,
      });
      const slot = proposal.suggestedSlots[0];
      if (!slot || !a.title || !a.durationMinutes) {
        const intake = buildMeetingIntake(proposal);
        return {
          message: {
            role: "assistant",
            text: "I still need a couple of details before proposing the event.",
            sources,
            contextRef: ctx.contextRef,
          },
          actionCards: [],
          meetingIntake: intake,
        };
      }
      const card = meetingIntakeToActionCard({
        title: a.title,
        durationMinutes: a.durationMinutes,
        start: slot.start,
        end: slot.end,
        attendees: a.attendees,
        location: a.location,
        conferenceLink: a.conferenceLink,
      });
      actionCards.push(card);
      return {
        message: {
          role: "assistant",
          text: `Proposed “${a.title}”. Approve to create in Google — nothing is written without you.`,
          sources,
          actionCards,
          contextRef: ctx.contextRef,
        },
        actionCards,
      };
    }
    case "set_reminder": {
      const a = args as SetReminderArgsT;
      actionCards.push({
        type: "create_reminder",
        title: "Create reminder",
        summary: a.text,
        payload: { when: a.when, text: a.text },
        status: "proposed",
      });
      return {
        message: {
          role: "assistant",
          text: "Reminder proposed. Approve to save it — nothing is scheduled without you.",
          sources,
          actionCards,
          contextRef: ctx.contextRef,
        },
        actionCards,
      };
    }
    case "search_email": {
      const a = args as SearchEmailArgsT;
      // Context-seeded draft reply when Ask opened on a message
      if (
        ctx.contextRef &&
        (ctx.contextRef === a.query || /reply|draft|accept/i.test(userText))
      ) {
        const message = ctx.messages.find((m) => m.sourceMessageId === ctx.contextRef);
        if (message) {
          const draft = draftReply({
            message,
            body: ctx.bodies?.[message.sourceMessageId],
            intent: userText,
          });
          sources.push(message.sourceMessageId);
          actionCards.push({
            type: "send_email",
            title: "Send reply",
            summary: draft.body.slice(0, 140),
            payload: {
              to: message.from,
              subject: `Re: ${message.subject}`,
              body: draft.body,
              threadId: message.threadId,
              messageId: message.sourceMessageId,
              sources: draft.sources,
            },
            status: "proposed",
            sources: draft.sources,
          });
          return {
            message: {
              role: "assistant",
              text: `Draft ready for “${message.subject}”. Approve to send — nothing goes out without you.`,
              sources,
              actionCards,
              contextRef: ctx.contextRef,
            },
            actionCards,
          };
        }
      }
      const hits = searchEmails(ctx, a.query, 4);
      sources.push(...hits.map((h) => h.messageId));
      return {
        message: {
          role: "assistant",
          text: hits.length
            ? hits.map((h, i) => `${i + 1}. ${h.subject} — ${h.summary}`).join("\n")
            : "No matching emails in the demo inbox.",
          sources,
          contextRef: ctx.contextRef,
        },
        actionCards,
      };
    }
    case "daily_briefing": {
      const a = args as DailyBriefingArgsT;
      void a;
      const inbox = triagedInbox(ctx);
      const briefing = buildDailyBriefing({
        date: now,
        events: ctx.events,
        conflicts: ctx.conflicts,
        inbox,
        profile,
        now,
      });
      sources.push(...briefing.sourceMessageIds);
      return {
        message: {
          role: "assistant",
          text: formatBriefing(briefing),
          sources,
          contextRef: ctx.contextRef,
        },
        actionCards,
      };
    }
    case "track_reply": {
      const a = args as TrackReplyArgsT;
      const fromContext = a.messageId
        ? ctx.messages.find((m) => m.sourceMessageId === a.messageId)
        : ctx.contextRef
          ? ctx.messages.find((m) => m.sourceMessageId === ctx.contextRef)
          : undefined;
      const byThread = a.threadId
        ? ctx.messages.find((m) => m.threadId === a.threadId)
        : undefined;
      const byQuery = a.query ? searchEmails(ctx, a.query, 1)[0] : undefined;
      const message =
        fromContext ??
        byThread ??
        (byQuery ? ctx.messages.find((m) => m.sourceMessageId === byQuery.messageId) : undefined) ??
        ctx.messages.find((m) => m.sourceMessageId === "g_msg_deadline_hidden");
      if (!message) {
        return {
          message: {
            role: "assistant",
            text: "Which thread should I watch? Open an email and tap Ask, or name the sender.",
            sources,
            contextRef: ctx.contextRef,
          },
          actionCards: [],
        };
      }
      sources.push(message.sourceMessageId);
      actionCards.push({
        type: "track_reply",
        title: "Track reply",
        summary: `Watch “${message.subject}” for an answer`,
        payload: { threadId: message.threadId, messageId: message.sourceMessageId },
        status: "proposed",
        sources: [message.sourceMessageId],
      });
      return {
        message: {
          role: "assistant",
          text: "I can watch that thread and nudge you if it goes quiet. Approve to start tracking.",
          sources,
          actionCards,
          contextRef: ctx.contextRef,
        },
        actionCards,
      };
    }
    case "general_chat": {
      const a = args as GeneralChatArgsT;
      if (a.replyHint === "greeting" || /hi|hello|hey|who are you/i.test(userText)) {
        return {
          message: {
            role: "assistant",
            text: `I'm ${assistantName} — your chief of staff. I triage mail, brief meetings, and draft actions; you approve anything outbound.`,
            sources: [],
            contextRef: ctx.contextRef,
          },
          actionCards: [],
        };
      }
      if (/meeting brief|prep for|who is/i.test(userText)) {
        const event = ctx.events.find((e) => e.status !== "cancelled") ?? ctx.events[0];
        if (event) {
          const brief: MeetingBriefDoc = buildMeetingBrief({
            event,
            messages: ctx.messages.map((message) => ({
              message,
              body: ctx.bodies?.[message.sourceMessageId],
              summary: message.snippet,
            })),
            profile,
            now,
          });
          sources.push(...brief.pastEmailIds);
          return {
            message: {
              role: "assistant",
              text: [
                `Brief for “${event.title}”`,
                `Who: ${brief.who.join(", ") || "unknown"}`,
                `Open: ${brief.openPoints.join("; ")}`,
                `Goal: ${brief.goal}`,
              ].join("\n"),
              sources,
              contextRef: ctx.contextRef,
            },
            actionCards,
          };
        }
      }
      const top = triagedInbox(ctx)
        .filter((i) => i.bucket === "needs_you")
        .slice(0, 3);
      sources.push(...top.map((t) => t.messageId));
      return {
        message: {
          role: "assistant",
          text: [
            `${assistantName} here — I can brief today, search mail, draft replies, track threads, set reminders, or propose meetings.`,
            top.length ? `Right now needing you:\n${top.map((t) => `• ${t.summary}`).join("\n")}` : null,
            "Try: “What's urgent today?”",
          ]
            .filter(Boolean)
            .join("\n\n"),
          sources,
          contextRef: ctx.contextRef,
        },
        actionCards,
      };
    }
    default: {
      const _exhaustive: never = tool;
      void _exhaustive;
      return runToolHandler("general_chat", {}, ctx, userText);
    }
  }
}

/** One short clarifying question when required tool args are missing. */
export function clarifyingQuestion(tool: ToolName, missing: string[]): string {
  const field = missing[0] ?? "details";
  switch (tool) {
    case "find_free_slots":
      return "Which day should I look for free times?";
    case "create_meeting":
      if (field.includes("title")) return "What should we call the meeting?";
      if (field.includes("start")) return "When should it start?";
      if (field.includes("duration")) return "How long should it be?";
      return "What is missing for the meeting — title, start, or duration?";
    case "set_reminder":
      return field.includes("when") ? "When should I remind you?" : "What should I remind you about?";
    case "search_email":
      return "What should I search for in your mail?";
    case "track_reply":
      return "Which thread should I watch?";
    default:
      return "Can you say that another way?";
  }
}
