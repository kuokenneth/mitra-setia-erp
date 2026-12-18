import { Fragment } from "react";
import { Link } from "react-router-dom";
import { parseBlocks } from "./parseMarkdown";

// A small, safe Markdown renderer for assistant answers. It builds React
// elements only (never raw HTML), so text from the model or the database
// cannot inject markup or scripts. Supported: headings, paragraphs, bold,
// italic, inline code, code blocks, links, bullet/numbered lists, tables,
// horizontal rules, and [[visual:vN]] placeholders.

const INLINE = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\[[^\]]+\]\([^)\s]+\)|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g;

function safeHref(href) {
  const h = String(href || "").trim();
  if (h.startsWith("/") && !h.startsWith("//")) return { internal: true, href: h };
  if (/^https?:\/\//i.test(h)) return { internal: false, href: h };
  return null;
}

function Inline({ text }) {
  const parts = String(text).split(INLINE).filter((p) => p !== "");
  return parts.map((part, i) => {
    if (/^\*\*[^*]+\*\*$/.test(part) || /^__[^_]+__$/.test(part)) return <strong key={i}><Inline text={part.slice(2, -2)} /></strong>;
    if (/^`[^`]+`$/.test(part)) return <code key={i}>{part.slice(1, -1)}</code>;
    const link = part.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
    if (link) {
      const target = safeHref(link[2]);
      if (!target) return <Fragment key={i}>{link[1]}</Fragment>;
      return target.internal
        ? <Link key={i} to={target.href} className="mitra-link">{link[1]}</Link>
        : <a key={i} href={target.href} target="_blank" rel="noopener noreferrer" className="mitra-link">{link[1]}</a>;
    }
    if (/^\*[^*\s][^*]*\*$/.test(part) || /^_[^_\s][^_]*_$/.test(part)) return <em key={i}><Inline text={part.slice(1, -1)} /></em>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

export default function Markdown({ text, renderVisual }) {
  return parseBlocks(text).map((b, i) => {
    switch (b.type) {
      case "visual": return renderVisual ? <Fragment key={i}>{renderVisual(b.id)}</Fragment> : null;
      case "code": return <pre key={i} className="mitra-code"><code>{b.text}</code></pre>;
      case "heading": { const Tag = b.level <= 2 ? "h3" : "h4"; return <Tag key={i}><Inline text={b.text} /></Tag>; }
      case "hr": return <hr key={i} />;
      case "table": return (
        <div key={i} className="mitra-table-wrap" data-keep-table=""><table className="mitra-table">
          <thead><tr>{b.head.map((h, j) => <th key={j} className={b.align[j] === "right" ? "is-num" : undefined}><Inline text={h} /></th>)}</tr></thead>
          <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k} className={b.align[k] === "right" ? "is-num" : undefined}><Inline text={c} /></td>)}</tr>)}</tbody>
        </table></div>
      );
      case "ul": return <ul key={i}>{b.items.map((it, j) => <li key={j}><Inline text={it} /></li>)}</ul>;
      case "ol": return <ol key={i}>{b.items.map((it, j) => <li key={j}><Inline text={it} /></li>)}</ol>;
      default: return <p key={i}>{b.lines.map((l, j) => <Fragment key={j}>{j > 0 && <br />}<Inline text={l} /></Fragment>)}</p>;
    }
  });
}
