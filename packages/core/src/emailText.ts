/**
 * Email bodies arrive as HTML (Outlook, many Gmail senders) or plain text.
 * Everything Iselle summarises or shows goes through here first.
 */

const ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "’",
  rsquo: "’",
  lsquo: "‘",
  ldquo: "“",
  rdquo: "”",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  euro: "€",
  auml: "ä",
  ouml: "ö",
  uuml: "ü",
  Auml: "Ä",
  Ouml: "Ö",
  Uuml: "Ü",
  szlig: "ß",
  eacute: "é",
  bull: "•",
  middot: "·",
  copy: "©",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === "#") {
      const n = code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[code] ?? ENTITIES[code.toLowerCase()] ?? m;
  });
}

export function looksLikeHtml(s: string): boolean {
  return /<(?:html|head|body|div|p|br|table|span|meta|style)\b/i.test(s);
}

function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(head|style|script|title|xml)\b[\s\S]*?<\/\1>/gi, "")
      // Outlook / Gmail reply quotes
      .replace(/<blockquote\b[\s\S]*?<\/blockquote>/gi, "")
      .replace(/<div\b[^>]*(?:id|class)=["'][^"']*(?:divRplyFwdMsg|gmail_quote|appendonsend)[^"']*["'][\s\S]*$/i, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<li\b[^>]*>/gi, "\n• ")
      .replace(/<\/(?:p|div|h[1-6]|li|tr|table|ul|ol|blockquote)>/gi, "\n")
      .replace(/<(?:p|div|h[1-6]|tr|table|ul|ol)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  );
}

/** Drop the quoted thread under a reply ("On … wrote:", "-----Original Message-----", "Von: …"). */
function stripQuotedThread(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (/^-{2,}\s*(?:original message|ursprüngliche nachricht|forwarded message|weitergeleitete nachricht)/i.test(line)) break;
    if (/^(?:on .{4,120} wrote:|am .{4,120} schrieb .{0,80}:)$/i.test(line)) break;
    if (/^(?:from|von):\s.+/i.test(line) && /^(?:sent|gesendet|date|datum):\s/i.test(lines[i + 1]?.trim() ?? "")) break;
    if (line.startsWith(">")) continue;
    out.push(lines[i]!);
  }
  return out.join("\n");
}

/** Clean plain text: paragraphs kept, HTML/entities/quoted thread removed. */
export function emailBodyToText(raw: string): string {
  const s = String(raw ?? "");
  if (!s.trim()) return "";
  const text = looksLikeHtml(s) ? htmlToText(s) : decodeEntities(s.replace(/\r\n?/g, "\n"));
  return stripQuotedThread(text)
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
