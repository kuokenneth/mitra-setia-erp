const { date, documentHtml, esc } = require("./printDocument");

function purchaseReturnHtml(record) {
  const supplier = esc(record.items[0].receiptItem.receipt.purchaseOrder.supplier.name);
  const rows = record.items.map(({ receiptItem, qty }, index) => {
    const { receipt, purchaseOrderItem: { item } } = receiptItem;
    return `<tr>
      <td>${index + 1}</td>
      <td><strong>${esc(item.name)}</strong><br>${esc(item.sku)}</td>
      <td>${esc(receipt.deliveryNote)}<br>${esc(receipt.number)}<br>${esc(receipt.purchaseOrder.number)}</td>
      <td style="text-align:right"><strong>${Number(qty).toLocaleString("id-ID", { maximumFractionDigits: 15 })} ${esc(item.unit)}</strong></td>
    </tr>`;
  }).join("");
  return documentHtml({
    title: "BUKTI SERAH TERIMA BARANG RETUR",
    subtitle: record.number,
    meta: `Tanggal retur: ${date(record.returnDate)}`,
    styles: `
      body { font-size:12px; line-height:1.5; overflow-wrap:anywhere }
      tr, .handover { break-inside:avoid }
      .handover { margin-top:24px; border-top:1px solid #bccac2; padding-top:12px }
      .parties { display:flex; gap:12%; margin:28px 4% 0; text-align:center }
      .parties section { flex:1 }
      .parties p { margin:84px 0 0; border-top:1px solid; padding-top:5px }
    `,
    body: `<p>Supplier: <strong>${supplier}</strong></p>
      <p>Alasan retur: ${esc(record.reason)}</p>
      <table><thead><tr><th>No.</th><th>Nama barang / SKU</th><th>Surat jalan / GR / PO</th><th style="text-align:right">Jumlah retur</th></tr></thead>
      <tbody>${rows}</tbody></table>
      <div class="handover">
        <strong>Pernyataan penerimaan barang retur · ${esc(record.number)}</strong>
        <p>Saya yang bertanda tangan sebagai penerima mewakili ${supplier} menyatakan telah mengambil dan menerima kembali barang yang diretur oleh CV. Mitra Setia sesuai jenis dan jumlah yang tercantum di atas.</p>
        <p>Tempat dan tanggal pengambilan: ........................................................................................</p>
        <p>Catatan: ................................................................................................................................</p>
        <div class="parties">
          <section>Yang menyerahkan<br><strong>CV. Mitra Setia</strong><p>Nama jelas dan tanda tangan</p></section>
          <section>Yang menerima / mengambil<br><strong>${supplier}</strong><p>Nama jelas dan tanda tangan</p></section>
        </div>
      </div>`,
  });
}

module.exports = { purchaseReturnHtml };
