// Services have no stock movement. Join the approved destination to the PO line,
// not the SKU, because the same job can be purchased for multiple trucks.
async function bossTruckServices(db, range) {
  const rows = await db.goodsReceiptItem.findMany({
    where: { priceSource: "BOSS_PURCHASE_TRUCK", purchaseUnit: "JASA", receipt: { receivedAt: range } },
    select: {
      id: true, qty: true, returnedQty: true, purchaseOrderItemId: true,
      purchaseOrderItem: { select: { unitPrice: true, item: { select: { name: true, sku: true, unit: true } } } },
      receipt: { select: { receivedAt: true, number: true, bossPurchaseReceipt: { select: { payload: true } } } },
      supplierBillItems: { where: { bill: { status: { not: "VOID" } } }, select: { qty: true, amount: true } },
    },
  });
  const byTruck = new Map();
  for (const row of rows) {
    const line = row.receipt.bossPurchaseReceipt?.payload.items.find(item => item.purchaseOrderItemId === row.purchaseOrderItemId);
    if (!line?.truckId) continue;
    const qty = row.qty - row.returnedQty;
    const remaining = qty - row.supplierBillItems.reduce((sum, bill) => sum + bill.qty, 0);
    const gross = Math.round(line.qty * line.unitPrice);
    const net = gross - Math.round(gross * line.discountBps / 10000);
    const totalCost = row.supplierBillItems.reduce((sum, bill) => sum + bill.amount, 0) + Math.round(net * Math.max(0, remaining) / line.qty);
    if (!byTruck.has(line.truckId)) byTruck.set(line.truckId, []);
    byTruck.get(line.truckId).push({
      id: row.id, createdAt: row.receipt.receivedAt, number: row.receipt.number,
      item: row.purchaseOrderItem.item, qty, totalCost, maintenanceTitle: "Jasa · Pesanan Bos",
    });
  }
  return byTruck;
}
module.exports = { bossTruckServices };
