const { esc, num } = require("./printDocument");

const fields = {
  index: ["No.", "auto"], plate: ["No. Polisi", "text"], date: ["Tgl", "date"],
  cargo: ["Jenis Barang", "text"],
  sentPackages: ["Sak Awal", "count"], initialKg: ["Timbangan Awal (kg)", "kg"],
  receivedLetterPackages: ["Terima Surat (sak)", "count"], receivedLetterKg: ["Terima Surat (kg)", "kg"],
  weighingSlipNo: ["No. Slip Timbangan Kebun", "text"],
  receivedPackages: ["Sak Tiba", "count"], unloadedKg: ["Timbangan Bongkar (kg)", "kg"],
  delta: ["Selisih (kg)", "auto"], extra: ["Kolom tambahan", "text"],
};
const receiptFields = { deliveryOrderNo: "No. DO", reference: "Referensi", route: "Rute", bank: "Rekening bank", status: "Status pembayaran" };
const standard = ["plate", "date", "cargo", "sentPackages", "initialKg", "receivedPackages", "unloadedKg", "delta"];
const estate = ["index", "date", "plate", "sentPackages", "initialKg", "receivedLetterPackages", "receivedLetterKg", "weighingSlipNo", "receivedPackages", "unloadedKg"];
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const blank = value => value == null || value === "";
function defaults(invoice, rows) {
  const name = invoice.customer?.name || invoice.customerName;
  const permata = /^(pt)?permataagropersada$/.test(name.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const sacks = rows.some(r => r.sentPackages != null || r.receivedPackages != null);
  const regular = standard.filter(k => sacks || !k.endsWith("Packages"));
  return { layout: permata ? "estate" : "standard", columns: permata ? estate : regular, receipt: Object.keys(receiptFields), extraLabel: "", receiptLabel: "" };
}
function normalizeProfile(profile) {
  if (!Array.isArray(profile?.columns)) throw new Error("Kolom cetak tidak valid.");
  const hasDate = profile.columns.includes("date");
  const legacyDate = profile.columns.find(key => key === "dispatchDate" || key === "unloadingDate");
  const columns = profile.columns.flatMap(key => {
    if (key !== "dispatchDate" && key !== "unloadingDate") return [key];
    return !hasDate && key === legacyDate ? ["date"] : [];
  });
  return { ...profile, columns };
}
function recapDate(row, layout) {
  return (layout === "estate" ? row.dispatchDate || row.unloadingDate : row.unloadingDate || row.dispatchDate) || row.date;
}
function clean(value, max = 100) {
  if (blank(value)) return "";
  if (typeof value !== "string" || value.length > max) throw new Error("Isian cetak tidak valid.");
  return value.trim();
}
function prepare(input, rows, header) {
  const { values } = input;
  const profile = normalizeProfile(input.profile);
  const list = (keys, allowed) => {
    if (!Array.isArray(keys) || !keys.every(k => typeof k === "string" && Object.hasOwn(allowed,k)) || new Set(keys).size !== keys.length) throw new Error("Kolom cetak tidak valid.");
    return keys;
  };
  const columns = list(profile.columns, fields);
  if (!columns.includes("plate")) throw new Error("No. polisi diperlukan.");
  const extraLabel = clean(profile.extraLabel, 40);
  if (columns.includes("extra") && !extraLabel) throw new Error("Isi judul kolom tambahan.");
  const settings = { layout: profile.layout === "estate" ? "estate" : "standard", columns, receipt: list(profile.receipt, receiptFields), extraLabel, receiptLabel: clean(profile.receiptLabel, 40) };
  const saved = { rows: {}, header: {} };
  for (const key of Object.keys(header)) {
    if (values.header?.[key] === header[key]) continue;
    const text = clean(values.header?.[key], 180);
    if (text && text !== header[key]) saved.header[key] = text;
  }
  const filled = rows.map(row => {
    const data = {};
    for (const [key, [,type]] of Object.entries(fields)) {
      const overrides = values.rows?.[row.key];
      const legacyDate = settings.layout === "estate" ? overrides?.dispatchDate ?? overrides?.unloadingDate : overrides?.unloadingDate ?? overrides?.dispatchDate;
      const raw = key === "date" ? overrides?.date ?? legacyDate : overrides?.[key];
      if (type === "auto" || (key !== "date" && !blank(row[key])) || blank(raw)) continue;
      const text = clean(String(raw));
      if (!text) continue;
      if (type === "date" && (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !Number.isFinite(Date.parse(text)) || new Date(text).toISOString().slice(0,10) !== text)) throw new Error("Tanggal tidak valid.");
      if (["kg","count"].includes(type) && (!/^\d+(\.\d{1,3})?$/.test(text) || +text > 2147483647 || (type === "count" && !Number.isInteger(+text)))) throw new Error("Jumlah sak atau berat tidak valid.");
      data[key] = ["kg","count"].includes(type) ? Number(text) : text;
    }
    if (Object.keys(data).length) saved.rows[row.key] = data;
    return { ...row, date: recapDate(row, settings.layout), ...data };
  });
  return { settings, saved, filled };
}
function customTable(rows, profile) {
  if (!profile || (profile.layout === "estate" && same(profile.columns, estate))) return null;
  const keys = profile.columns;
  const weights = { index: 5, plate: 11, date: 13, cargo: 26,
    sentPackages: 7, initialKg: 12, receivedPackages: 7, unloadedKg: 15, delta: 10,
    receivedLetterPackages: 9, receivedLetterKg: 11, weighingSlipNo: 18, extra: 14 };
  const width = keys.reduce((sum, key) => sum + weights[key], 0);
  const columns = keys.map(key => `<col style="width:${100 * weights[key] / width}%">`).join("");
  const labels = profile.layout === "estate" ? { sentPackages:"Kirim Surat (sak)", initialKg:"Kirim Surat (kg)", receivedPackages:"Terima Kebun (sak)", unloadedKg:"Terima Kebun (kg)" } : {};
  const label = k => k === "extra" ? profile.extraLabel : labels[k] || fields[k][0];
  const numeric = k => ["count","kg"].includes(fields[k][1]) || k === "delta";
  const date = new Intl.DateTimeFormat("id-ID", { day:"2-digit",month:"short",year:"numeric",timeZone:"Asia/Jakarta" });
  const display = (k,v) => {
    if (blank(v)) return "—";
    if (fields[k][1] === "date") return Number.isFinite(Date.parse(v)) ? esc(date.format(new Date(v))) : "—";
    if (!numeric(k)) return esc(v);
    return v < 0 ? "(" + num(-v) + ")" : num(v);
  };
  const lines = rows.map((r,i) => ({ ...r, date:r.date || recapDate(r, profile.layout), index:i+1, delta:blank(r.initialKg)||blank(r.unloadedKg) ? null : r.unloadedKg-r.initialKg }));
  const cell = (k,v) => '<td class="' + (numeric(k) ? "right" : "") + '">' + display(k,v) + '</td>';
  const totals = keys.map(k => {
    if (k === "plate") return "<th>Total</th>";
    if (!numeric(k)) return "<td></td>";
    return cell(k, lines.every(r => !blank(r[k])) ? lines.reduce((sum,r) => sum+Number(r[k]),0) : null);
  });
  return '<table class="detail-grid"><colgroup>' + columns + '</colgroup><thead><tr>' + keys.map(k => '<th>'+esc(label(k))+'</th>').join("") +
    '</tr></thead><tbody>' + lines.map(r => '<tr>'+keys.map(k => cell(k,r[k])).join("")+'</tr>').join("") +
    '</tbody><tfoot><tr>'+totals.join("")+'</tr></tfoot></table>';
}
module.exports = { fields, receiptFields, standard, estate, defaults, normalizeProfile, prepare, customTable };
