// Visual specs rendered by the Mitra AI frontend. Every number in a visual is
// taken from validated tool data; the model can only choose WHERE to place a
// visual (by its id), never what it contains.
const MAX_ROWS = 50;
const MAX_POINTS = 60;
// Rows kept beyond the on-screen 50 so the Excel export has the full list.
const MAX_EXPORT_ROWS = 1000;

const cards = (title, items) => ({ type: "cards", title, items: items.filter(Boolean).slice(0, 8) });

// columns: [{ key, label, format: "rupiah"|"number"|"percent"|"text"|"date", align }]
function table(title, columns, rows, { note } = {}) {
  const extra = rows.length > MAX_ROWS ? { truncated: rows.length, exportRows: rows.slice(0, MAX_EXPORT_ROWS) } : {};
  return { type: "table", title, columns, rows: rows.slice(0, MAX_ROWS), ...extra, note };
}

// kind: "bar" | "line"; series: [{ name, values: number[] }]
function chart(kind, title, labels, series, { format = "rupiah" } = {}) {
  return {
    type: kind, title, format,
    labels: labels.slice(-MAX_POINTS),
    series: series.map((s) => ({ name: s.name, values: s.values.slice(-MAX_POINTS).map((v) => (v == null ? null : Number(v))) })),
  };
}

// items: [{ label, value, max, format, hint }]
const progress = (title, items) => ({ type: "progress", title, items });

module.exports = { cards, table, chart, progress, MAX_ROWS, MAX_EXPORT_ROWS };
