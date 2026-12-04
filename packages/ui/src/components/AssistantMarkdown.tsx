import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { sanitizeAssistantMarkdown } from "@chief/core";

/** Safe subset — no raw HTML, headings, images, code, or tables. */
const COMPONENTS: Components = {
  p: ({ children }) => <p className="assistant-md__p">{children}</p>,
  ul: ({ children }) => <ul className="assistant-md__ul">{children}</ul>,
  ol: ({ children }) => <ol className="assistant-md__ol">{children}</ol>,
  li: ({ children }) => <li className="assistant-md__li">{children}</li>,
  strong: ({ children }) => <strong className="assistant-md__strong">{children}</strong>,
  em: ({ children }) => <em>{children}</em>,
  br: () => <br />,
  a: ({ href, children }) => {
    const safe =
      typeof href === "string" && /^https?:\/\//i.test(href) ? href : undefined;
    if (!safe) return <span>{children}</span>;
    return (
      <a href={safe} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    );
  },
  // Strip disallowed nodes
  h1: ({ children }) => <p className="assistant-md__p">{children}</p>,
  h2: ({ children }) => <p className="assistant-md__p">{children}</p>,
  h3: ({ children }) => <p className="assistant-md__p">{children}</p>,
  h4: ({ children }) => <p className="assistant-md__p">{children}</p>,
  h5: ({ children }) => <p className="assistant-md__p">{children}</p>,
  h6: ({ children }) => <p className="assistant-md__p">{children}</p>,
  code: ({ children }) => <span>{children}</span>,
  pre: ({ children }) => <p className="assistant-md__p">{children}</p>,
  img: () => null,
  table: () => null,
  thead: () => null,
  tbody: () => null,
  tr: () => null,
  th: () => null,
  td: () => null,
  hr: () => null,
  blockquote: ({ children }) => <p className="assistant-md__p">{children}</p>,
};

export function AssistantMarkdown({ text }: { text: string }) {
  const trimmed = sanitizeAssistantMarkdown(text);
  if (!trimmed) return null;
  return (
    <div className="assistant-md">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={COMPONENTS}>
        {trimmed}
      </ReactMarkdown>
    </div>
  );
}
