const { restoreReturnedBatches } = require("../utils/restoreReturnedBatches");
const { roundUnitPrice } = require("../utils/unitPrice");
const { postJournal, SYSTEM_ACCOUNTS } = require("./accounting");

const quantity = n => Number(n.toFixed(9));

// Shared by the history screen and the serializable write transaction.
async function directReturnOptions(db, rows) {
  const candidates = rows.filter(m => m.type === "OUT" && !m.maintenanceId && !m.stockUnitId &&
    !m.item.isSerialized && m.fromLocationId && !m.fromTruckId && !m.toLocationId &&
    m.totalCost != null && m.totalCost >= 0 && m.qty > 0 &&
    !/^(Retur pembelian |Pengiriman darurat |Pembelian langsung untuk )/.test(m.note || ""));
  const options = new Map();
  if (!candidates.length) return options;
  const ids = candidates.map(m => m.id);
  const [journals, returns, stocks, allocations] = await Promise.all([
    db.journalEntry.findMany({ where: { sourceType: "INVENTORY_USAGE", sourceId: { in: ids } }, select: { sourceId: true, status: true } }),
    db.stockMovement.findMany({ where: { type: "IN", maintenanceId: null, itemId: { in: candidates.map(m => m.itemId) },
      OR: ids.map(id => ({ note: { startsWith: `RETURN_OF:${id} ` } })) }, select: { qty: true, totalCost: true, note: true } }),
    db.truckPartStock.findMany({ where: { OR: candidates.filter(m => m.toTruckId).map(m => ({ truckId: m.toTruckId, itemId: m.itemId })) } }),
    db.stockMovementBatchAllocation.findMany({ where: { movementId: { in: ids } }, include: { batch: { select: { unitPrice: true } } }, orderBy: { id: "asc" } }),
  ]);
  for (const m of candidates) {
    const journal = journals.find(j => j.sourceId === m.id);
    const batches = allocations.filter(a => a.movementId === m.id);
    if (journal ? journal.status !== "POSTED" : m.totalCost !== 0 || !batches.length) continue;
    const prior = returns.filter(r => r.note.startsWith(`RETURN_OF:${m.id} `));
    const used = quantity(prior.reduce((sum, r) => sum + r.qty, 0));
    const credit = prior.reduce((sum, r) => sum + r.totalCost, 0);
    const stock = stocks.find(s => s.truckId === m.toTruckId && s.itemId === m.itemId);
    const available = Math.min(quantity(m.qty - used), m.toTruckId ? stock?.qty || 0 : m.qty);
    if (available > 0) options.set(m.id, { available, used, credit, stock, batches });
  }
  return options;
}

async function returnDirectStock(tx, movementId, qty, reason, createdById) {
  if (!Number.isFinite(qty) || qty < 0.000001 || !reason || reason.length > 500) throw new Error("Isi jumlah dan alasan pengembalian (maksimal 500 karakter).");
  const m = await tx.stockMovement.findUnique({ where: { id: movementId }, include: { item: true, toTruck: true } });
  const option = m && (await directReturnOptions(tx, [m])).get(m.id);
  if (!option || qty > option.available) throw new Error("Stok tidak tersedia untuk dikembalikan sebanyak itu. Muat ulang riwayat barang.");
  const { used, credit, stock, batches } = option;
  const restored = await restoreReturnedBatches(tx, m, qty, used);
  const value = restored.reduce((sum, row) => sum + row.qty *
    (batches.find(a => a.batchId === row.batchId)?.batch.unitPrice ?? m.unitPrice), 0);
  // The last return absorbs rounding from previous partial returns.
  const remainingCost = m.totalCost - credit;
  const totalCost = qty === quantity(m.qty - used) ? remainingCost : Math.min(remainingCost, Math.round(value));
  if (totalCost < 0) throw new Error("Nilai pengembalian melebihi biaya pemakaian.");
  if (stock) {
    const left = quantity(stock.qty - qty);
    const unitPrice = left && stock.unitPrice != null
      ? roundUnitPrice(Math.max(0, stock.qty * stock.unitPrice - value) / left) : null;
    await tx.truckPartStock.update({ where: { truckId_itemId: { truckId: m.toTruckId, itemId: m.itemId } }, data: { qty: left, unitPrice } });
  }
  const itemId = m.itemId, locationId = m.fromLocationId;
  await tx.inventoryStock.upsert({ where: { itemId_locationId: { itemId, locationId } }, create: { itemId, locationId, qty }, update: { qty: { increment: qty } } });
  const origin = m.toTruck?.plateNumber || "operasional umum / kantor";
  const returned = await tx.stockMovement.create({ data: {
    type: "IN", itemId, qty, createdById, toLocationId: locationId, fromTruckId: m.toTruckId,
    unitPrice: roundUnitPrice(value / qty), totalCost, batchAllocations: { create: restored },
    note: `RETURN_OF:${m.id} · Pengembalian dari ${origin} · Alasan: ${reason}`,
  } });
  if (totalCost) await postJournal(tx, {
    date: returned.createdAt, description: `Pengembalian ${m.item.name} dari ${origin}`,
    sourceType: "INVENTORY_RETURN", sourceId: returned.id, createdById,
    lines: [{ code: SYSTEM_ACCOUNTS.INVENTORY, debit: totalCost }, { code: SYSTEM_ACCOUNTS.EXPENSE, credit: totalCost }],
  });
  return returned;
}

module.exports = { directReturnOptions, returnDirectStock };
