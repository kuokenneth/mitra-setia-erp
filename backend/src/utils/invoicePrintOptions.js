const { esc, num } = require("./printDocument");

const fields = {
  index: ["No.", "auto"], plate: ["No. Polisi", "text"], date: ["Tgl Muat", "date"], unloadingDate: ["Tgl Bongkar", "date"],
  cargo: ["Jenis Barang", "text"],
  sentPackages: ["Sak Awal", "count"], initialKg: ["Timbangan Awal (kg)", "kg"],
  receivedLetterPackages: ["Terima Surat (sak)", "count"], receivedLetterKg: ["Terima Surat (kg)", "kg"],
  weighingSlipNo: ["No. Slip Timbangan Kebun", "text"],
  receivedPackages: ["Sak Tiba", "count"], unloadedKg: ["Timbangan Bongkar (kg)", "kg"],
  delta: ["Selisih (kg)", "auto"], extra: ["Kolom tambahan", "text"],
};
const receiptFields = { deliveryOrderNo: "No. PO / DO", reference: "No. STO / SPK / SO", route: "Rute", bank: "Rekening bank", status: "Status pembayaran" };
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
  const columns = profile.columns.flatMap(key => {
    if (key !== "dispatchDate") return [key];
    return profile.columns.includes("date") ? [] : ["date"];
  });
  return { ...profile, columns };
}
const rowSortOptions = {
  original: "Urutan awal",
  "date:asc": "Tgl muat · terlama dulu",
  "date:desc": "Tgl muat · terbaru dulu",
  "unloadingDate:asc": "Tgl bongkar · terlama dulu",
  "unloadingDate:desc": "Tgl bongkar · terbaru dulu",
  "plate:asc": "No. polisi · A–Z",
  "plate:desc": "No. polisi · Z–A",
};
const jakartaDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
});
function sortRows(rows, order) {
  if (order === "original") return rows;
  const [key, direction] = order.split(":");
  const value = row => key === "plate" ? row.plate?.trim()
    : Number.isFinite(Date.parse(row[key])) ? jakartaDate.format(new Date(row[key])) : "";
  return [...rows].sort((first, second) => {
    const a = value(first), b = value(second);
    if (!a || !b) return Number(!a) - Number(!b);
    return a.localeCompare(b, "id", { numeric: true }) * (direction === "desc" ? -1 : 1);
  });
}
function documentNumbers(orderNumber, reference) {
  const order = String(orderNumber ?? "").trim();
  const secondary = String(reference ?? "").trim();
  const split = order.match(/[,;]\s*((?:NO\.?\s*)?(?:STO|SPK|SO)\b.*)$/i);
  const primary = split ? order.slice(0, split.index) : order;
  const referenceNumber = secondary || split?.[1] || "";
  const prefix = types => new RegExp(`^(?:NO\\.?\\s*)?(${types})(?=[\\s:.]|$)(?:\\s+NO\\.?)?\\s*[:.]?\\s*`, "i");
  const primaryPrefix = prefix("PO|DO");
  const referencePrefix = prefix("STO|SPK|SO");
  return {
    orderNumber: primary.replace(primaryPrefix, "").replace(/^:\s*/, "").trim(),
    reference: referenceNumber.replace(referencePrefix, "").replace(/^:\s*/, "").trim(),
    orderNumberType: primary.match(primaryPrefix)?.[1].toUpperCase() || "DO",
    referenceNumberType: referenceNumber.match(referencePrefix)?.[1].toUpperCase() || "SPK",
  };
}
function clean(value, max = 100) {
  if (blank(value)) return "";
  if (typeof value !== "string" || value.length > max) throw new Error("Isian cetak tidak valid.");
  return value.trim();
}
const freightWeightFields = { initial: "initialKg", final: "unloadedKg" };

function freightByWeight(rows, basis) {
  if (!Object.hasOwn(freightWeightFields, basis)) return null;
  const field = freightWeightFields[basis];
  const label = basis === "initial" ? "Timbangan Awal" : "Timbangan Akhir";
  if (!rows.length || rows.some(row => row.unit?.toLowerCase() !== "kg" || !Number.isFinite(Number(row.rate)) || Number(row.rate) <= 0)) {
    throw new Error("Dasar timbangan tersedia jika semua baris memiliki ongkos per kg.");
  }
  if (rows.some(row => blank(row[field]) || !Number.isFinite(Number(row[field])) || Number(row[field]) < 0)) {
    throw new Error(`Lengkapi ${label} (kg) pada semua baris sebelum mencetak.`);
  }
  const kg = rows.reduce((sum, row) => sum + Number(row[field]), 0);
  const rates = [...new Set(rows.map(row => Number(row.rate)))];
  const rate = rates.length === 1 ? rates[0] : null;
  const amount = rate === null
    ? rows.reduce((sum, row) => sum + Math.round(Number(row[field]) * Number(row.rate)), 0)
    : Math.round(kg * rate);
  return { kg, rate, amount };
}

function invoicePrintAmounts(invoice, rows, profile) {
  const selected = freightByWeight(rows, profile?.freightWeightBasis);
  if (!selected) return { subtotal: invoice.subtotal, tax: invoice.tax, total: invoice.total };
  return freightAmounts(invoice, selected);
}

function freightAmounts(invoice, selected) {
  const subtotal = selected.amount;
  const taxRate = invoice.manualData?.taxRate;
  const tax = taxRate == null ? Number(invoice.tax || 0) : Math.round(subtotal * Number(taxRate) / 100);
  const total = subtotal - tax;
  if (!Number.isSafeInteger(total) || total < 0) throw new Error("Total cetak dari timbangan yang dipilih tidak valid.");
  return { subtotal, tax, total };
}

function draftFreightAmounts(invoice, rows, basis) {
  const selected = freightByWeight(rows, basis);
  if (!selected) throw new Error("Pilih timbangan untuk menghitung nominal draft.");
  const amounts = freightAmounts(invoice, selected);
  if (amounts.total <= 0 || amounts.subtotal > 2147483647) throw new Error("Nominal draft dari timbangan yang dipilih tidak valid.");
  const pph23Rate = invoice.manualData?.pph23Rate;
  const discount = pph23Rate == null ? invoice.discount : Math.round(amounts.subtotal * Number(pph23Rate) / 100);
  return { ...amounts, discount, billableQuantity: selected.kg, cargoLossQuantity: 0, cargoLossAmount: 0 };
}

function orderLoadsForFreightBasis(loads, basis) {
  const field = basis === "initial" ? "plannedKg" : "actualKg";
  if (loads.some(load => blank(load[field]) || !Number.isFinite(Number(load[field])) || Number(load[field]) < 0)) {
    throw new Error("Data timbangan pada rincian draft belum lengkap.");
  }
  return loads.map(load => ({ ...load, quantityKg: Number(load[field]) }));
}

function prepare(input, rows, header) {
  const { values = {} } = input;
  const profile = normalizeProfile(input.profile);
  const list = (keys, allowed) => {
    if (!Array.isArray(keys) || !keys.every(k => typeof k === "string" && Object.hasOwn(allowed,k)) || new Set(keys).size !== keys.length) throw new Error("Kolom cetak tidak valid.");
    return keys;
  };
  const columns = list(profile.columns, fields);
  if (!columns.includes("plate")) throw new Error("No. polisi diperlukan.");
  const extraLabel = clean(profile.extraLabel, 40);
  if (columns.includes("extra") && !extraLabel) throw new Error("Isi judul kolom tambahan.");
  const settings = { layout: profile.layout === "estate" ? "estate" : "standard", columns, receipt: list(profile.receipt, receiptFields), extraLabel, receiptLabel: clean(profile.receiptLabel, 40),
    ...(["PO", "DO"].includes(profile.orderNumberType) && { orderNumberType: profile.orderNumberType }),
    ...(["STO", "SPK", "SO"].includes(profile.referenceNumberType) && { referenceNumberType: profile.referenceNumberType }),
    ...(Object.hasOwn(freightWeightFields, profile.freightWeightBasis) && { freightWeightBasis: profile.freightWeightBasis }),
    rowSort: Object.hasOwn(rowSortOptions, profile.rowSort) ? profile.rowSort : "original" };
  const saved = { rows: {}, header: {} };
  const partai = values.partaiKg;
  if (!blank(partai)) {
    const text = String(partai).trim();
    if (text) {
      const valid = typeof partai === "number" || (typeof partai === "string" &&
        /^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,3})?$/.test(text));
      const kg = typeof partai === "number" ? partai : Number(text.replaceAll(".", "").replace(",", "."));
      if (!valid || !Number.isFinite(kg) || kg <= 0 || kg > 2147483647) {
        throw new Error("Isi Partai dengan berat dalam kg, misalnya 360000 atau 360.000.");
      }
      saved.partaiKg = kg;
    }
  }
  for (const key of Object.keys(header)) {
    if (values.header?.[key] === header[key]) continue;
    const text = clean(values.header?.[key], 180);
    if (text && text !== header[key]) saved.header[key] = text;
  }
  const filled = rows.map(row => {
    const data = {};
    for (const [key, [,type]] of Object.entries(fields)) {
      const overrides = values.rows?.[row.key];
      const raw = key === "date" ? overrides?.date ?? overrides?.dispatchDate : overrides?.[key];
      if (type === "auto" || (type !== "date" && !blank(row[key])) || blank(raw)) continue;
      const text = clean(String(raw));
      if (!text) continue;
      if (type === "date" && (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !Number.isFinite(Date.parse(text)) || new Date(text).toISOString().slice(0,10) !== text)) throw new Error("Tanggal tidak valid.");
      if (["kg","count"].includes(type) && (!/^\d+(\.\d{1,3})?$/.test(text) || +text > 2147483647 || (type === "count" && !Number.isInteger(+text)))) throw new Error("Jumlah sak atau berat tidak valid.");
      data[key] = ["kg","count"].includes(type) ? Number(text) : text;
    }
    if (Object.keys(data).length) saved.rows[row.key] = data;
    return { ...row, date: row.loadingDate, ...data };
  });
  freightByWeight(filled, settings.freightWeightBasis);
  return { settings, saved, filled: sortRows(filled, settings.rowSort) };
}
function customTable(rows, profile) {
  if (!profile || (profile.layout === "estate" && same(profile.columns, estate))) return null;
  const keys = profile.columns;
  const weights = { index: 5, plate: 11, date: 13, unloadingDate: 13, cargo: 26,
    sentPackages: 7, initialKg: 12, receivedPackages: 7, unloadedKg: 15, delta: 10,
    receivedLetterPackages: 9, receivedLetterKg: 11, weighingSlipNo: 18, extra: 14 };
  const width = keys.reduce((sum, key) => sum + weights[key], 0);
  const columns = keys.map(key => `<col style="width:${100 * weights[key] / width}%">`).join("");
  const labels = profile.layout === "estate" ? { sentPackages:"Kirim Surat (sak)", initialKg:"Kirim Surat (kg)", receivedPackages:"Terima Kebun (sak)", unloadedKg:"Terima Kebun (kg)" } : {};
  const label = k => k === "extra" ? profile.extraLabel : fields[k][1] === "date" ? "Tanggal" : labels[k] || fields[k][0];
  const numeric = k => ["count","kg"].includes(fields[k][1]) || k === "delta";
  const date = new Intl.DateTimeFormat("id-ID", { day:"2-digit",month:"short",year:"numeric",timeZone:"Asia/Jakarta" });
  const display = (k,v) => {
    if (blank(v)) return "—";
    if (fields[k][1] === "date") return Number.isFinite(Date.parse(v)) ? esc(date.format(new Date(v))) : "—";
    if (!numeric(k)) return esc(v);
    return v < 0 ? "(" + num(-v) + ")" : num(v);
  };
  const lines = rows.map((r,i) => ({ ...r, index:i+1, delta:blank(r.initialKg)||blank(r.unloadedKg) ? null : r.unloadedKg-r.initialKg }));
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
module.exports = { fields, receiptFields, standard, estate, defaults, normalizeProfile, prepare, customTable, rowSortOptions, documentNumbers, freightByWeight, invoicePrintAmounts, draftFreightAmounts, orderLoadsForFreightBasis };
