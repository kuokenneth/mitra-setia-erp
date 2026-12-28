const repairPrefix = "JASA_REPAIR_";
// PostgreSQL LIKE treats underscores as wildcards unless escaped.
const stockItemWhere = {
  NOT: { unit: "JASA", isSerialized: false, sku: { startsWith: repairPrefix.replaceAll("_", "\\_") } },
};
const isRepairService = item => item?.unit === "JASA" && !item.isSerialized && item.sku?.startsWith(repairPrefix);

function allocateServices(selection, lines, repairs) {
  const targets = new Map();
  if (selection == null) return { targets, inventoryAmount: 0 };
  const { sourceIds, targetIds } = selection;
  for (const ids of [sourceIds, targetIds]) {
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length)
      throw new Error("Pilih jasa dan barang tujuan tanpa duplikasi");
  }
  const services = new Map(repairs.map(line => [line.movement.id, line.amount]));
  const goods = new Map();
  for (const line of lines) {
    const poi = line.item.purchaseOrderItem;
    if (isRepairService(poi.item) && line.item.priceSource !== "BOSS_PURCHASE_TRUCK") services.set(line.item.id, line.amount);
    else if (line.item.inventoryBatch && !poi.tireRetreadId && !poi.partRepairId && poi.item.unit !== "JASA")
      goods.set(line.item.id, line);
  }
  const total = sourceIds.reduce((sum, id) => {
    if (!(services.get(id) > 0)) throw new Error("Jasa harus dipilih dalam tagihan ini");
    return sum + services.get(id);
  }, 0);
  let inventoryQty = 0;
  let quantity = 0;
  for (const id of targetIds) {
    const line = goods.get(id);
    if (!line || line.qty !== line.item.qty || line.item.returnedQty)
      throw new Error("Pilih barang yang ditagihkan penuh tanpa retur");
    const request = line.receipt.purchaseOrder.request;
    if (line.item.priceSource !== "BOSS_PURCHASE_TRUCK" && !request?.directUse && !["TRUCK", "MAINTENANCE_STOCK_REQUEST"].includes(request?.purpose))
      inventoryQty += line.qty;
    quantity += line.qty;
  }
  const perUnit = total / quantity;
  for (const id of targetIds) {
    const line = goods.get(id);
    targets.set(id, { sourceIds, total, quantity, perUnit, unitCost: line.unitPrice + perUnit });
  }
  // Direct truck purchases are already expensed, only warehouse goods need reclassification.
  return { targets, inventoryAmount: Math.round(inventoryQty * perUnit) };
}
module.exports = { stockItemWhere, isRepairService, allocateServices };
