/**
 * Email-context suggestion chips (Iselle opened from an inbox card). Each chip
 * maps straight to a tool on the pinned email instead of parsing the sentence.
 */
import type { AssistantContext, AssistantTurnResult } from "./assistantTypes.ts";
import { runToolHandler } from "./tools/handlers.ts";
import { addDaysToIsoDate, DEFAULT_TZ, localDateInTz } from "./time.ts";
import { previewBlurbFromBody } from "./triageLocal.ts";

type PinnedEmail = {
  messageId: string;
  subject: string;
  from: string;
  body: string;
};

function pinnedEmail(ctx: AssistantContext): PinnedEmail | null {
  const id = ctx.activeEmail?.messageId || ctx.focus?.focusedMessageId || ctx.contextRef;
  if (!id) return null;
  const msg = ctx.messages.find((m) => m.sourceMessageId === id);
  const body =
    ctx.bodies?.[id]?.trim() ||
    ctx.activeEmail?.bodyPreview?.trim() ||
    msg?.snippet?.trim() ||
    ctx.activeEmail?.summary?.trim() ||
    "";
  const subject = msg?.subject ?? ctx.activeEmail?.subject ?? "";
  const from = msg?.from ?? ctx.activeEmail?.from ?? "";
  if (!subject && !body) return null;
  return { messageId: id, subject, from, body };
}

/** Email chips only route directly when Iselle knows which email they refer to. */
export function hasPinnedEmail(
  ctx: AssistantContext,
  focus?: AssistantContext["focus"],
): boolean {
  return pinnedEmail(focus ? { ...ctx, focus } : ctx) !== null;
}

function senderName(from: string): string {
  const local = from.split("@")[0] ?? from;
  return local.replace(/[._]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function reminderText(email: PinnedEmail): string {
  return email.subject ? `Answer “${email.subject}”` : "Answer this email";
}

function tomorrowAt(ctx: AssistantContext, hhmm: string): string {
  const tz = ctx.timeZone ?? DEFAULT_TZ;
  const today = localDateInTz(ctx.now ?? new Date(), tz);
  return `${addDaysToIsoDate(today, 1)}T${hhmm}`;
}

function noEmail(ctx: AssistantContext): AssistantTurnResult {
  return {
    message: {
      role: "assistant",
      text: "Which email do you mean? Open it from the inbox and ask again.",
      sources: [],
      contextRef: ctx.contextRef,
    },
    actionCards: [],
    toolUsed: "read_email",
  };
}

const SIGNOFF_RE =
  /^(best|thanks|thank you|cheers|regards|kind regards|best regards|viele grüße|liebe grüße|lg|mfg|gruß)\b[\s,!.]*[^.!?]{0,60}$/i;

const REMINDER_CHIP_RE = /^remind me at (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}) to (.+)$/i;

/** Time chip from the custom-reminder question (exact value built in askReminderTime). */
export function runReminderChip(prompt: string, ctx: AssistantContext): AssistantTurnResult | null {
  const m = prompt.trim().match(REMINDER_CHIP_RE);
  if (!m) return null;
  const what = m[2]!.trim();
  return {
    ...runToolHandler(
      "set_reminder",
      { when: m[1]!, text: what.charAt(0).toUpperCase() + what.slice(1) },
      ctx,
      prompt,
    ),
    toolUsed: "set_reminder",
  };
}

function managerHandoff(email: PinnedEmail): AssistantTurnResult {
  const blurb = previewBlurbFromBody(email.body, "", 3);
  const points = blurb
    .split(/(?<=[.!?…])\s+/)
    .map((s) => s.trim())
    .filter((s) => s && !SIGNOFF_RE.test(s));
  const lines = [
    `**For your manager** — ${email.subject || "email"} (from ${senderName(email.from)})`,
    "",
    ...(points.length ? points.map((p) => `- ${p}`) : ["- No body text stored for this email."]),
  ];
  return {
    message: {
      role: "assistant",
      text: lines.join("\n"),
      sources: [email.messageId],
      contextRef: email.messageId,
    },
    actionCards: [],
    toolUsed: "read_email",
  };
}

function askReminderTime(email: PinnedEmail, ctx: AssistantContext): AssistantTurnResult {
  const what = reminderText(email);
  const options = [
    { label: "Tonight 19:00", when: `${localDateInTz(ctx.now ?? new Date(), ctx.timeZone ?? DEFAULT_TZ)}T19:00` },
    { label: "Tomorrow 09:00", when: tomorrowAt(ctx, "09:00") },
    { label: "Tomorrow 15:00", when: tomorrowAt(ctx, "15:00") },
  ];
  return {
    message: {
      role: "assistant",
      text: `When should I remind you to answer “${email.subject || "this email"}”?`,
      sources: [email.messageId],
      contextRef: email.messageId,
      clarifyOptions: options.map((o) => ({
        label: o.label,
        value: `Remind me at ${o.when} to ${what.charAt(0).toLowerCase()}${what.slice(1)}`,
      })),
    },
    actionCards: [],
    toolUsed: "set_reminder",
  };
}

/** Handle an email-context chip, or null when the prompt needs normal routing. */
export function runEmailStarter(prompt: string, ctx: AssistantContext): AssistantTurnResult | null {
  const p = prompt.trim().toLowerCase();
  const email = pinnedEmail(ctx);
  if (!email) return null;

  if (/^what was the original email about/.test(p)) {
    return runToolHandler("read_email", { messageId: email.messageId }, ctx, prompt);
  }
  if (/^summarize this email for my manager/.test(p)) {
    return managerHandoff(email);
  }
  if (/^set a reminder to answer this email tomorrow afternoon/.test(p)) {
    return {
      ...runToolHandler(
        "set_reminder",
        { text: reminderText(email), when: tomorrowAt(ctx, "15:00") },
        ctx,
        prompt,
      ),
      toolUsed: "set_reminder",
    };
  }
  if (/^set a custom reminder for this email/.test(p)) {
    return askReminderTime(email, ctx);
  }
  return null;
}
