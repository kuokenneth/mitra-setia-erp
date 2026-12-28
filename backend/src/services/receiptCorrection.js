const { randomUUID } = require("node:crypto");
const accounting = require("./accounting");

class CorrectionError extends Error {}
function check(ok, message) {
  if (!ok) throw new CorrectionError(message);
}

async function correctPrice(tx, gr, change, userId) {
  const { unitPrice, previousPrice, itemId } = change;
  const line = gr.items[0];
  check(gr.items.length === 1 && line.id === itemId, "Koreksi harga hanya tersedia untuk GR satu baris.");
  const po = gr.purchaseOrder;
  const orderLine = line.purchaseOrderItem;
  const batch = line.inventoryBatch;
  const qty = line.qty;
  const amount = qty * unitPrice;
  const oldAmount = qty * orderLine.unitPrice;
  check(Number.isSafeInteger(unitPrice) && unitPrice > 0 && Number.isSafeInteger(amount) && amount <= 2147483647 &&
    Number.isSafeInteger(oldAmount) && oldAmount > 0 && amount !== oldAmount, "Periksa harga satuan dan total rupiah.");
  check(previousPrice === orderLine.unitPrice && (line.originalUnitPrice ?? previousPrice) === previousPrice &&
    (line.originalAmount ?? oldAmount) === oldAmount, "Harga sudah berubah. Muat ulang penerimaan.");
  check(!gr.discount && !po.tax && !po.shippingCost && !po.discount && !line.discountBps && !line.billingExclusionReason &&
    !line.priceSource?.startsWith("BOSS_PURCHASE") && !orderLine.tireRetreadId && !orderLine.partRepairId &&
    line.condition === "GOOD" && !line.returnedQty && !line._count.purchaseReturnItems &&
    qty === orderLine.qty && qty === orderLine.receivedQty && orderLine.purchaseOrderId === po.id &&
    !await tx.goodsReceiptItem.count({ where: { purchaseOrderItemId: orderLine.id, id: { not: line.id } } }),
    "Harga hanya bisa dikoreksi untuk penerimaan biasa tanpa retur, diskon, atau biaya tambahan.");
  check(batch && batch.unitPrice === previousPrice && batch.receivedQty === qty && batch.remainingQty === qty &&
    !batch._count.consumptionAllocations && !batch._count.stockUnits,
    "Stok sudah dipakai, berpindah, atau memiliki nomor seri. Harga tidak diubah.");
  const moves = await tx.stockMovement.findMany({ where: {
    type: "IN", itemId: orderLine.itemId, toLocationId: gr.locationId, stockUnitId: null,
    note: { startsWith: "Penerimaan", endsWith: " · " + po.number },
  } });
  check(moves.length === 1 && moves[0].qty === qty && moves[0].unitPrice === previousPrice &&
    moves[0].totalCost === oldAmount, "Mutasi penerimaan tidak cocok atau lebih dari satu.");
  const journal = await tx.journalEntry.findUnique({
    where: { sourceType_sourceId: { sourceType: "GOODS_RECEIPT", sourceId: gr.id } },
    include: { lines: { include: { account: true } } },
  });
  const { INVENTORY, AP } = accounting.SYSTEM_ACCOUNTS;
  check(journal?.status === "POSTED" && journal.lines.length === 2 &&
    journal.lines.some(l => l.account.code === INVENTORY && l.debit > 0n) &&
    journal.lines.some(l => l.account.code === AP && l.credit > 0n), "Jurnal persediaan awal tidak sesuai.");
  await tx.goodsReceiptItem.update({ where: { id: line.id }, data: { originalAmount: amount, originalUnitPrice: unitPrice } });
  await tx.purchaseOrderItem.update({ where: { id: orderLine.id }, data: { unitPrice } });
  await tx.inventoryBatch.update({ where: { id: batch.id }, data: { unitPrice } });
  await tx.stockMovement.update({ where: { id: moves[0].id }, data: { unitPrice, totalCost: amount } });
  const diff = amount - oldAmount;
  await accounting.postJournal(tx, {
    date: gr.receivedAt, description: "Koreksi harga " + gr.number, createdById: userId,
    sourceType: "GOODS_RECEIPT_PRICE_CORRECTION", sourceId: gr.id + ":" + randomUUID(),
    lines: [{ code: diff > 0 ? INVENTORY : AP, debit: Math.abs(diff) },
            { code: diff > 0 ? AP : INVENTORY, credit: Math.abs(diff) }],
  });
}

async function correctReceipt(tx, id, input, userId) {
  const gr = await tx.goodsReceipt.findUnique({ where: { id }, include: {
    purchaseOrder: true, _count: { select: { supplierBillLines: true } },
    items: { include: { purchaseOrderItem: true,
      inventoryBatch: { include: { _count: { select: { consumptionAllocations: true, stockUnits: true } } } },
      _count: { select: { supplierBillItems: true, purchaseReturnItems: true } },
    } },
  } });
  check(gr && gr.deliveryNote === input.previousNote && gr.deliveryNoteProofUrl === input.previousProof,
    "Data penerimaan berubah. Muat ulang halaman.");
  check(!gr._count.supplierBillLines && !gr.items.some(i => i._count.supplierBillItems),
    "Penerimaan sudah terhubung ke tagihan supplier.");
  const data = {};
  if (input.deliveryNote !== undefined) {
    const note = input.deliveryNote;
    check(typeof note === "string" && note.trim() && note.length <= 120, "Periksa nomor surat jalan.");
    if (note.trim() !== gr.deliveryNote) data.deliveryNote = note.trim();
  }
  if (input.proofUrl !== undefined) {
    const match = /^\/api\/uploads\/([\w-]{1,100})$/.exec(input.proofUrl);
    check(match && input.proofUrl !== gr.deliveryNoteProofUrl, "Unggah foto pengganti.");
    const proof = await tx.storedFile.findUnique({ where: { id: match[1] },
      select: { fileName: true, size: true, mimeType: true } });
    check(proof && proof.size > 0 && ["image/jpeg","image/png","image/webp"].includes(proof.mimeType), "Bukti foto tidak valid.");
    Object.assign(data, { deliveryNoteProofUrl: input.proofUrl, deliveryNoteFileName: proof.fileName,
      deliveryNoteMimeType: proof.mimeType, deliveryNoteSize: proof.size });
  }
  check(Object.keys(data).length || input.price, "Belum ada perubahan.");
  if (input.price) await correctPrice(tx, gr, input.price, userId);
  if (Object.keys(data).length) await tx.goodsReceipt.update({ where: { id }, data });
  return { number: gr.number };
}
module.exports = { correctReceipt, CorrectionError };
