import type { ReactNode } from "react";

/**
 * The bit of Markdown chat answers use: paragraphs, bullet and numbered
 * lists, headings, code blocks, **bold**, *italic* and `code`. Built as React
 * elements (never raw HTML), so nothing in an answer can run as code.
 */
export function Markdown({ text }: { text: string }) {
  return <div className="md">{blocks(text)}</div>;
}

type Block =
  | { kind: "p"; lines: string[] }
  | { kind: "ul" | "ol"; items: string[] }
  | { kind: "h"; text: string }
  | { kind: "code"; lines: string[] };

function blocks(text: string): ReactNode[] {
  const out: Block[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let code: string[] | null = null;
  const last = () => out[out.length - 1];

  for (const line of lines) {
    if (code) {
      if (/^\s*```/.test(line)) {
        out.push({ kind: "code", lines: code });
        code = null;
      } else {
        code.push(line);
      }
      continue;
    }
    if (/^\s*```/.test(line)) {
      code = [];
      continue;
    }
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    const heading = line.match(/^\s*#{1,6}\s+(.*)$/);
    if (bullet || numbered) {
      const kind = bullet ? "ul" : "ol";
      const item = (bullet ?? numbered)![1];
      const prev = last();
      if (prev && prev.kind === kind) prev.items.push(item);
      else out.push({ kind, items: [item] });
    } else if (heading) {
      out.push({ kind: "h", text: heading[1] });
    } else if (!line.trim()) {
      out.push({ kind: "p", lines: [] });   // a break; empty ones are dropped below
    } else {
      const prev = last();
      if (prev && prev.kind === "p") prev.lines.push(line.trim());
      else out.push({ kind: "p", lines: [line.trim()] });
    }
  }
  if (code) out.push({ kind: "code", lines: code });   // an unclosed block while the answer streams

  return out.flatMap((block, i) => {
    switch (block.kind) {
      case "p":
        return block.lines.length
          ? [<p key={i}>{block.lines.flatMap((l, j) => (j ? [<br key={`b${j}`} />, ...inline(l, j)] : inline(l, j)))}</p>]
          : [];
      case "ul":
        return [<ul key={i}>{block.items.map((item, j) => <li key={j}>{inline(item, j)}</li>)}</ul>];
      case "ol":
        return [<ol key={i}>{block.items.map((item, j) => <li key={j}>{inline(item, j)}</li>)}</ol>];
      case "h":
        return [<h4 key={i}>{inline(block.text, i)}</h4>];
      case "code":
        return [<pre key={i}><code>{block.lines.join("\n")}</code></pre>];
    }
  });
}

function inline(text: string, key: number): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g);
  return parts.map((part, i) => {
    const k = `${key}-${i}`;
    if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={k}>{part.slice(2, -2)}</strong>;
    if (/^`[^`]+`$/.test(part)) return <code key={k}>{part.slice(1, -1)}</code>;
    if (/^\*[^*\s][^*]*\*$/.test(part) || /^_[^_\s][^_]*_$/.test(part)) return <em key={k}>{part.slice(1, -1)}</em>;
    return part;
  });
}
