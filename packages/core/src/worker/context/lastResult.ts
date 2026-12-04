/**
 * Structured "last result" from a read-only turn — source of truth for
 * follow-ups like "which email is most important" / "the second one".
 */

export type LastResultEmail = {
  ordinal: number;
  id: string;
  from: string;
  subject: string;
  bucket?: string;
  deadline?: string;
  summary?: string;
};

export type LastResultEvent = {
  ordinal: number;
  id: string;
  title: string;
  start: string;
};

export type LastResultTask = {
  ordinal: number;
  id: string;
  title: string;
  due?: string;
};

export type LastResult = {
  kind: "briefing" | "recap" | "email_list" | "calendar";
  date?: string;
  emails: LastResultEmail[];
  events: LastResultEvent[];
  tasks?: LastResultTask[];
};

export function hasUsableLastResult(
  last?: LastResult | null,
): last is LastResult {
  return Boolean(last && (last.emails.length > 0 || last.events.length > 0));
}

export function buildLastResultPromptLines(last: LastResult | undefined): string[] {
  if (!last || (!last.emails.length && !last.events.length && !(last.tasks?.length))) {
    return ["(none — no prior list this chat)"];
  }
  const lines: string[] = [
    `Kind: ${last.kind}${last.date ? ` · date: ${last.date}` : ""}`,
  ];
  if (last.emails.length) {
    lines.push("Emails:");
    for (const e of last.emails) {
      const bits = [
        `id=${e.id}`,
        e.from ? `from ${e.from}` : null,
        e.subject ? `subject ${e.subject}` : null,
        e.bucket ? `bucket ${e.bucket}` : null,
        e.deadline ? `deadline ${e.deadline}` : null,
        e.summary ? `summary ${e.summary}` : null,
      ].filter(Boolean);
      lines.push(`${e.ordinal}. ${bits.join(" · ")}`);
    }
  }
  if (last.events.length) {
    lines.push("Events:");
    for (const e of last.events) {
      lines.push(`${e.ordinal}. id=${e.id} · ${e.start} ${e.title}`);
    }
  }
  if (last.tasks?.length) {
    lines.push("Tasks:");
    for (const t of last.tasks) {
      lines.push(`${t.ordinal}. id=${t.id} · ${t.title}${t.due ? ` · due ${t.due}` : ""}`);
    }
  }
  return lines;
}

export function emailFromDisplay(from: string): string {
  const local = from.split("@")[0] ?? from;
  return local.replace(/[._]+/g, " ").trim() || from;
}

const VIP_HINT =
  /\b(manager|markus|legal|contract|vertrag|deadline|frist|urgent|dringend|asap|wichtig)\b/i;

function emailRankScore(e: LastResultEmail): number {
  let score = 0;
  if (e.bucket === "needs_you") score += 40;
  else if (e.bucket === "needs_manager") score += 30;
  else if (e.bucket === "quick_reply") score += 20;
  if (e.deadline) score += 25;
  if (VIP_HINT.test(`${e.from} ${e.subject} ${e.summary ?? ""}`)) score += 15;
  if (/\b(contract|vertrag|deadline|frist|urgent|campaign|offer)\b/i.test(
    `${e.subject} ${e.summary ?? ""}`,
  )) {
    score += 10;
  }
  // Prefer earlier ordinals on ties (stable with list order)
  score += Math.max(0, 10 - e.ordinal);
  return score;
}

export function rankLastResultEmails(emails: LastResultEmail[]): Array<LastResultEmail & { why: string }> {
  const scored = emails.map((e) => {
    const reasons: string[] = [];
    if (e.bucket === "needs_you") reasons.push("needs your reply");
    else if (e.bucket === "needs_manager") reasons.push("needs manager");
    if (e.deadline) reasons.push(`deadline: ${e.deadline}`);
    if (VIP_HINT.test(`${e.from} ${e.subject}`)) reasons.push("VIP / contract cue");
    if (!reasons.length) reasons.push("from the list you just saw");
    return { ...e, score: emailRankScore(e), why: reasons.join("; ") };
  });
  scored.sort((a, b) => b.score - a.score || a.ordinal - b.ordinal);
  return scored.map(({ score: _s, ...rest }) => rest);
}

export function pickLastResultEmail(
  last: LastResult | undefined,
  ordinal: number,
): LastResultEmail | undefined {
  if (!last?.emails.length) return undefined;
  return last.emails.find((e) => e.ordinal === ordinal) ?? last.emails[ordinal - 1];
}

/** Parse "the first", "die zweite", "2nd", etc. → 1-based ordinal. */
export function parseListOrdinal(text: string): number | null {
  const t = text.toLowerCase();
  if (/\b(first|1st|erste[rn]?|eins)\b/i.test(t)) return 1;
  if (/\b(second|2nd|zweite[rn]?|zwei)\b/i.test(t)) return 2;
  if (/\b(third|3rd|dritte[rn]?|drei)\b/i.test(t)) return 3;
  const m = t.match(/\b(?:number|nr\.?|#|nummer)\s*(\d+)\b/i) ?? t.match(/\b(\d+)(?:\s*\.|\s*st|\s*nd|\s*rd|\s*th)\b/);
  if (m?.[1]) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 9) return n;
  }
  return null;
}

export function wantsEmailPriority(text: string): boolean {
  const t = text.toLowerCase();
  return (
    /\b(most important|more important|priorit|welche mail|wichtigst|am wichtigsten|what's the priority|whats the priority|which email)\b/i.test(
      t,
    ) ||
    (/\b(important|wichtig)\b/i.test(t) && /\b(email|mail|mails|emails|thread)\b/i.test(t))
  );
}

export function wantsOrdinalFollowUp(text: string): boolean {
  const t = text.toLowerCase();
  return (
    parseListOrdinal(t) != null &&
    (/\b(one|email|mail|that|this|und die|die |der |das )\b/i.test(t) ||
      /^(and |und )?(the |die |der )?(first|second|third|1st|2nd|3rd|erste|zweite|dritte)\b/i.test(
        t.trim(),
      ))
  );
}

export function wantsReplyToOrdinal(text: string): boolean {
  return (
    /\b(reply|respond|answer|draft|antworte|antwort)\b/i.test(text) &&
    parseListOrdinal(text) != null
  );
}
