// Excel export of one Mitra AI answer. Every number comes from the visuals the
// backend tools produced (validated ERP data), never from the model's text.
const ExcelJS = require("exceljs");

const GREEN = "FF107948";
const LIGHT = "FFEAF4EE";
const NUM_FMT = { rupiah: '"Rp" #,##0', number: "#,##0.##", percent: '0.0"%"' };

const plain = (s) => String(s || "")
  .replace(/\[\[visual:v\d+\]\]\n?/g, "")
  .replace(/\[\[saran:[\s\S]*?\]\]/g, "")
  .replace(/\[([^\]]+)\]\((?:\/|https?:\/\/)[^)\s]*\)/g, "$1")
  .replace(/\*\*([^*]+)\*\*/g, "$1")
  .replace(/__([^_]+)__/g, "$1")
  .replace(/(^|[\s(])[_*]([^_*\n]+)[_*](?=[\s).,;:!?]|$)/gm, "$1$2")
  .replace(/^#{1,4}\s+/gm, "")
  .replace(/\n{3,}/g, "\n\n")
  .trim();

// Excel sheet names: max 31 chars, no []:*?/\ and unique within the workbook.
function sheetName(title, used) {
  const base = (String(title || "Data").replace(/[[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim() || "Data").slice(0, 28);
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i += 1) name = `${base.slice(0, 26)} ${i}`;
  used.add(name.toLowerCase());
  return name;
}

function cellValue(value, format) {
  if (value == null || value === "") return null;
  if (["rupiah", "number", "percent"].includes(format)) { const n = Number(value); return Number.isFinite(n) ? n : String(value); }
  if (format === "date") { const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? `${value}T00:00:00+07:00` : value); return Number.isNaN(d.getTime()) ? String(value) : new Date(d.getTime() + 7 * 3600e3); }
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return value;
}

function styleHeader(row) {
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
  row.alignment = { vertical: "middle" };
}

function titleRows(sheet, title, subtitle) {
  sheet.addRow([title]).font = { bold: true, size: 14, color: { argb: GREEN } };
  if (subtitle) sheet.addRow([subtitle]).font = { italic: true, color: { argb: "FF64748B" } };
  sheet.addRow([]);
}

function autoWidth(sheet, min = 10, max = 48) {
  sheet.columns.forEach((col) => {
    let w = min;
    col.eachCell({ includeEmpty: false }, (cell, rowNo) => {
      if (rowNo <= 2) return; // titles span wide on purpose
      const v = cell.value instanceof Date ? "00 Mmm 0000" : cell.value == null ? "" : String(cell.value);
      w = Math.max(w, Math.min(max, v.length + 3));
    });
    col.width = w;
  });
}

function addTable(sheet, v) {
  const rows = Array.isArray(v.exportRows) && v.exportRows.length ? v.exportRows : v.rows || [];
  const header = sheet.addRow(v.columns.map((c) => c.label));
  styleHeader(header);
  for (const r of rows) {
    const row = sheet.addRow(v.columns.map((c) => cellValue(r[c.key], c.format)));
    v.columns.forEach((c, i) => {
      const cell = row.getCell(i + 1);
      if (NUM_FMT[c.format]) cell.numFmt = NUM_FMT[c.format];
      if (c.format === "date") cell.numFmt = "dd mmm yyyy";
    });
  }
  const numeric = v.columns.map((c, i) => (["rupiah", "number"].includes(c.format) ? i + 1 : null)).filter(Boolean);
  if (rows.length > 1 && numeric.length) {
    const first = header.number + 1;
    const last = header.number + rows.length;
    const total = sheet.addRow(v.columns.map((c, i) => (i === 0 ? "Total" : null)));
    for (const col of numeric) {
      if (col === 1) continue;
      const letter = sheet.getColumn(col).letter;
      const sum = rows.reduce((s, r) => s + (Number(r[v.columns[col - 1].key]) || 0), 0);
      total.getCell(col).value = { formula: `SUM(${letter}${first}:${letter}${last})`, result: sum };
      total.getCell(col).numFmt = NUM_FMT[v.columns[col - 1].format];
    }
    total.font = { bold: true };
    total.fill = { type: "pattern", pattern: "solid", fgColor: { argb: LIGHT } };
  }
  if (v.truncated && !(v.exportRows && v.exportRows.length >= v.truncated)) sheet.addRow([`Catatan: hanya ${rows.length} dari ${v.truncated} baris yang tersedia.`]).font = { italic: true };
  if (v.note) sheet.addRow([v.note]).font = { italic: true };
  sheet.views = [{ state: "frozen", ySplit: header.number }];
}

function addChart(sheet, v) {
  const header = sheet.addRow(["Periode / Label", ...v.series.map((s) => s.name || "Nilai")]);
  styleHeader(header);
  v.labels.forEach((label, i) => {
    const row = sheet.addRow([String(label), ...v.series.map((s) => cellValue(s.values[i], v.format))]);
    v.series.forEach((_, j) => { if (NUM_FMT[v.format]) row.getCell(j + 2).numFmt = NUM_FMT[v.format]; });
  });
}

function addCards(sheet, v) {
  for (const c of v.items || []) {
    const row = sheet.addRow([c.label, cellValue(c.value, c.format), c.hint || null]);
    if (NUM_FMT[c.format]) row.getCell(2).numFmt = NUM_FMT[c.format];
    row.getCell(1).font = { bold: true };
  }
}

function addProgress(sheet, v) {
  const header = sheet.addRow(["Item", "Nilai", "Target", "Persentase"]);
  styleHeader(header);
  for (const p of v.items || []) {
    const ratio = p.max ? Number(p.value || 0) / Number(p.max) : null;
    const row = sheet.addRow([p.label, cellValue(p.value, p.format), cellValue(p.max, p.format), ratio == null ? null : ratio]);
    if (NUM_FMT[p.format]) { row.getCell(2).numFmt = NUM_FMT[p.format]; row.getCell(3).numFmt = NUM_FMT[p.format]; }
    row.getCell(4).numFmt = "0.0%";
  }
}

/**
 * @param {{ question?: string, answer: string, visuals: object[], createdAt: Date|string, userName?: string }} input
 * @returns {Promise<Buffer>}
 */
async function buildAnswerWorkbook({ question, answer, visuals = [], createdAt, userName }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Mitra AI · Mitra Setia ERP";
  wb.created = new Date();
  const used = new Set();
  const when = new Date(createdAt || Date.now()).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });

  const summary = wb.addWorksheet(sheetName("Ringkasan", used));
  titleRows(summary, "Laporan Mitra AI — CV. Mitra Setia", `Data diambil: ${when} WIB${userName ? ` · Dibuat oleh ${userName}` : ""}`);
  if (question) { summary.addRow(["Pertanyaan"]).font = { bold: true }; summary.addRow([question]); summary.addRow([]); }
  summary.addRow(["Jawaban"]).font = { bold: true };
  for (const line of plain(answer).split("\n")) {
    if (/^\s*\|.*\|\s*$/.test(line)) {
      if (/^\s*\|?\s*:?-{2,}/.test(line)) continue; // markdown table separator
      summary.addRow(line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
      continue;
    }
    summary.addRow([line]);
  }
  const cardVisuals = visuals.filter((v) => v.type === "cards");
  for (const v of cardVisuals) { summary.addRow([]); summary.addRow([v.title || "Ringkasan angka"]).font = { bold: true, color: { argb: GREEN } }; addCards(summary, v); }
  summary.getColumn(1).width = 60; summary.getColumn(2).width = 22; summary.getColumn(3).width = 30;
  summary.getColumn(1).alignment = { wrapText: true, vertical: "top" };

  for (const v of visuals) {
    if (v.type === "cards") continue;
    const sheet = wb.addWorksheet(sheetName(v.title, used));
    titleRows(sheet, v.title || "Data", `Data diambil: ${when} WIB`);
    if (v.type === "table") addTable(sheet, v);
    else if (v.type === "bar" || v.type === "line") addChart(sheet, v);
    else if (v.type === "progress") addProgress(sheet, v);
    autoWidth(sheet);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const exportFileName = (createdAt) => {
  const d = new Date(createdAt || Date.now());
  const day = d.toLocaleDateString("sv-SE", { timeZone: "Asia/Jakarta" });
  return `laporan-mitra-ai-${day}.xlsx`;
};

module.exports = { buildAnswerWorkbook, exportFileName, plain };
