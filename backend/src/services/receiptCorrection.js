const { randomUUID } = require("node:crypto");
const { roundUnitPrice } = require("../utils/unitPrice");
const accounting = require("./accounting");

class CorrectionError extends Error {}
function check(ok, message) {
  if (!ok) throw new CorrectionError(message);
}

// Reprice only the share of each movement that came from this receipt.
async function repriceUsage(tx, batch, oldPrice, price, gr, userId, directExpense) {
  const allocated = batch.consumptionAllocations;
  const units = batch.stockUnits;
  const linked = allocated.reduce((sum, a) => sum + a.qty, 0);
  check(units.length || Math.abs(batch.receivedQty - batch.remainingQty - linked) < 1e-6,
    "Riwayat pemakaian belum terhubung lengkap ke penerimaan ini.");
  const affected = allocated.map(a => {
    const m = a.movement;
    const parts = m.batchAllocations;
    check(m.type === "OUT" && m.itemId === batch.itemId && m.qty > 0 &&
      Math.abs(parts.reduce((sum, p) => sum + p.qty, 0) - m.qty) < 1e-6 &&
      parts.every(p => p.batch.unitPrice != null), "Rincian biaya mutasi belum lengkap.");
    const cost = value => parts.reduce((sum, p) => sum + p.qty * (p.batchId === batch.id ? value : p.batch.unitPrice), 0);
    check(Math.round(cost(oldPrice)) === m.totalCost, "Nilai pemakaian sudah berubah. Periksa mutasi stok.");
    return { m, cost: cost(price) };
  });
  if (units.length) {
    check(units.length === batch.receivedQty && units.every(u => u.purchasePrice === oldPrice && u.itemId === batch.itemId),
      "Riwayat harga unit berseri tidak cocok.");
    const unitIds = units.map(u => u.id);
    const outputs = await tx.stockMovement.findMany({ where: {
      stockUnitId: { in: unitIds }, type: "OUT", itemId: batch.itemId, createdAt: { gte: batch.createdAt },
    } });
    for (const m of outputs) {
      if (affected.some(a => a.m.id === m.id)) continue;
      check(m.qty === 1 && m.totalCost === oldPrice, "Biaya unit berseri tidak cocok.");
      affected.push({ m, cost: price });
    }
    await tx.stockUnit.updateMany({ where: { id: { in: unitIds } }, data: { purchasePrice: price } });
    await tx.truckSparePartAssignment.updateMany({ where: {
      stockUnitId: { in: unitIds }, installedAt: { gte: batch.createdAt }, installCost: oldPrice,
    }, data: { installCost: price } });
  }
  if (!affected.length) return;
  const ids = affected.map(a => a.m.id);
  const journals = await tx.journalEntry.findMany({ where: {
    sourceType: "INVENTORY_USAGE", sourceId: { in: ids }, status: "POSTED",
  }, select: { sourceId: true } });
  const posted = new Set(journals.map(j => j.sourceId));
  const { INVENTORY, EXPENSE } = accounting.SYSTEM_ACCOUNTS;
  for (const { m, cost } of affected) {
    const totalCost = Math.round(cost);
    const diff = totalCost - m.totalCost;
    await tx.stockMovement.update({ where: { id: m.id }, data: { unitPrice: roundUnitPrice(cost / m.qty), totalCost } });
    // Only adjust a truck balance still attributable to this single issue.
    const truckId = m.toTruckId || m.maintenance?.truckId;
    if (truckId && !m.stockUnitId && (m.toTruckId || m.item?.category !== "OIL")) {
      const later = await tx.stockMovement.count({ where: {
        itemId: m.itemId, id: { not: m.id }, createdAt: { gte: m.createdAt },
        OR: [{ toTruckId: truckId }, { fromTruckId: truckId }, { maintenance: { truckId } }],
      } });
      if (!later) await tx.truckPartStock.updateMany({
        where: { truckId, itemId: m.itemId, qty: m.qty, unitPrice: m.unitPrice },
        data: { unitPrice: roundUnitPrice(cost / m.qty) },
      });
    }
    if (!diff || directExpense || !posted.has(m.id)) continue;
    await accounting.postJournal(tx, {
      date: m.createdAt, description: "Koreksi biaya pemakaian " + gr.number, createdById: userId,
      sourceType: "INVENTORY_USAGE_PRICE_CORRECTION", sourceId: m.id + ":" + randomUUID(),
      lines: [{ code: diff > 0 ? EXPENSE : INVENTORY, debit: Math.abs(diff) },
              { code: diff > 0 ? INVENTORY : EXPENSE, credit: Math.abs(diff) }],
    });
  }
}

async function correctPrice(tx, gr, change, userId) {
  const { unitPrice, previousPrice, itemId } = change;
  const line = gr.items.find(row => row.id === itemId);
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
  check(batch && batch.unitPrice === previousPrice && batch.receivedQty === qty,
    "Harga atau jumlah batch penerimaan tidak cocok.");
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
  const { INVENTORY, AP, EXPENSE } = accounting.SYSTEM_ACCOUNTS;
  const directExpense = journal?.lines.some(l => l.account.code === EXPENSE && l.debit > 0n);
  const account = directExpense ? EXPENSE : INVENTORY;
  check(journal?.status === "POSTED" && journal.lines.length === 2 &&
    journal.lines.some(l => l.account.code === account && l.debit > 0n) &&
    journal.lines.some(l => l.account.code === AP && l.credit > 0n), "Jurnal persediaan awal tidak sesuai.");
  await repriceUsage(tx, batch, previousPrice, unitPrice, gr, userId, directExpense);
  await tx.goodsReceiptItem.update({ where: { id: line.id }, data: { originalAmount: amount, originalUnitPrice: unitPrice } });
  await tx.purchaseOrderItem.update({ where: { id: orderLine.id }, data: { unitPrice } });
  await tx.inventoryBatch.update({ where: { id: batch.id }, data: { unitPrice } });
  await tx.stockMovement.update({ where: { id: moves[0].id }, data: { unitPrice, totalCost: amount } });
  const diff = amount - oldAmount;
  await accounting.postJournal(tx, {
    date: gr.receivedAt, description: "Koreksi harga " + gr.number, createdById: userId,
    sourceType: "GOODS_RECEIPT_PRICE_CORRECTION", sourceId: gr.id + ":" + randomUUID(),
    lines: [{ code: diff > 0 ? account : AP, debit: Math.abs(diff) },
            { code: diff > 0 ? AP : account, credit: Math.abs(diff) }],
  });
}

async function correctReceipt(tx, id, input, userId) {
  const gr = await tx.goodsReceipt.findUnique({ where: { id }, include: {
    purchaseOrder: true, _count: { select: { supplierBillLines: true } },
    items: { include: { purchaseOrderItem: { include: { item: { select: { name: true } } } },
      inventoryBatch: { include: {
        stockUnits: { select: { id: true, itemId: true, purchasePrice: true } },
        consumptionAllocations: { include: { movement: { include: {
          maintenance: { select: { truckId: true } }, item: { select: { category: true } },
          batchAllocations: { include: { batch: { select: { unitPrice: true } } } },
        } } } },
      } },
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
  check(input.prices === undefined || (!input.price && Array.isArray(input.prices)), "Format harga tidak valid.");
  const prices = input.prices ?? (input.price ? [input.price] : []);
  check(Object.keys(data).length || prices.length, "Belum ada perubahan.");
  const selected = new Set();
  for (const change of prices) {
    const line = gr.items.find(row => row.id === change?.itemId);
    check(line && !selected.has(line.purchaseOrderItem.itemId), "Barang tidak ditemukan atau ganda dalam koreksi.");
    selected.add(line.purchaseOrderItem.itemId);
  }
  for (const change of prices) {
    try {
      await correctPrice(tx, gr, change, userId);
    } catch (error) {
      if (error instanceof CorrectionError) {
        const index = gr.items.findIndex(row => row.id === change.itemId);
        throw new CorrectionError("Barang " + (gr.items[index].purchaseOrderItem.item?.name || (index + 1)) + " — " + error.message);
      }
      throw error;
    }
  }
  if (Object.keys(data).length) await tx.goodsReceipt.update({ where: { id }, data });
  return { number: gr.number };
}
module.exports = { correctReceipt, CorrectionError };
