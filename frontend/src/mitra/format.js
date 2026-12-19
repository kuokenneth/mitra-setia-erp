const rupiahFormat = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 });
const numberFormat = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 });
const compactFormat = new Intl.NumberFormat("id-ID", { notation: "compact", maximumFractionDigits: 1 });
const dateFormat = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Jakarta" });

export const rupiah = (v) => (v == null || Number.isNaN(Number(v)) ? "—" : rupiahFormat.format(Math.round(Number(v))).replace(/\s/g, ""));

export function formatValue(value, format) {
  if (value == null || value === "") return "—";
  switch (format) {
    case "rupiah": return rupiah(value);
    case "number": return Number.isFinite(Number(value)) ? numberFormat.format(Number(value)) : String(value);
    case "percent": return Number.isFinite(Number(value)) ? `${Number(value) > 0 ? "+" : ""}${numberFormat.format(Number(value))}%` : "—";
    case "date": {
      const s = String(value);
      const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00+07:00`) : new Date(s);
      return Number.isNaN(d.getTime()) ? s : dateFormat.format(d);
    }
    default: return Array.isArray(value) ? value.join(", ") : typeof value === "object" ? JSON.stringify(value) : String(value);
  }
}

export function compactValue(value, format) {
  if (value == null) return "";
  if (format === "rupiah") return `Rp${compactFormat.format(Number(value))}`;
  if (format === "percent") return `${numberFormat.format(Number(value))}%`;
  return compactFormat.format(Number(value));
}

export const timeAgo = (date) => {
  const d = new Date(date);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return "baru saja";
  if (diff < 3600) return `${Math.floor(diff / 60)} mnt lalu`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} jam lalu`;
  if (diff < 7 * 86400) return `${Math.floor(diff / 86400)} hari lalu`;
  return dateFormat.format(d);
};

/**
 * Split the trailing [[saran: a | b | c]] line (follow-up questions) from an answer.
 * While streaming, a half-written "[[saran…" tail is hidden too.
 */
export function splitSuggestions(content) {
  const text = String(content || "");
  const all = [...text.matchAll(/\[\[saran:([\s\S]*?)\]\]/g)];
  const suggestions = all.length ? all.at(-1)[1].split("|").map((x) => x.replace(/[[\]]/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 3) : [];
  let body = text.replace(/\[\[saran:[\s\S]*?\]\]/g, "");
  const partial = body.search(/\[\[s(a(r(a(n:?)?)?)?)?[^\]]*$/);
  if (partial >= 0) body = body.slice(0, partial);
  return { body: body.replace(/\s+$/, ""), suggestions };
}

/** Plain text of an answer for copying (visual markers removed). */
export const plainText = (content) => splitSuggestions(content).body
  .replace(/\[\[visual:v\d+\]\]\n?/g, "")
  .replace(/\[([^\]]+)\]\((?:\/|https?:\/\/)[^)\s]*\)/g, "$1")
  .replace(/\*\*([^*]+)\*\*/g, "$1")
  .replace(/__([^_]+)__/g, "$1")
  .replace(/\n{3,}/g, "\n\n")
  .trim();
