const { customTable } = require("./invoicePrintOptions");
const { esc, num, money, date } = require("./printDocument");
const { terbilang } = require("./cashVoucher");

const signerName = "RISWANTO";

const invoiceReceiptStyles = `
  .invoice-receipt{max-width:184mm;margin:0 auto 28px;font-size:12px;line-height:1.55;color:#18221d;overflow-wrap:anywhere}
  .receipt-heading{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;border-bottom:1.5px solid #28513b;padding-bottom:5mm}
  .receipt-company,.detail-company{font-size:17px;font-weight:700;color:#174b32}
  .receipt-reference{text-align:right}
  .receipt-reference small,.receipt-amount small{display:block;color:#4e6356}
  .receipt-heading h1{font-family:Georgia,serif;font-size:26px;line-height:1.2;margin:0 0 1mm}
  .receipt-fields{margin:4mm 0}
  .receipt-field{display:grid;grid-template-columns:39mm minmax(0,1fr);gap:3mm;padding:2.4mm 0;border-bottom:1px solid #d0d9d3}
  .receipt-field dt{font-weight:700;color:#4e6356}
  .receipt-field dd{margin:0}
  .receipt-footer{display:flex;align-items:flex-start;justify-content:space-between;gap:5mm;break-inside:avoid}
  .receipt-amount{min-width:58mm;padding:2mm 0;border-bottom:1px solid #9eaea4}
  .receipt-amount strong{font-size:21px;font-variant-numeric:tabular-nums}
  .receipt-bank{margin-top:4mm;font-variant-numeric:tabular-nums}
  .receipt-bank strong{display:block}
  .receipt-signature{width:58mm;text-align:center}
  .receipt-signature strong{display:block;margin-top:19mm;padding-top:1.5mm;border-top:1px solid #9eaea4}
  .invoice-detail > header{display:none}
  .detail-letter{font-size:12px;line-height:1.5;color:#18221d;overflow-wrap:anywhere}
  .freight-detail{font-size:11px;line-height:1.3}
  .freight-detail .detail-heading{padding-bottom:2mm;margin-bottom:3mm}
  .freight-detail .detail-date{flex:0 0 44mm}
  .freight-detail .detail-subject{font-size:18px}
  .freight-detail .detail-address{margin-bottom:3mm}
  .freight-detail .detail-grid :is(th,td){padding:3px 4px;font-size:10px;line-height:1.2}
  .freight-detail .detail-summary{margin-top:3mm}
  .freight-detail .detail-summary div{padding:.6mm 0;grid-template-columns:36mm 1fr}
  .freight-detail .detail-closing{margin-top:3mm}
  .freight-detail .detail-signature{margin-top:14mm}
  .detail-heading{display:flex;justify-content:space-between;align-items:flex-start;gap:5mm;border-bottom:1.5px solid #28513b;padding-bottom:4mm;margin-bottom:5mm}
  .detail-subject{margin:0;font:700 22px/1.18 Georgia,serif}
  .detail-date{margin:0;text-align:right;font-variant-numeric:tabular-nums}
  .detail-address{margin:0 0 5mm}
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
  .permata-letterhead{color:#111;text-align:left;margin-bottom:5mm;break-inside:avoid}
  .permata-brand{text-align:center;border-bottom:1.5px solid #28513b;padding-bottom:3mm;margin-bottom:6mm}
  .permata-company{margin:0;color:#174b32;font-size:22px;line-height:1.2}
  .permata-contact{margin:1mm 0 0;font-size:10px}
  .permata-recipient{display:flex;justify-content:space-between;align-items:flex-start;gap:5mm;margin-bottom:6mm}
  .permata-recipient p{margin:0}
  .permata-recipient time{white-space:nowrap}
  .permata-heading,.permata-route{margin:0;font:inherit;text-transform:uppercase;white-space:pre-line}
  .permata-references{margin:0;text-transform:uppercase;font-variant-numeric:tabular-nums}
  .permata-references div{padding:0;grid-template-columns:31mm 1fr;gap:2mm}
  .permata-cargo{white-space:pre-line;margin:0 0 1mm;font-weight:700}
  .permata-meta{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));margin:0 0 4mm;padding:2mm 0;border-block:1px solid #c8d3cb}
  .permata-meta div{display:block;padding:0 3mm;border-left:1px solid #c8d3cb}
  .permata-meta div:first-child{border-left:0;padding-left:0}
  .permata-meta dt{font-size:10px;color:#4e6356}
  .permata-meta dt::after{content:none}
  .permata-meta dd{font-weight:700;font-variant-numeric:tabular-nums}
  .permata-grid th,.permata-grid td{border-color:#aab8af;padding:5px 4px}
  .permata-grid th{background:#edf2ee}
  .permata-grid tfoot{background:#edf2ee}
  .permata-grid tfoot th{text-align:center}
  .permata-grid .permata-spacer td{height:5mm;padding:0;background:#fff}
  .permata-charges{border-top:1px solid #c8d3cb;padding-top:2mm}
  .permata-charges .permata-charge-total{font-weight:700;color:#174b32}
  .permata-signature{margin-top:20mm}
  .invoice-detail thead{display:table-header-group}
  .invoice-detail tfoot{display:table-row-group}
  .invoice-detail tr{break-inside:avoid}
  @media print{
    .invoice-receipt{margin-bottom:0}
    .invoice-detail{break-before:page}
    .freight-detail,.print-fit{width:182mm;zoom:var(--detail-scale,1)}
  }
`;

function invoiceReceiptHtml({ number, invoiceNumber, deliveryOrderNo, issuedAt, customer, purpose, route, reference, amount, status, profile, extra }) {
  const show = key => !profile || profile.receipt.includes(key);
  const field = (label, value) => `<div class="receipt-field"><dt>${esc(label)}</dt><dd>${value}</dd></div>`;
  return `<section class="invoice-receipt" aria-labelledby="receipt-title">
    <div class="receipt-heading">
      <div class="receipt-company">CV. Mitra Setia</div>
      <div class="receipt-reference"><h1 id="receipt-title">Kwitansi</h1><strong>No. ${esc(number || invoiceNumber)}</strong>${number && number !== invoiceNumber ? `<small>Invoice ${esc(invoiceNumber)}</small>` : ""}${show("status") ? `<small>${esc(status)}</small>` : ""}</div>
    </div>
    <dl class="receipt-fields">
      ${show("deliveryOrderNo") ? field("No. DO", esc(deliveryOrderNo || "—")) : ""}
      ${field("Telah Terima Dari", `<strong>${esc(customer)}</strong>`)}
      ${field("Uang Sejumlah", `<em>${esc(amount === 0 ? "Nol rupiah" : terbilang(amount))}</em>`)}
      ${field("Untuk Pembayaran", esc([purpose, show("route") && route].filter(Boolean).join(" · ")))}
      ${profile?.receiptLabel && extra ? field(profile.receiptLabel, esc(extra)) : ""}
      ${show("reference") && reference ? field("Referensi", esc(reference)) : ""}
    </dl>
    <div class="receipt-footer">
      <div>
        <div class="receipt-amount"><small>Nominal</small><strong>${esc(money(amount))}</strong></div>
        ${show("bank") ? `<div class="receipt-bank"><strong>Bank CIMB Niaga Cab. Bukit Barisan</strong>Atas nama CV. Mitra Setia<br>No. rekening 800144344400</div>` : ""}
      </div>
      <div class="receipt-signature">Medan, ${esc(date(issuedAt))}<strong>${esc(signerName)}</strong></div>
    </div>
  </section>`;
}

const shortDate = new Intl.DateTimeFormat("id-ID", {
  timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric",
});

function detailHeading(invoice, rows, fallback) {
  const cargo = [...new Set(rows.map(row => row.cargo).filter(Boolean))];
  return invoice.manualData?.title || cargo.join(", ") || fallback || "";
}

function invoiceDetailHtml({ invoice, rows, subject, from, to, total, profile, description }) {
  const customer = (invoice.customer?.name || invoice.customerName || "").replace(/[^a-z0-9]/gi, "").toLowerCase();
  if (profile ? profile.layout === "estate" : customer === "ptpermataagropersada" || customer === "permataagropersada") {
    return permataDetailHtml({ invoice, rows, subject, from, to, total, profile, description });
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
  const billedKg = invoice.billableQuantity ?? sum("billableKg");
  const doNo = invoice.order?.deliveryOrderNo || invoice.manualData?.deliveryOrderNo;
  const spkNo = invoice.order?.spkNo || invoice.manualData?.spkNo;
  const subtotal = invoice.subtotal ?? total;
  const rate = Number(rows[0]?.rate);
  const showCalculation = billedKg != null && rate > 0 && rows.every(row => row.unit?.toLowerCase() === "kg" && Number(row.rate) === rate) && Math.round(billedKg * rate) === subtotal;
  const origins = [...new Set(rows.map(row => row.from).filter(Boolean))];
  const destinations = [...new Set(rows.map(row => row.to).filter(Boolean))];
  return `<section class="detail-letter freight-detail" aria-labelledby="detail-subject">
    <div class="detail-heading">
      <div><div class="detail-company">CV. Mitra Setia</div><h2 class="detail-subject" id="detail-subject">${esc(subject)}</h2></div>
      <p class="detail-date">Medan, ${esc(date(invoice.issuedAt))}<br>No. ${esc(invoice.number)}</p>
    </div>
    <p class="detail-address">Kepada Yth.<br><strong>${esc(invoice.customerName)}</strong><br>${esc(invoice.billingAddress || "Di tempat")}</p>
    ${description && description !== subject ? `<p class="permata-cargo">${esc(description)}</p>` : ""}
    ${doNo || spkNo || billedKg != null ? `<dl class="detail-summary permata-meta">
      ${doNo ? summaryRow("DO No.", doNo) : ""}
      ${spkNo ? summaryRow("SPK No.", spkNo) : ""}
      ${billedKg != null ? summaryRow("Partai", num(billedKg) + " KG") : ""}
    </dl>` : ""}
    ${customTable(rows, profile) || `<table class="detail-grid">
      <colgroup>${(showSacks ? [13,13,21,7,13,7,15,11] : [16,15,26,15,16,12]).map(width => `<col style="width:${width}%">`).join("")}</colgroup>
      <thead><tr><th>No. Polisi</th><th>Tgl Bongkar</th><th>Jenis Barang</th>${showSacks ? "<th>Sak<br>Awal</th>" : ""}<th>Timbangan Awal<br>(kg)</th>${showSacks ? "<th>Sak<br>Tiba</th>" : ""}<th>Timbangan Bongkar<br>(kg)</th><th>Selisih<br>(kg)</th></tr></thead>
      <tbody>${loads.map(row => `<tr>
        <td>${esc(row.plate || "-")}</td><td>${formatDate(row.unloadingDate)}</td><td>${esc(row.cargo || "-")}</td>
        ${showSacks ? `<td class="right">${number(row.sentPackages)}</td>` : ""}<td class="right">${number(row.initial)}</td>${showSacks ? `<td class="right">${number(row.receivedPackages)}</td>` : ""}<td class="right">${number(row.unloaded)}</td><td class="right">${difference(row.delta)}</td>
      </tr>`).join("")}</tbody>
      <tfoot><tr><th scope="row" colspan="3">TOTAL</th>${showSacks ? `<td class="right">${number(sackTotal("sentPackages"))}</td>` : ""}<td class="right">${number(sum("initial"))}</td>${showSacks ? `<td class="right">${number(sackTotal("receivedPackages"))}</td>` : ""}<td class="right">${number(sum("unloaded"))}</td><td class="right">${difference(sum("delta"))}</td></tr></tfoot>
    </table>`}
    <dl class="detail-summary">
      ${summaryRow("Angkut dari", from || origins.join(", "))}
      ${summaryRow("Tujuan", to || destinations.join(", "))}
      ${rates.length ? summaryRow(rateLabel, rates.join(", ")) : ""}
      ${showCalculation ? summaryRow("Ongkos", `${num(billedKg)} Kg × ${money(rate)} = ${money(subtotal)}`) : ""}
      ${invoice.tax ? summaryRow("Pajak", `-${money(invoice.tax)}`) : ""}
      ${Number(invoice.manualData?.claim || 0) ? summaryRow("Klaim", `-${money(invoice.manualData.claim)}`) : ""}
      ${invoice.discount ? summaryRow("PPh 23 saat pembayaran", money(invoice.discount)) : ""}
      ${summaryRow("Total ongkos", money(total), "detail-total")}
      ${summaryRow("Terbilang", total === 0 ? "Nol rupiah" : terbilang(total))}
      ${invoice.notes ? summaryRow("Catatan", invoice.notes) : ""}
    </dl>
    <div class="detail-closing">Hormat kami,<br><strong>CV. Mitra Setia</strong><div class="detail-signature"><strong>${esc(signerName)}</strong></div></div>
  </section>
  <script>
    (() => {
      const detail = document.currentScript.previousElementSibling;
      // Measure at A4 content width, reserving 23 mm for the fixed footer.
      function fitDetail() {
        detail.style.setProperty("--detail-scale", "1");
        const originalWidth = detail.style.width;
        detail.style.width = "182mm";
        const scale = Math.min(1, (246 * 96 / 25.4) / detail.scrollHeight);
        detail.style.width = originalWidth;
        detail.style.setProperty("--detail-scale", String(scale));
      }
      window.addEventListener("load", fitDetail);
      window.addEventListener("beforeprint", fitDetail);
    })();
  </script>`;
}

function permataDetailHtml({ invoice, rows, subject, from, to, total, profile, description }) {
  const quantities = ["sentPackages", "initialKg", "receivedLetterPackages", "receivedLetterKg", "receivedPackages", "unloadedKg"];
  const numeric = value => value == null || String(value).trim() === "" || !Number.isFinite(Number(value)) ? null : Number(value);
  const sum = key => rows.reduce((total, row) => {
    const value = numeric(row[key]);
    return value == null ? total : (total ?? 0) + value;
  }, null);
  const quantity = value => numeric(value) === null ? "-" : num(value);
  const cells = values => values.map(value => `<td class="right">${quantity(value)}</td>`).join("");
  const field = (label, value, className = "") => `<div${className ? ` class="${esc(className)}"` : ""}><dt>${esc(label)}</dt><dd>${esc(value ?? "-")}</dd></div>`;
  const route = [from || [...new Set(rows.map(row => row.from).filter(Boolean))].join(", "), to || [...new Set(rows.map(row => row.to).filter(Boolean))].join(", ")];
  const cargo = [...new Set(rows.map(row => row.cargo).filter(Boolean))];
  const goods = description || cargo.join(", ");
  const heading = goods && !/^perincian ongkos angkut\b/i.test(goods)
    ? `Perincian Ongkos Angkut ${goods}`
    : goods || subject || "Perincian Ongkos Angkut";
  const billedKg = invoice.billableQuantity ?? sum("billableKg");
  const rates = [...new Set(rows.filter(row => row.unit?.toLowerCase() === "kg" && Number(row.rate) > 0).map(row => Number(row.rate)))];
  const subtotal = invoice.subtotal ?? total;
  const calculation = rates.length === 1 && billedKg != null && Math.round(billedKg * rates[0]) === subtotal
    ? `${num(billedKg)} Kg × ${money(rates[0])} = ${money(subtotal)}`
    : money(subtotal);
  const dispatchDate = value => {
    if (!value || !Number.isFinite(new Date(value).getTime())) return "-";
    return shortDate.format(new Date(value)).replace(/ (\d{2})(\d{2})$/, "-$2").replace(" ", "-");
  };
  return `<section class="detail-letter" aria-labelledby="detail-subject">
    <div class="permata-letterhead">
      <div class="permata-brand">
        <h2 class="permata-company">CV. MITRA SETIA</h2>
        <p class="permata-contact">Jln. Cemara No. 40 · Tel. (061) 6642646 · Fax (061) 6642647<br>Ds. Sampali, Kec. Percut Sei Tuan, Kab. Deli Serdang</p>
      </div>
      <div class="permata-recipient">
        <p>Kepada Yth.<br><strong>${esc(invoice.customerName)}</strong></p>
        <time>Medan, ${esc(date(invoice.issuedAt))}</time>
      </div>
      <h3 class="permata-heading" id="detail-subject">${esc(heading)}</h3>
      ${route.some(Boolean) ? `<p class="permata-route">Dari ${esc(route[0] || "-")} ke ${esc(route[1] || "-")}</p>` : ""}
      <dl class="detail-summary permata-references">
        ${field("DO NO", invoice.order?.deliveryOrderNo || invoice.manualData?.deliveryOrderNo)}
        ${field("SPK NO", invoice.order?.spkNo || invoice.manualData?.spkNo)}
        ${field("Partai", billedKg == null ? null : `${num(billedKg)} KG`)}
      </dl>
    </div>
    ${customTable(rows, profile) || `<table class="detail-grid permata-grid">
      <colgroup><col style="width:5%"><col style="width:12%"><col style="width:13%"><col style="width:6%"><col style="width:8%"><col style="width:6%"><col style="width:8%"><col style="width:28%"><col style="width:6%"><col style="width:8%"></colgroup>
      <thead>
        <tr><th rowspan="2">No.</th><th rowspan="2">Tanggal Surat Jalan</th><th rowspan="2">No. Polisi</th><th colspan="2">Qty Kirim Surat</th><th colspan="2">Qty Terima Surat</th><th rowspan="2">No. Slip Timbangan Kebun</th><th colspan="2">Qty Terima Kebun</th></tr>
        <tr><th>Zak</th><th>Kg</th><th>Zak</th><th>Kg</th><th>Zak</th><th>Kg</th></tr>
      </thead>
      <tbody>${rows.map((row, index) => `<tr><td class="center">${index + 1}</td><td>${esc(dispatchDate(row.dispatchDate))}</td><td>${esc(row.plate || "-")}</td>${cells(quantities.slice(0, 4).map(key => row[key]))}<td class="center">${esc(row.weighingSlipNo || "-")}</td>${cells(quantities.slice(4).map(key => row[key]))}</tr>`).join("")}</tbody>
      <tfoot>
        <tr class="permata-spacer" aria-hidden="true">${"<td></td>".repeat(10)}</tr>
        <tr><th scope="row" colspan="3">Total</th>${cells(quantities.slice(0, 4).map(sum))}<td></td>${cells(quantities.slice(4).map(sum))}</tr>
      </tfoot>
    </table>`}
    <dl class="detail-summary permata-charges">
      ${field("Ongkos/Kg", rates.length ? rates.map(rate => `${money(rate)}/Kg`).join(", ") : null)}
      ${field("Ongkos", calculation, subtotal === total ? "permata-charge-total" : "")}
      ${invoice.tax ? field("Pajak", `-${money(invoice.tax)}`) : ""}
      ${Number(invoice.manualData?.claim || 0) ? field("Klaim", `-${money(invoice.manualData.claim)}`) : ""}
      ${invoice.discount ? field("PPh 23 saat pembayaran", money(invoice.discount)) : ""}
      ${subtotal !== total ? field("Total Tagihan", money(total), "permata-charge-total") : ""}
      ${field("Terbilang", total === 0 ? "Nol rupiah" : terbilang(total))}
      ${invoice.notes ? field("Catatan", invoice.notes) : ""}
    </dl>
    <div class="detail-closing">Hormat kami,<div class="detail-signature permata-signature"><strong>${esc(signerName)}</strong></div></div>
  </section>`;
}

module.exports = { detailHeading, invoiceReceiptHtml, invoiceDetailHtml, invoiceReceiptStyles };
