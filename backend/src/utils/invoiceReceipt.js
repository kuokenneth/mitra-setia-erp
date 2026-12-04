const { esc, num, money, date } = require("./printDocument");
const { terbilang } = require("./cashVoucher");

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
  .detail-heading{display:flex;justify-content:space-between;align-items:flex-start;gap:5mm;border-bottom:1.5px solid #28513b;padding-bottom:4mm;margin-bottom:5mm}
  .detail-subject{margin:0;font:700 22px/1.18 Georgia,serif}
  .detail-date{margin:0;text-align:right;font-variant-numeric:tabular-nums}
  .detail-address{margin:0 0 5mm}
  .detail-grid{table-layout:fixed;margin:0}
  .detail-grid th,.detail-grid td{padding:6px;border:1px solid #aab8af;vertical-align:middle;letter-spacing:0}
  .detail-grid th{font-size:10px;text-align:center;text-transform:none;color:inherit;background:#edf2ee}
  .detail-grid tbody td:nth-child(-n+3){font-size:10px}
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
  .detail-signature{width:48mm;margin-top:19mm;border-top:1px solid #405048}
  .invoice-detail thead{display:table-header-group}
  .invoice-detail tfoot{display:table-row-group}
  .invoice-detail tr{break-inside:avoid}
  @media print{
    .invoice-receipt{margin-bottom:0}
    .invoice-detail{break-before:page}
  }
`;

function invoiceReceiptHtml({ number, invoiceNumber, deliveryOrderNo, issuedAt, customer, purpose, route, reference, amount, status }) {
  const field = (label, value) => `<div class="receipt-field"><dt>${esc(label)}</dt><dd>${value}</dd></div>`;
  return `<section class="invoice-receipt" aria-labelledby="receipt-title">
    <div class="receipt-heading">
      <div class="receipt-company">CV. Mitra Setia</div>
      <div class="receipt-reference"><h1 id="receipt-title">Kwitansi</h1><strong>No. ${esc(number || invoiceNumber)}</strong>${number && number !== invoiceNumber ? `<small>Invoice ${esc(invoiceNumber)}</small>` : ""}<small>${esc(status)}</small></div>
    </div>
    <dl class="receipt-fields">
      ${field("No. DO", esc(deliveryOrderNo || "—"))}
      ${field("Telah Terima Dari", `<strong>${esc(customer)}</strong>`)}
      ${field("Uang Sejumlah", `<em>${esc(amount === 0 ? "Nol rupiah" : terbilang(amount))}</em>`)}
      ${field("Untuk Pembayaran", esc([purpose, route].filter(Boolean).join(" · ")))}
      ${reference ? field("Referensi", esc(reference)) : ""}
    </dl>
    <div class="receipt-footer">
      <div>
        <div class="receipt-amount"><small>Nominal</small><strong>${esc(money(amount))}</strong></div>
        <div class="receipt-bank"><strong>Bank CIMB Niaga Cab. Bukit Barisan</strong>Atas nama CV. Mitra Setia<br>No. rekening 800144344400</div>
      </div>
      <div class="receipt-signature">Medan, ${esc(date(issuedAt))}<strong>CV. Mitra Setia</strong></div>
    </div>
  </section>`;
}

const shortDate = new Intl.DateTimeFormat("id-ID", {
  timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric",
});

function invoiceDetailHtml({ invoice, rows, subject, from, to, total }) {
  const weight = value => value == null || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);
  const loads = rows.map(row => {
    const initial = weight(row.initialKg);
    const unloaded = weight(row.unloadedKg);
    return { ...row, initial, unloaded, delta: initial == null || unloaded == null ? null : unloaded - initial };
  });
  const sum = key => loads.reduce((total, row) => row[key] == null ? total : (total ?? 0) + row[key], null);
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
  const origins = [...new Set(rows.map(row => row.from).filter(Boolean))];
  const destinations = [...new Set(rows.map(row => row.to).filter(Boolean))];
  return `<section class="detail-letter" aria-labelledby="detail-subject">
    <div class="detail-heading">
      <div><div class="detail-company">CV. Mitra Setia</div><h2 class="detail-subject" id="detail-subject">${esc(subject)}</h2></div>
      <p class="detail-date">Medan, ${esc(date(invoice.issuedAt))}<br>No. ${esc(invoice.number)}</p>
    </div>
    <p class="detail-address">Kepada Yth.<br><strong>${esc(invoice.customerName)}</strong><br>${esc(invoice.billingAddress || "Di tempat")}</p>
    <table class="detail-grid">
      <colgroup><col style="width:13%"><col style="width:14%"><col style="width:13%"><col style="width:24%"><col style="width:12%"><col style="width:13%"><col style="width:11%"></colgroup>
      <thead><tr><th>Tgl</th><th>No. Polisi</th><th>Tgl Bongkar</th><th>Jenis Barang</th><th>Timbangan Awal<br>(kg)</th><th>Timbangan Bongkar<br>(kg)</th><th>Selisih<br>(kg)</th></tr></thead>
      <tbody>${loads.map(row => `<tr>
        <td>${formatDate(row.date)}</td><td>${esc(row.plate || "-")}</td><td>${formatDate(row.unloadingDate)}</td><td>${esc(row.cargo || "-")}</td>
        <td class="right">${number(row.initial)}</td><td class="right">${number(row.unloaded)}</td><td class="right">${difference(row.delta)}</td>
      </tr>`).join("")}</tbody>
      <tfoot><tr><th scope="row" colspan="4">TOTAL</th><td class="right">${number(sum("initial"))}</td><td class="right">${number(sum("unloaded"))}</td><td class="right">${difference(sum("delta"))}</td></tr></tfoot>
    </table>
    <dl class="detail-summary">
      ${summaryRow("Angkut dari", from || origins.join(", "))}
      ${summaryRow("Tujuan", to || destinations.join(", "))}
      ${rates.length ? summaryRow(rateLabel, rates.join(", ")) : ""}
      ${invoice.tax ? summaryRow("Pajak", `-${money(invoice.tax)}`) : ""}
      ${Number(invoice.manualData?.claim || 0) ? summaryRow("Klaim", `-${money(invoice.manualData.claim)}`) : ""}
      ${invoice.discount ? summaryRow("PPh 23", `-${money(invoice.discount)}`) : ""}
      ${summaryRow("Total ongkos", `${money(total)} (${total === 0 ? "Nol rupiah" : terbilang(total)})`, "detail-total")}
      ${invoice.notes ? summaryRow("Catatan", invoice.notes) : ""}
    </dl>
    <div class="detail-closing">Hormat kami,<br><strong>CV. Mitra Setia</strong><div class="detail-signature"></div></div>
  </section>`;
}

module.exports = { invoiceReceiptHtml, invoiceDetailHtml, invoiceReceiptStyles };
