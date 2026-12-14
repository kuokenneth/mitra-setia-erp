export function allocationOptions(rows, repairs, form) {
  const sources = repairs.map(row => ({ id: row.id, name: row.item?.name, ref: row.maintenance?.number, amount: Number(row.totalCost) }));
  const targets = [];
  for (const { item, receipt } of rows) {
    if (item.sharedService || item.serviceShare) continue;
    const poi = item.purchaseOrderItem;
    const product = poi.item;
    const qty = Number(form.itemQuantities[item.id]);
    const price = Number(form.itemPrices[item.id]);
    const row = { id: item.id, name: product.name, ref: receipt.number, qty, price, unit: product.unit };
    if (product.unit === "JASA" && product.sku?.startsWith("JASA_REPAIR_") && !product.isSerialized) {
      if (item.priceSource !== "BOSS_PURCHASE_TRUCK") sources.push({ ...row, amount: Math.round(qty * price) });
    } else if (product.unit !== "JASA" && !poi.partRepairId && !poi.tireRetreadId) {
      targets.push({ ...row, disabled: qty !== item.qty || !!item.returnedQty });
    }
  }
  const selection = form.serviceAllocation;
  const chosen = sources.filter(row => selection?.sourceIds.includes(row.id));
  const goods = targets.filter(row => !row.disabled && selection?.targetIds.includes(row.id));
  const total = chosen.reduce((sum, row) => sum + row.amount, 0);
  const qty = goods.reduce((sum, row) => sum + row.qty, 0);
  const valid = !selection || (total > 0 && qty > 0 && chosen.length === selection.sourceIds.length && goods.length === selection.targetIds.length);
  return { sources, targets, valid, total, qty, perUnit: qty ? total / qty : 0 };
}
