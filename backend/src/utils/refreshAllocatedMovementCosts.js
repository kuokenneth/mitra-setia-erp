const { roundUnitPrice } = require("./unitPrice");

async function refreshAllocatedMovementCosts(tx, batchId) {
  const allocations = await tx.stockMovementBatchAllocation.findMany({
    where: { batchId },
    select: { movementId: true },
    distinct: ["movementId"],
  });
  for (const { movementId } of allocations) {
    const movement = await tx.stockMovement.findUnique({
      where: { id: movementId },
      include: { batchAllocations: { include: { batch: { select: { unitPrice: true } } } } },
    });
    if (!movement || movement.note?.startsWith("Retur pembelian ")) continue;
    const allocatedQty = movement.batchAllocations.reduce((sum, allocation) => sum + Number(allocation.qty), 0);
    if (allocatedQty + 0.000001 < Number(movement.qty)) continue;
    const fullyPriced = movement.batchAllocations.every(allocation => allocation.batch.unitPrice != null);
    const totalCost = fullyPriced
      ? Math.round(movement.batchAllocations.reduce((sum, allocation) => sum + Number(allocation.qty) * Number(allocation.batch.unitPrice), 0))
      : null;
    const unitPrice = totalCost == null || Number(movement.qty) <= 0 ? null : roundUnitPrice(movement.batchAllocations.reduce((sum, allocation) => sum + Number(allocation.qty) * Number(allocation.batch.unitPrice), 0) / Number(movement.qty));
    await tx.stockMovement.update({ where: { id: movement.id }, data: { totalCost, unitPrice } });

    const returns = await tx.stockMovement.findMany({
      where: { type: "IN", note: { startsWith: `RETURN_OF:${movement.id}` } },
      select: { id: true, qty: true },
    });
    for (const returned of returns) {
      await tx.stockMovement.update({
        where: { id: returned.id },
        data: { unitPrice, totalCost: unitPrice == null ? null : Math.round(Number(returned.qty) * unitPrice) },
      });
    }
  }
}

module.exports = { refreshAllocatedMovementCosts };
