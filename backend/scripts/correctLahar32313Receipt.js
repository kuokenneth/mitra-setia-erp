const { prisma } = require("../src/prisma");
const { postJournal, SYSTEM_ACCOUNTS } = require("../src/services/accounting");

const number = "GR-2026-23/12-0001";
const orderNumber = "PO-2026-23/12-0002";
const oldPrice = 75000;
const oldAmount = oldPrice;
const amount = 375000;
const qty = 1;
const unitPrice = amount / qty;

async function main() {
  const apply = process.argv.includes("--apply");
  const result = await prisma.$transaction(async tx => {
    const receipt = await tx.goodsReceipt.findUnique({
      where: { number },
      include: {
        purchaseOrder: true,
        items: {
          include: {
            purchaseOrderItem: { include: { item: true } },
            inventoryBatch: { include: { _count: { select: { consumptionAllocations: true, stockUnits: true } } } },
            _count: { select: { supplierBillItems: true, purchaseReturnItems: true } },
          },
        },
      },
    });
    const matches = receipt?.items.filter(row => row.purchaseOrderItem.item.sku === "LHR_RD_DPN_DALAM_32313");
    const line = matches?.[0];
    const orderLine = line?.purchaseOrderItem;
    if (receipt?.purchaseOrder.number !== orderNumber || receipt.items.length !== 7 || matches.length !== 1 ||
        orderLine?.item.sku !== "LHR_RD_DPN_DALAM_32313" || line.qty !== qty) {
      throw new Error("GR, PO, SKU, atau jumlah tidak cocok");
    }
    if (line.originalAmount === amount) return "Koreksi sudah tersimpan.";
    const batch = line.inventoryBatch;
    const billed = await tx.supplierBillReceipt.count({ where: { receiptId: receipt.id } });
    const otherReceipts = await tx.goodsReceiptItem.count({
      where: { purchaseOrderItemId: orderLine.id, id: { not: line.id } },
    });
    if ((line.originalAmount ?? oldAmount) !== oldAmount || (line.originalUnitPrice ?? orderLine.unitPrice) !== oldPrice || line.discountBps || line.billingExclusionReason || orderLine.qty !== qty ||
        orderLine.unitPrice !== oldPrice || otherReceipts || billed || line._count.supplierBillItems ||
        line.condition !== "GOOD" || line.returnedQty || line._count.purchaseReturnItems ||
        !batch || batch.unitPrice !== oldPrice || batch.receivedQty !== qty || batch.remainingQty !== qty ||
        batch._count.consumptionAllocations || batch._count.stockUnits) {
      throw new Error("Harga, stok, retur, atau tagihan sudah berubah. Koreksi perlu diperiksa manual.");
    }
    const movements = await tx.stockMovement.findMany({
      where: {
        type: "IN", itemId: orderLine.itemId, toLocationId: receipt.locationId,
        note: `Penerimaan · ${orderNumber}`, maintenanceId: null, stockUnitId: null,
      },
    });
    const journal = await tx.journalEntry.findUnique({
      where: { sourceType_sourceId: { sourceType: "GOODS_RECEIPT", sourceId: receipt.id } },
      include: { lines: { include: { account: true } } },
    });
    if (movements.length !== 1 || movements[0].qty !== qty || movements[0].unitPrice !== oldPrice ||
        movements[0].totalCost !== oldAmount || journal?.status !== "POSTED" ||
        !journal.lines.some(row => row.account.code === SYSTEM_ACCOUNTS.INVENTORY && row.debit > 0n) ||
        !journal.lines.some(row => row.account.code === SYSTEM_ACCOUNTS.AP && row.credit > 0n)) {
      throw new Error("Mutasi stok atau jurnal awal tidak cocok");
    }
    const total = receipt.items.reduce((sum, row) => sum + (row.originalAmount ?? Math.round(row.qty * (row.originalUnitPrice ?? row.purchaseOrderItem.unitPrice))), 0);
    if (total !== 1035000 || await tx.journalEntry.count({ where: { sourceType: "GOODS_RECEIPT_PRICE_CORRECTION", sourceId: receipt.id } })) {
      throw new Error("Total GR berubah atau sudah ada jurnal koreksi");
    }
    if (!apply) return `${number} siap dikoreksi dari Rp${oldAmount} ke Rp${amount}.`;

    await tx.goodsReceiptItem.update({ where: { id: line.id }, data: { originalAmount: amount, originalUnitPrice: unitPrice } });
    await tx.purchaseOrderItem.update({ where: { id: orderLine.id }, data: { unitPrice } });
    await tx.inventoryBatch.update({ where: { id: batch.id }, data: { unitPrice } });
    await tx.stockMovement.update({ where: { id: movements[0].id }, data: { unitPrice, totalCost: amount } });
    await postJournal(tx, {
      date: receipt.receivedAt,
      description: `Koreksi lahar 32313 pada ${number}`,
      sourceType: "GOODS_RECEIPT_PRICE_CORRECTION",
      sourceId: receipt.id,
      lines: [
        { code: SYSTEM_ACCOUNTS.INVENTORY, debit: amount - oldAmount },
        { code: SYSTEM_ACCOUNTS.AP, credit: amount - oldAmount },
      ],
    });
    return `${number} lahar 32313 Rp${amount}, total GR Rp1335000.`;
  }, { isolationLevel: "Serializable" });
  console.log(result);
}

main().catch(error => {
  console.error(error.code || error.errorCode || error.name, error.code || error.errorCode ? "Koreksi gagal dijalankan pada database." : error.message.split("\n")[0]);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect().catch(() => { process.exitCode = 1; }));
