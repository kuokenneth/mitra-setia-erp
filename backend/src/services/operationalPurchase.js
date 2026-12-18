const { postJournal, SYSTEM_ACCOUNTS } = require("./accounting");

// Consume only the newly received batch, even when older stock exists.
async function issueOperationalPurchase(tx, { batch, receipt, poNumber, userId, totalCost }) {
  const { id: batchId, locationId, itemId, receivedQty: qty, unitPrice } = batch;
  await tx.inventoryStock.update({
    where: { itemId_locationId: { itemId, locationId } },
    data: { qty: { decrement: qty } },
  });
  await tx.inventoryBatch.update({ where: { id: batchId }, data: { remainingQty: 0 } });
  const note = `Pemakaian operasional umum · ${poNumber} · ${receipt.number}`;
  const movement = await tx.stockMovement.create({
    data: { type: "OUT", itemId, qty, unitPrice, totalCost, fromLocationId: locationId, createdById: userId, note },
  });
  await tx.stockMovementBatchAllocation.create({ data: { movementId: movement.id, batchId, qty } });
  if (totalCost > 0) await postJournal(tx, {
    date: receipt.receivedAt, description: note, sourceType: "INVENTORY_USAGE",
    sourceId: movement.id, createdById: userId,
    lines: [
      { code: SYSTEM_ACCOUNTS.EXPENSE, debit: totalCost },
      { code: SYSTEM_ACCOUNTS.INVENTORY, credit: totalCost },
    ],
  });
}

module.exports = { issueOperationalPurchase };
