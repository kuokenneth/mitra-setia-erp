const { prisma } = require("../src/prisma");
const { postJournal, SYSTEM_ACCOUNTS } = require("../src/services/accounting");

const number = "GR-2026-26/11-0003";
const orderNumber = "PO-2026-26/11-0001";
const oldPrice = 46843;
const oldAmount = 19580374;
const amount = 19580400;
const qty = 418;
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
    const line = receipt?.items[0];
    const orderLine = line?.purchaseOrderItem;
    if (receipt?.purchaseOrder.number !== orderNumber || receipt.items.length !== 1 ||
        orderLine?.item.sku !== "OLI_MEDITRAN_S40" || line.qty !== qty) {
      throw new Error("GR, PO, SKU, atau jumlah tidak cocok");
    }
    if (line.originalAmount === amount) return "Koreksi sudah tersimpan.";
    const batch = line.inventoryBatch;
    const billed = await tx.supplierBillReceipt.count({ where: { receiptId: receipt.id } });
    const otherReceipts = await tx.goodsReceiptItem.count({
      where: { purchaseOrderItemId: orderLine.id, id: { not: line.id } },
    });
    if (line.originalAmount != null || line.originalUnitPrice !== oldPrice ||
        orderLine.unitPrice !== oldPrice || otherReceipts || billed || line._count.supplierBillItems ||
        line.condition !== "GOOD" || line.returnedQty || line._count.purchaseReturnItems ||
        !batch || batch.unitPrice !== oldPrice || batch.receivedQty !== qty || batch.remainingQty !== 324 ||
        batch._count.consumptionAllocations !== 18 || batch._count.stockUnits) {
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
    const used = await tx.stockMovementBatchAllocation.aggregate({ where: { batchId: batch.id }, _sum: { qty: true } });
    const allocations = await tx.stockMovementBatchAllocation.findMany({ where: { batchId: batch.id }, select: { movementId: true } });
    const returned = await tx.stockMovement.aggregate({ where: { type: "IN", OR: allocations.map(({ movementId }) => ({ note: { startsWith: `RETURN_OF:${movementId}` } })) }, _sum: { qty: true } });
    if (used._sum.qty !== 100 || returned._sum.qty !== 3 || receipt.deliveryNote !== "1734" || line.discountBps) throw new Error("Cek alokasi atau surat jalan");
    if (!apply) return `${number} siap dikoreksi dari Rp${oldAmount} ke Rp${amount}.`;

    await tx.goodsReceiptItem.update({ where: { id: line.id }, data: { originalAmount: amount, originalUnitPrice: unitPrice } });
    await tx.purchaseOrderItem.update({ where: { id: orderLine.id }, data: { unitPrice } });
    await tx.inventoryBatch.update({ where: { id: batch.id }, data: { unitPrice } });
    await tx.stockMovement.update({ where: { id: movements[0].id }, data: { unitPrice, totalCost: amount } });
    await require("../src/utils/refreshAllocatedMovementCosts").refreshAllocatedMovementCosts(tx, batch.id);
    await postJournal(tx, {
      date: receipt.receivedAt,
      description: `Koreksi nilai penerimaan ${number}`,
      sourceType: "GOODS_RECEIPT_PRICE_CORRECTION",
      sourceId: receipt.id,
      lines: [
        { code: SYSTEM_ACCOUNTS.INVENTORY, debit: amount - oldAmount },
        { code: SYSTEM_ACCOUNTS.AP, credit: amount - oldAmount },
      ],
    });
    return `${number} dikoreksi menjadi Rp${amount}.`;
  }, { isolationLevel: "Serializable", timeout: 120000 });
  console.log(result);
}

main().catch(error => {
  console.error(error.code || error.errorCode || error.name, error.code || error.errorCode ? "Koreksi gagal dijalankan pada database." : error.message.split("\n")[0]);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect().catch(() => { process.exitCode = 1; }));
