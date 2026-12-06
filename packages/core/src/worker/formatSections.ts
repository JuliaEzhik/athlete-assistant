/**
 * Shared user-facing reply layout for briefings, recaps, lists.
 * Lead sentence + bold section labels; cap 5 items; no raw ids.
 */

export type FormatLang = "en" | "de";

export type FormatSection = {
  title: string;
  items: string[];
  /** Force 1. 2. 3. — also auto for email-like titles. */
  numbered?: boolean;
};

const EMAIL_TITLES =
  /^(emails?|e-?mails?|needs attention|emails needing|open items|nachrichten|mails?)$/i;

const LABELS: Record<
  FormatLang,
  Record<
    | "calendar"
    | "emails"
    | "deadlines"
    | "conflicts"
    | "protect"
    | "meetings"
    | "openItems"
    | "reminders"
    | "missed"
    | "helpWith"
    | "tryAsking",
    string
  >
> = {
  en: {
    calendar: "Calendar",
    emails: "Emails",
    deadlines: "Deadlines",
    conflicts: "Conflicts",
    protect: "Protect",
    meetings: "Meetings",
    openItems: "Open items",
    reminders: "Reminders",
    missed: "Missed or declined",
    helpWith: "I can help with",
    tryAsking: "Try asking",
  },
  de: {
    calendar: "Kalender",
    emails: "E-Mails",
    deadlines: "Fristen",
    conflicts: "Konflikte",
    protect: "Schützen",
    meetings: "Termine",
    openItems: "Offene Punkte",
    reminders: "Erinnerungen",
    missed: "Verpasst oder abgesagt",
    helpWith: "Ich kann helfen mit",
    tryAsking: "Probier z. B.",
  },
};

export function detectReplyLang(text: string): FormatLang {
  return /\b(der|die|das|und|ich|heute|morgen|gestern|bitte|welche|was|wie|für|nicht|einen|eine|termin|frist|fällig|wichtig|antwort|antworte|verfolgen|verfolge|betreff|gefunden|absender|soll|zeig|meine|woche|passt|danke|liegt|hab|erinnerungen|erinnerung|erinnere|mich|stunden|minuten|steht|ansteht|frei|zeit|donnerstag|mittwoch|dienstag|montag|freitag|samstag|sonntag|ans|aufs)\b/i.test(
    text,
  )
    ? "de"
    : "en";
}

export function sectionLabel(
  key: keyof (typeof LABELS)["en"],
  lang: FormatLang,
): string {
  return LABELS[lang][key];
}

/** Fri 4 Dec / Fr, 4. Dez */
export function formatDayLabel(
  isoOrDate: string | Date,
  lang: FormatLang,
  tz = "Europe/Berlin",
): string {
  const d =
    typeof isoOrDate === "string" && /^\d{4}-\d{2}-\d{2}/.test(isoOrDate)
      ? new Date(`${isoOrDate.slice(0, 10)}T12:00:00Z`)
      : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return String(isoOrDate);
  if (lang === "de") {
    return d.toLocaleDateString("de-DE", {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone: tz,
    });
  }
  return d.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: tz,
  });
}

/** 24h HH:MM */
export function formatClock24(
  iso: string | Date,
  tz = "Europe/Berlin",
): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: tz,
  });
}

function stripLeadingBullet(item: string): string {
  return item.replace(/^[•·\-]\s*/, "").replace(/^\d+\.\s+/, "").trim();
}

function shouldNumber(section: FormatSection): boolean {
  if (section.numbered != null) return section.numbered;
  return EMAIL_TITLES.test(section.title.trim());
}

/**
 * Build a structured reply. Empty sections are dropped.
 * Caps each section at 5 items (+N more / +N weitere).
 */
export function formatSections(
  sections: FormatSection[],
  opts: { lang: FormatLang; lead: string; followUp?: string },
): string {
  const filled = sections
    .map((s) => ({
      ...s,
      items: s.items.map(stripLeadingBullet).filter(Boolean),
    }))
    .filter((s) => s.items.length > 0);

  const parts: string[] = [];
  const lead = opts.lead.trim();
  if (lead) parts.push(lead);

  for (const s of filled) {
    const title = s.title.replace(/^\*\*|\*\*$/g, "").trim();
    const numbered = shouldNumber(s);
    const extra = Math.max(0, s.items.length - 5);
    const shown = s.items.slice(0, 5);
    const more =
      extra > 0
        ? opts.lang === "de"
          ? `+${extra} weitere`
          : `+${extra} more`
        : null;
    const lines = shown.map((item, i) => {
      // Indent continuation lines so GFM keeps one <li> for stacked items.
      const body = item.replace(/\n/g, "\n   ");
      return numbered ? `${i + 1}. ${body}` : `- ${body}`;
    });
    if (more) lines.push(more);
    // Blank line after label so GFM lists parse as real <ul>/<ol>
    parts.push(`**${title}**\n\n${lines.join("\n")}`);
  }

  if (opts.followUp?.trim()) parts.push(opts.followUp.trim());
  return parts.join("\n\n");
}

const SECTION_LABEL = /^\*\*[^*]+\*\*\s*$/;

/**
 * Clean model markdown: unwrap whole-message bold, fix odd **, turn • into - lists,
 * put blank lines around section labels. Keeps legitimate **Label** lines.
 */
export function sanitizeAssistantMarkdown(text: string): string {
  let t = text.replace(/\r\n/g, "\n").trim();
  if (!t) return t;

  // Whole string wrapped in one **…**
  const wrapped = t.match(/^\*\*([\s\S]*)\*\*$/);
  if (wrapped && !wrapped[1]!.includes("**")) {
    t = wrapped[1]!.trim();
  }

  // Per-line: strip runaway bold only when the line has an odd ** count.
  // Balanced pairs like `1. **Tue 8 Dec · 09:00–10:00**` stay untouched.
  t = t
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (SECTION_LABEL.test(trimmed)) return trimmed;
      let L = line;
      const count = (L.match(/\*\*/g) ?? []).length;
      if (count % 2 === 1) {
        if (/^\*\*/.test(L)) L = L.replace(/^\*\*\s*/, "");
        else if (/\*\*$/.test(L)) L = L.replace(/\s*\*\*$/, "");
      }
      return L;
    })
    .join("\n");

  // Odd number of ** → drop the last stray marker
  const markers = t.match(/\*\*/g);
  if (markers && markers.length % 2 === 1) {
    const last = t.lastIndexOf("**");
    if (last >= 0) t = t.slice(0, last) + t.slice(last + 2);
  }

  // Bullet character → markdown list marker
  t = t.replace(/^[•·]\s+/gm, "- ");

  // Blank line before section labels; blank line between label and list
  const lines = t.split("\n");
  const normalized: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const prev = normalized[normalized.length - 1];
    const isLabel = SECTION_LABEL.test(line.trim());
    const isList = /^(\- |\d+\.\s)/.test(line);
    if (isLabel && normalized.length && prev !== "") normalized.push("");
    if (isList && prev && SECTION_LABEL.test(prev.trim()) && prev !== "") {
      // already may have blank; ensure one
      if (prev !== "") {
        /* label then list — insert blank if missing */
      }
    }
    if (isList && prev && SECTION_LABEL.test(prev.trim())) {
      normalized.push("");
    }
    normalized.push(line);
  }
  return normalized
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Short factual answer: stay prose (no section labels / lists of 1–2).
 * Multi-section or 3+ items → formatSections.
 */
export function formatReplyOrProse(
  sections: FormatSection[],
  opts: { lang: FormatLang; lead: string; followUp?: string; forceSections?: boolean },
): string {
  const filled = sections
    .map((s) => ({
      ...s,
      items: s.items.map(stripLeadingBullet).filter(Boolean),
    }))
    .filter((s) => s.items.length > 0);

  const totalItems = filled.reduce((n, s) => n + s.items.length, 0);
  if (
    !opts.forceSections &&
    filled.length <= 1 &&
    totalItems > 0 &&
    totalItems <= 2
  ) {
    const items = filled[0]!.items;
    const lead = opts.lead?.trim() ?? "";
    // Lead already a full short answer → keep it
    if (lead && /[.!?]$/.test(lead) && lead.split(/[.!?]/).filter(Boolean).length <= 3) {
      const key = items[0]!.toLowerCase().replace(/[^a-z0-9äöü]+/gi, " ").trim().split(/\s+/).slice(0, 2).join(" ");
      if (!key || lead.toLowerCase().includes(key.split(" ")[0] ?? key)) {
        return lead;
      }
    }
    if (items.length === 1) {
      const one = items[0]!;
      return lead
        ? `${lead.replace(/\.$/, "")}: ${one}.`.replace(/\.\./g, ".")
        : `${one}${/[.!?]$/.test(one) ? "" : "."}`;
    }
    // two items → short prose join
    return opts.lang === "de"
      ? `${lead ? `${lead} ` : ""}${items[0]} und ${items[1]}.`.trim()
      : `${lead ? `${lead} ` : ""}${items[0]} and ${items[1]}.`.trim();
  }

  return formatSections(filled, opts);
}
