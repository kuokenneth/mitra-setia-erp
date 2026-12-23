const { esc, money } = require("./printDocument");

const cargoLabels = { FERTILIZER: "Pupuk", CANGKANG: "Cangkang", MATERIAL: "Material" };

function cargoLabel(invoice) {
  const categories = [
    invoice.sourceType.startsWith("MANUAL_") ? invoice.sourceType.slice(7) : invoice.sourceType,
    invoice.order?.cargoCategory,
    invoice.singleTrip?.cargoCategorySnap,
    ...(invoice.singleTripLines || []).map(line => line.trip?.cargoCategorySnap),
  ];
  const labels = [...new Set(categories.map(category => cargoLabels[category]).filter(Boolean))];
  return labels.join(", ") || "Angkutan";
}

function invoiceHandoverHtml(invoices) {
  const total = invoices.reduce((sum, invoice) => sum + invoice.total, 0);
  const rows = invoices.map((invoice, index) => {
    const receipt = invoice.manualData?.receipt?.trim();
    return `<tr>
      <td class="index">${index + 1}</td>
      <td>${esc(receipt || invoice.number)}${receipt ? "" : '<small class="reference-type">No. invoice</small>'}</td>
      <td>${esc(invoice.customerName)}</td>
      <td>${esc(cargoLabel(invoice))}</td>
      <td class="amount">${esc(money(invoice.total))}</td>
    </tr>`;
  }).join("");
  return `<!doctype html>
<html lang="id"><head><meta charset="utf-8"><title>Tanda Terima</title>
<style>
  @page { size:A4; margin:14mm; }
  * { box-sizing:border-box; }
  body { margin:0; color:#1c2923; font:10pt/1.35 Arial,sans-serif; }
  header { margin-bottom:5mm; border-bottom:1pt solid #25553f; padding-bottom:3mm; break-inside:avoid; }
  .company { color:#25553f; font-size:11pt; font-weight:700; }
  h1 { margin:1mm 0 2mm; text-transform:uppercase; font-size:18pt; letter-spacing:-.3pt; }
  p { margin:0; }
  table { width:calc(100% - 1mm); table-layout:fixed; border-collapse:separate; border-spacing:0; }
  th,td { padding:2mm; border-bottom:.65pt solid #8ca095; border-right:.65pt solid #8ca095; overflow-wrap:anywhere; text-align:left; }
  tr > :first-child { border-left:.65pt solid #8ca095; }
  thead th { background:#edf4ef; color:#234232; border-top:.65pt solid #8ca095; }
  thead { display:table-header-group; }
  tfoot { display:table-row-group; font-weight:700; }
  tfoot th, tfoot td { background:#edf4ef; }
  tr { break-inside:avoid; }
  .index { text-align:center; }
  .amount { text-align:right; white-space:nowrap; font-variant-numeric:tabular-nums; }
  .reference-type { display:block; color:#516259; }
  .signature { width:60mm; margin:5mm 0 0 auto; text-align:center; break-inside:avoid; }
  .signature-line { margin:19mm 0 1mm; border-top:.7pt solid #647970; }
  .signature small { color:#516259; }
</style></head><body>
<header>
  <div class="company">CV. Mitra Setia</div>
  <h1>Tanda Terima</h1>
  <p>Telah diterima dengan baik tagihan dan berita acara asli dari CV. Mitra Setia.</p>
</header>
<table aria-label="Daftar dokumen tagihan">
  <colgroup><col style="width:7%"><col style="width:29%"><col style="width:30%"><col style="width:13%"><col style="width:21%"></colgroup>
  <thead><tr><th class="index" scope="col">No.</th><th scope="col">No. Kwitansi</th><th scope="col">Relasi</th><th scope="col">Jenis</th><th scope="col" class="amount">Jumlah</th></tr></thead>
  <tbody>${rows}</tbody>
  <tfoot><tr><th scope="row" colspan="4">Total tagihan</th><td class="amount">${esc(money(total))}</td></tr></tfoot>
</table>
<div class="signature"><strong>Penerima</strong><div class="signature-line"></div><small>Nama jelas dan tanda tangan</small></div>
</body></html>`;
}

module.exports = { invoiceHandoverHtml };
