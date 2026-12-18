const test = require("node:test");
const assert = require("node:assert/strict");
const { purchaseReturnHtml } = require("../src/utils/purchaseReturnPrint");

test("surat serah terima memuat jumlah transaksi retur saja dan dua tanda tangan", () => {
  const html = purchaseReturnHtml({
    number: "RT-01", returnDate: "2026-12-18", reason: "Salah tipe <lampu>",
    items: ["KANAN", "KIRI"].map(side => ({
      qty: 1, receiptItem: {
        qty: 10, returnedQty: 5,
        purchaseOrderItem: { item: { name: "LAMPU SEN " + side, unit: "PCS" } },
        receipt: { number: "GR-01", deliveryNote: "A08/12", purchaseOrder: { number: "PO-01", supplier: { name: "A & B" } } },
      },
    })),
  });
  for (const value of ["RT-01", "GR-01", "PO-01", "A08/12", "LAMPU SEN KANAN", "LAMPU SEN KIRI", "A &amp; B", "&lt;lampu&gt;", "tanggal pengambilan"]) {
    assert.ok(html.includes(value), value);
  }
  assert.equal(html.match(/1 PCS/g).length, 2);
  assert.doesNotMatch(html, /10 PCS|5 PCS/);
  assert.equal(html.match(/Nama jelas dan tanda tangan/g).length, 2);
});
