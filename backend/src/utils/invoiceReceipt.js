const { customTable, documentNumbers, freightByWeight } = require("./invoicePrintOptions");
const { esc, num, money, date } = require("./printDocument");
const { terbilang } = require("./cashVoucher");

const signerName = "RISWANTO";
const partaiFormat = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 3 });

const invoiceReceiptStyles = `
  /* A4 has 14 mm page margins. Keep the cut at 148.5 mm from the paper edge. */
  .receipt-sheet{position:relative;max-width:182mm;margin:auto;break-inside:avoid}
  .receipt-sheet::after{content:"";position:absolute;top:134.5mm;left:0;right:0;border-top:1px dashed #91a39a}
  .receipt-half{height:118mm;overflow:hidden}
  .receipt-half + .receipt-half{margin-top:30.5mm}
  .invoice-receipt{transform-origin:top center;transform:scale(var(--receipt-scale,1));font-size:12px;line-height:1.4;color:#18221d;overflow-wrap:anywhere}
  .receipt-heading{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;border-bottom:1.5px solid #28513b;padding-bottom:2mm}
  .receipt-company,.detail-company{font-size:17px;font-weight:700;color:#174b32}
  .receipt-reference{text-align:right}
  .receipt-reference small,.receipt-amount small{display:block;color:#4e6356}
  .receipt-heading h1{font-family:Georgia,serif;font-size:26px;line-height:1.2;margin:0 0 1mm}
  .receipt-fields{margin:2mm 0}
  .receipt-field{display:grid;grid-template-columns:39mm minmax(0,1fr);gap:3mm;padding:1.3mm 0;border-bottom:1px solid #d0d9d3}
  .receipt-field dt{font-weight:700;color:#4e6356}
  .receipt-field dd{margin:0}
  .receipt-footer{display:flex;align-items:flex-start;justify-content:space-between;gap:5mm;break-inside:avoid}
  .receipt-amount{min-width:58mm;padding:2mm 0;border-bottom:1px solid #9eaea4}
  .receipt-amount strong{font-size:21px;font-variant-numeric:tabular-nums}
  .receipt-bank{margin-top:2mm;font-variant-numeric:tabular-nums}
  .receipt-bank strong{display:block}
  .receipt-signature{flex:0 0 68mm;text-align:center}
  .receipt-signature strong{display:block;margin-top:25mm;padding-top:1.5mm;border-top:1px solid #9eaea4}
  .invoice-detail > header{display:none}
  .detail-letter{font-size:12px;line-height:1.5;color:#18221d;overflow-wrap:anywhere}
  .freight-detail{font-size:11px;line-height:1.3}
  .detail-letter .detail-grid :is(th,td){padding:2px 3px;font-size:10px;line-height:1.15}
  .freight-detail > .detail-summary{margin-top:3mm}
  .freight-detail > .detail-summary div{padding:.6mm 0;grid-template-columns:36mm 1fr}
  .freight-detail .detail-closing{margin-top:3mm}
  .freight-detail .detail-signature{margin-top:14mm}
  .detail-grid{table-layout:fixed;margin:0}
  .detail-grid th,.detail-grid td{padding:6px;border:1px solid #aab8af;vertical-align:middle;letter-spacing:0}
  .detail-grid th{font-size:10px;text-align:center;text-transform:none;color:inherit;background:#edf2ee}
  .detail-grid:not(.permata-grid) tbody td:nth-child(-n+2), .permata-grid tbody td:nth-child(-n+3){font-size:10px}
  .detail-grid .right{font-variant-numeric:tabular-nums}
  .detail-grid tfoot{font-weight:700;background:#edf2ee}
  .detail-grid tfoot th,.detail-grid tfoot td{border-top:1.5px solid #52695b}
  .detail-grid tfoot th{text-align:left}
  .detail-summary{margin:4mm 0 0;break-inside:avoid}
  .detail-summary div{display:grid;grid-template-columns:31mm 1fr;gap:3mm;padding:1mm 0}
  .detail-summary dt::after{content:":";float:right}
  .detail-summary dd{margin:0}
  .detail-summary .detail-total{border-top:1px solid #aab8af;margin-top:1mm;padding-top:2mm;font-weight:700}
  .detail-closing{margin-top:5mm;break-inside:avoid}
  .detail-signature{width:48mm;margin-top:19mm;padding-top:1.5mm;border-top:1px solid #405048;text-align:center}
  .permata-letterhead{font-size:12px;line-height:1.5;color:#111;text-align:left;margin-bottom:5mm;break-inside:avoid}
  .permata-brand{text-align:center;border-bottom:1.5px solid #28513b;padding-bottom:3mm;margin-bottom:6mm}
  .permata-company{margin:0;color:#174b32;font-size:22px;line-height:1.2}
  .permata-contact{margin:1mm 0 0;font-size:10px}
  .permata-recipient{display:flex;justify-content:space-between;align-items:flex-start;gap:5mm;margin-bottom:6mm}
  .permata-recipient p{margin:0}
  .permata-recipient time{white-space:nowrap}
  .permata-heading{margin:0;font:inherit;text-transform:uppercase;white-space:pre-line}
  .permata-routes{display:grid;gap:1mm;margin:1.5mm 0}
  .permata-route{display:grid;grid-template-columns:11mm minmax(0,1fr);gap:2mm;margin:0}
  .permata-route-label{color:#40584a;font-weight:700;text-transform:uppercase}
  .permata-route-name{display:block;font-weight:700}
  .permata-route-address{display:block;color:#40584a;font-size:.91em;line-height:1.35;white-space:pre-line}
  .permata-route-code{white-space:nowrap}
  .permata-references{margin:0;text-transform:uppercase;font-variant-numeric:tabular-nums}
  .permata-references div{padding:0;grid-template-columns:31mm 1fr;gap:2mm}
  .permata-grid th,.permata-grid td{border-color:#aab8af;padding:5px 4px}
  .permata-grid th{background:#edf2ee}
  .permata-grid tfoot{background:#edf2ee}
  .permata-grid tfoot th{text-align:center}
  .detail-letter .permata-grid .permata-spacer td{height:2mm;padding:0;background:#fff}
  .permata-charges{border-top:1px solid #c8d3cb;padding-top:2mm}
  .permata-charges .permata-charge-total{font-weight:700;color:#174b32}
  .permata-signature{margin-top:20mm}
  .detail-page{max-width:182mm;margin:auto}
  .detail-page .detail-letter{transform-origin:top center;transform:scale(var(--receipt-scale,1))}
  .invoice-detail thead{display:table-header-group}
  .invoice-detail tfoot{display:table-row-group}
  .invoice-detail tr{break-inside:avoid}
  @media print{
    .invoice-detail,.detail-page + .detail-page{break-before:page}
    .detail-page{height:266mm;overflow:hidden;break-inside:avoid}
    .invoice-detail + footer{display:none}

  }
`;

// Runs in the print document and in the PDF renderer with page scripts disabled.
function fitReceiptCopies() {
  for (const slot of document.querySelectorAll(".receipt-half, .detail-page")) {
    const receipt = slot.firstElementChild;
    const scale = Math.min(1, (slot.clientHeight - 2) / receipt.scrollHeight);
    receipt.style.setProperty("--receipt-scale", String(scale));
  }
}

function invoiceReceiptHtml({ number, invoiceNumber, deliveryOrderNo, issuedAt, customer, purpose, route, reference, amount, status, profile, extra }) {
  const show = key => !profile || profile.receipt.includes(key);
  const field = (label, value) => `<div class="receipt-field"><dt>${esc(label)}</dt><dd>${value}</dd></div>`;
  const numbers = documentNumbers(deliveryOrderNo, reference);
  const orderLabel = profile?.orderNumberType || numbers.orderNumberType;
  const referenceLabel = profile?.referenceNumberType || numbers.referenceNumberType;
  const copy = label => `<div class="receipt-half"><section class="invoice-receipt" aria-label="${label}">
    <div class="receipt-heading">
      <div class="receipt-company">CV. Mitra Setia</div>
      <div class="receipt-reference"><h1>Kwitansi</h1><strong>No. ${esc(number || invoiceNumber)}</strong>${number && number !== invoiceNumber ? `<small>Invoice ${esc(invoiceNumber)}</small>` : ""}${show("status") && status && status.trim().toLowerCase() !== "draft" ? `<small>${esc(status)}</small>` : ""}</div>
    </div>
    <dl class="receipt-fields">
      ${field("Telah Terima Dari", `<strong>${esc(customer)}</strong>`)}
      ${field("Uang Sejumlah", `<em>${esc(amount === 0 ? "Nol rupiah" : terbilang(amount))}</em>`)}
      ${field("Untuk Pembayaran", esc([purpose, show("route") && route].filter(Boolean).join(" · ")))}
      ${profile?.receiptLabel && extra ? field(profile.receiptLabel, esc(extra)) : ""}
      ${show("deliveryOrderNo") ? field(`No. ${orderLabel}`, esc(numbers.orderNumber || "—")) : ""}
      ${show("reference") && numbers.reference ? field(`No. ${referenceLabel}`, esc(numbers.reference)) : ""}
    </dl>
    <div class="receipt-footer">
      <div>
        <div class="receipt-amount"><small>Nominal</small><strong>${esc(money(amount))}</strong></div>
        ${show("bank") ? `<div class="receipt-bank"><strong>Bank CIMB Niaga Cab. Bukit Barisan</strong>Atas nama CV. Mitra Setia<br>No. rekening 800144344400</div>` : ""}
      </div>
      <div class="receipt-signature">Medan, ${esc(date(issuedAt))}<strong>${esc(signerName)}</strong></div>
    </div>
  </section></div>`;
  return `<div class="receipt-sheet">${copy("Pelanggan")}${copy("Pertinggal")}</div>
  <script>
    window.addEventListener("load", ${fitReceiptCopies});
    window.addEventListener("beforeprint", ${fitReceiptCopies});
  </script>`;
}

const shortDate = new Intl.DateTimeFormat("id-ID", {
  timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric",
});

function detailHeading(invoice, rows, fallback) {
  const cargo = [...new Set(rows.map(row => row.cargo).filter(Boolean))];
  return invoice.manualData?.title || cargo.join(", ") || fallback || "";
}

const field = (label, value, className = "") => `<div${className ? ` class="${esc(className)}"` : ""}><dt>${esc(label)}</dt><dd>${esc(value ?? "-")}</dd></div>`;

function routeLine(label, value) {
  const text = value?.trim();
  if (!text) return "";
  const separator = text.match(/\s+[-–—]\s+|\r?\n/);
  const name = separator ? text.slice(0, separator.index).trim() : text;
  const address = separator ? text.slice(separator.index + separator[0].length).trim() : "";
  const addressHtml = esc(address).replace(/\b[A-Z]+-\d+[A-Z]?\b/gi, '<span class="permata-route-code">$&</span>');
  return `<p class="permata-route"><span class="permata-route-label">${label}</span><span><strong class="permata-route-name">${esc(name)}</strong>${address ? `<span class="permata-route-address">${addressHtml}</span>` : ""}</span></p>`;
}

function freightAmounts(invoice, rows, total, profile) {
  const billedKg = invoice.billableQuantity ?? (rows.length && rows.every(row => row.billableKg != null)
    ? rows.reduce((sum, row) => sum + Number(row.billableKg), 0) : null);
  const allKg = rows.length > 0 && rows.every(row => row.unit?.toLowerCase() === "kg");
  const initialKg = allKg && rows.every(row => row.initialKg != null && row.initialKg !== "" && Number.isFinite(Number(row.initialKg)))
    ? rows.reduce((sum, row) => sum + Number(row.initialKg), 0) : null;
  const partaiKg = invoice.plannedQuantity > 0 ? Number(invoice.plannedQuantity) : initialKg ?? billedKg;
  const subtotal = invoice.subtotal ?? total;
  const selected = freightByWeight(rows, profile?.freightWeightBasis);
  if (selected) {
    const weight = `${num(selected.kg)} Kg`;
    const calculation = selected.rate == null
      ? `${weight} · Sesuai tarif per baris = ${money(selected.amount)}`
      : `${weight} × ${money(selected.rate)} = ${money(selected.amount)}`;
    return {
      partaiKg, subtotal, calculation,
      showSeparateTotal: true,
    };
  }
  const rate = Number(rows[0]?.rate);
  const uniformRate = allKg && rate > 0 && rows.every(row => Number(row.rate) === rate);
  const calculationKg = invoice.manualData?.freightWeightBasis || invoice.singleTripLines?.[0]?.trip?.cargoCategorySnap === "CANGKANG"
    ? billedKg : partaiKg;
  const gross = uniformRate && calculationKg != null ? Math.round(calculationKg * rate) : null;
  const recordedLoss = Number(invoice.cargoLossAmount || 0);
  const loss = gross != null && gross > subtotal &&
    (gross - subtotal === recordedLoss || (billedKg != null && Math.round(billedKg * rate) === subtotal))
    ? gross - subtotal : 0;
  return {
    partaiKg,
    subtotal,
    calculation: gross != null && (gross === subtotal || loss)
      ? `${num(calculationKg)} Kg × ${money(rate)} = ${money(gross)}` : money(subtotal),
    showSeparateTotal: loss > 0,
  };
}

function freightHeader({ invoice, rows, subject, description, purpose, from, to, partaiKg, profile }) {
  const numbers = documentNumbers(
    invoice.order?.deliveryOrderNo || invoice.manualData?.deliveryOrderNo,
    invoice.order?.spkNo || invoice.manualData?.spkNo || invoice.manualData?.reference,
  );
  const route = [from || [...new Set(rows.map(row => row.from).filter(Boolean))].join(", "), to || [...new Set(rows.map(row => row.to).filter(Boolean))].join(", ")];
  const cargo = [...new Set(rows.map(row => row.cargo).filter(Boolean))];
  const goods = description || cargo.join(", ");
  const payment = purpose?.trim();
  let heading = goods || subject || "Perincian Ongkos Angkut";
  if (payment) {
    heading = /^perincian\b/i.test(payment) ? payment : `Perincian ${payment}`;
  } else if (goods && !/^perincian ongkos angkut\b/i.test(goods)) {
    heading = `Perincian Ongkos Angkut ${goods}`;
  }
  return `<div class="permata-letterhead">
      <div class="permata-brand">
        <h2 class="permata-company">CV. MITRA SETIA</h2>
        <p class="permata-contact">Jln. Cemara No. 40 · Tel. (061) 6642646 · Fax (061) 6642647<br>Ds. Sampali, Kec. Percut Sei Tuan, Kab. Deli Serdang</p>
      </div>
      <div class="permata-recipient">
        <p>Kepada Yth.<br><strong>${esc(invoice.customerName)}</strong></p>
        <time>Medan, ${esc(date(invoice.issuedAt))}</time>
      </div>
      <h3 class="permata-heading" id="detail-subject">${esc(heading)}</h3>
      ${route.some(Boolean) ? `<div class="permata-routes">${routeLine("Dari", route[0])}${routeLine("Ke", route[1])}</div>` : ""}
      <dl class="detail-summary permata-references">
        ${field(`${profile?.orderNumberType || numbers.orderNumberType} NO`, numbers.orderNumber)}
        ${field(`${profile?.referenceNumberType || numbers.referenceNumberType} NO`, numbers.reference)}
        ${field("Partai", partaiKg == null ? null : `${partaiFormat.format(partaiKg)} KG`)}
      </dl>
    </div>`;
}

function invoiceDetailHtml({ invoice, rows, subject, from, to, total, profile, description, purpose, partaiOverrideKg }) {
  const customer = (invoice.customer?.name || invoice.customerName || "").replace(/[^a-z0-9]/gi, "").toLowerCase();
  if (profile ? profile.layout === "estate" : customer === "ptpermataagropersada" || customer === "permataagropersada") {
    return permataDetailHtml({ invoice, rows, subject, from, to, total, profile, description, purpose, partaiOverrideKg });
  }
  const weight = value => value == null || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);
  const loads = rows.map(row => {
    const initial = weight(row.initialKg);
    const unloaded = weight(row.unloadedKg);
    return { ...row, initial, unloaded, delta: initial == null || unloaded == null ? null : unloaded - initial };
  });
  const sum = key => loads.reduce((total, row) => row[key] == null ? total : (total ?? 0) + row[key], null);
  const showSacks = loads.some(row => row.sentPackages != null || row.receivedPackages != null);
  const sackTotal = key => loads.every(row => row[key] != null) ? sum(key) : null;
  const number = value => value == null ? "-" : esc(num(value));
  const rates = [...new Set(rows.filter(row => Number(row.rate) > 0 && row.unit).map(row => {
    const unit = String(row.unit).trim().toLowerCase();
    return `${money(row.rate)}/${unit}`;
  }))];
  const rateLabel = rates.every(rate => rate.endsWith("/kg")) ? "Ongkos/kg" : "Ongkos per satuan";
  const formatDate = value => value && Number.isFinite(new Date(value).getTime()) ? esc(shortDate.format(new Date(value))) : "-";
  const difference = value => {
    if (value == null) return "-";
    const absolute = num(Math.abs(value));
    return value < 0 && absolute !== "0" ? `(${absolute})` : absolute;
  };
  const summaryRow = (label, value, className = "") => `<div${className ? ` class="${esc(className)}"` : ""}><dt>${esc(label)}</dt><dd>${esc(value || "-")}</dd></div>`;
  const { partaiKg, calculation } = freightAmounts(invoice, rows, total, profile);
  return `<section class="detail-letter freight-detail" aria-labelledby="detail-subject">
    ${freightHeader({ invoice, rows, subject, description, purpose, from, to, partaiKg: partaiOverrideKg ?? partaiKg, profile })}
    ${customTable(rows, profile) || `<table class="detail-grid">
      <colgroup>${(showSacks ? [11,12,26,7,12,7,15,10] : [13,14,30,15,16,12]).map(width => `<col style="width:${width}%">`).join("")}</colgroup>
      <thead><tr><th>No. Polisi</th><th>Tanggal</th><th>Jenis Barang</th>${showSacks ? "<th>Sak<br>Awal</th>" : ""}<th>Timbangan Awal<br>(kg)</th>${showSacks ? "<th>Sak<br>Tiba</th>" : ""}<th>Timbangan Bongkar<br>(kg)</th><th>Selisih<br>(kg)</th></tr></thead>
      <tbody>${loads.map(row => `<tr>
        <td>${esc(row.plate || "-")}</td><td>${formatDate(row.unloadingDate)}</td><td>${esc(row.cargo || "-")}</td>
        ${showSacks ? `<td class="right">${number(row.sentPackages)}</td>` : ""}<td class="right">${number(row.initial)}</td>${showSacks ? `<td class="right">${number(row.receivedPackages)}</td>` : ""}<td class="right">${number(row.unloaded)}</td><td class="right">${difference(row.delta)}</td>
      </tr>`).join("")}</tbody>
      <tfoot><tr><th scope="row" colspan="3">TOTAL</th>${showSacks ? `<td class="right">${number(sackTotal("sentPackages"))}</td>` : ""}<td class="right">${number(sum("initial"))}</td>${showSacks ? `<td class="right">${number(sackTotal("receivedPackages"))}</td>` : ""}<td class="right">${number(sum("unloaded"))}</td><td class="right">${difference(sum("delta"))}</td></tr></tfoot>
    </table>`}
    <dl class="detail-summary">
      ${rates.length ? summaryRow(rateLabel, rates.join(", ")) : ""}
      ${summaryRow("Ongkos", calculation)}
      ${invoice.tax ? summaryRow("Pajak", `-${money(invoice.tax)}`) : ""}
      ${Number(invoice.manualData?.claim || 0) ? summaryRow("Klaim", `-${money(invoice.manualData.claim)}`) : ""}
      ${summaryRow(profile?.freightWeightBasis ? "Total tagihan" : "Total ongkos", money(total), "detail-total")}
      ${summaryRow("Terbilang", total === 0 ? "Nol rupiah" : terbilang(total))}
      ${invoice.notes ? summaryRow("Catatan", invoice.notes) : ""}
    </dl>
    <div class="detail-closing">Hormat kami,<br><strong>CV. Mitra Setia</strong><div class="detail-signature"><strong>${esc(signerName)}</strong></div></div>
  </section>`;
}

function invoiceDetailSheet(options) {
  const detail = invoiceDetailHtml(options);
  const copy = (label, id) => `<div class="detail-page" aria-label="${label}">
    ${detail.replace('aria-labelledby="detail-subject"', `aria-labelledby="${id}"`).replace('id="detail-subject"', `id="${id}"`)}
  </div>`;
  return `<div class="detail-sheet">${copy("Pelanggan", "detail-customer")}${copy("Pertinggal", "detail-office")}</div>`;
}

function permataDetailHtml({ invoice, rows, subject, from, to, total, profile, description, purpose, partaiOverrideKg }) {
  const quantities = ["sentPackages", "initialKg", "receivedLetterPackages", "receivedLetterKg", "receivedPackages", "unloadedKg"];
  const numeric = value => value == null || String(value).trim() === "" || !Number.isFinite(Number(value)) ? null : Number(value);
  const sum = key => rows.reduce((total, row) => {
    const value = numeric(row[key]);
    return value == null ? total : (total ?? 0) + value;
  }, null);
  const quantity = value => numeric(value) === null ? "-" : num(value);
  const cells = values => values.map(value => `<td class="right">${quantity(value)}</td>`).join("");
  const rates = [...new Set(rows.filter(row => row.unit?.toLowerCase() === "kg" && Number(row.rate) > 0).map(row => Number(row.rate)))];
  const { partaiKg, subtotal, calculation, showSeparateTotal } = freightAmounts(invoice, rows, total, profile);
  const dispatchDate = value => {
    if (!value || !Number.isFinite(new Date(value).getTime())) return "-";
    return shortDate.format(new Date(value)).replace(/ (\d{2})(\d{2})$/, "-$2").replace(" ", "-");
  };
  return `<section class="detail-letter" aria-labelledby="detail-subject">
    ${freightHeader({ invoice, rows, subject, description, purpose, from, to, partaiKg: partaiOverrideKg ?? partaiKg, profile })}
    ${customTable(rows, profile) || `<table class="detail-grid permata-grid">
      <colgroup><col style="width:5%"><col style="width:12%"><col style="width:13%"><col style="width:6%"><col style="width:8%"><col style="width:6%"><col style="width:8%"><col style="width:28%"><col style="width:6%"><col style="width:8%"></colgroup>
      <thead>
        <tr><th rowspan="2">No.</th><th rowspan="2">Tanggal</th><th rowspan="2">No. Polisi</th><th colspan="2">Qty Kirim Surat</th><th colspan="2">Qty Terima Surat</th><th rowspan="2">No. Slip Timbangan Kebun</th><th colspan="2">Qty Terima Kebun</th></tr>
        <tr><th>Zak</th><th>Kg</th><th>Zak</th><th>Kg</th><th>Zak</th><th>Kg</th></tr>
      </thead>
      <tbody>${rows.map((row, index) => `<tr><td class="center">${index + 1}</td><td>${esc(dispatchDate(profile ? row.date : row.dispatchDate))}</td><td>${esc(row.plate || "-")}</td>${cells(quantities.slice(0, 4).map(key => row[key]))}<td class="center">${esc(row.weighingSlipNo || "-")}</td>${cells(quantities.slice(4).map(key => row[key]))}</tr>`).join("")}</tbody>
      <tfoot>
        <tr class="permata-spacer" aria-hidden="true">${"<td></td>".repeat(10)}</tr>
        <tr><th scope="row" colspan="3">Total</th>${cells(quantities.slice(0, 4).map(sum))}<td></td>${cells(quantities.slice(4).map(sum))}</tr>
      </tfoot>
    </table>`}
    <dl class="detail-summary permata-charges">
      ${field("Ongkos/Kg", rates.length ? rates.map(rate => `${money(rate)}/Kg`).join(", ") : null)}
      ${field("Ongkos", calculation, subtotal === total && !showSeparateTotal ? "permata-charge-total" : "")}
      ${invoice.tax ? field("Pajak", `-${money(invoice.tax)}`) : ""}
      ${Number(invoice.manualData?.claim || 0) ? field("Klaim", `-${money(invoice.manualData.claim)}`) : ""}
      ${subtotal !== total || showSeparateTotal ? field("Total Tagihan", money(total), "permata-charge-total") : ""}
      ${field("Terbilang", total === 0 ? "Nol rupiah" : terbilang(total))}
      ${invoice.notes ? field("Catatan", invoice.notes) : ""}
    </dl>
    <div class="detail-closing">Hormat kami,<div class="detail-signature permata-signature"><strong>${esc(signerName)}</strong></div></div>
  </section>`;
}

module.exports = { invoiceDetailSheet, fitReceiptCopies, detailHeading, invoiceReceiptHtml, invoiceDetailHtml, invoiceReceiptStyles };
