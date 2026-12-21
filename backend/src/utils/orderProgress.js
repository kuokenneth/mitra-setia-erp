// Order fulfilment figures shared by the order list and Mitra AI.
// Rules (unchanged from routes/orders.js):
// - CANCELLED trips never count.
// - "tripped" (dialokasikan) = qtyPlanned of every non-cancelled trip; the order's
//   remaining quantity follows allocations, not arrival weights.
// - delivered = COMPLETED trips, actual weight when recorded, otherwise planned.
// - in progress = planned qty of trips that are neither COMPLETED nor CANCELLED.
// - cargo loss = planned − actual on COMPLETED trips (never negative).
// Multi-stop trips are read from tripAllocations when present so a trip that
// serves several orders is counted once per order with that order's share.
// A confirmed DO contributes to this order even while the truck serves another DO.
function allocationStatus(allocation) {
  const status = allocation.trip?.status;
  return status !== "CANCELLED" && allocation.actualWeightKg != null && allocation.destinationCompletedAt
    ? "COMPLETED" : status;
}

// Legacy single-DO allocations sometimes copied planned weight into qtyActual.
// Never use the whole truck's weight for one stop of a shared trip.
function allocationActual(row, unit) {
  const trip = row.trip;
  const count = trip?._count?.orderAllocations ?? trip?.orderAllocations?.length;
  const u = String(row.unitSnap || unit || "").toUpperCase();
  if (u === "KG" || u === "TON") {
    if (row.actualWeightKg != null) return row.actualWeightKg / (u === "TON" ? 1000 : 1);
    if (count === 1 && trip.qtyActual != null && (!trip.unitSnap || trip.unitSnap.toUpperCase() === u)) return trip.qtyActual;
  }
  return row.qtyActual;
}

function shipmentRows(order) {
  return order?.tripAllocations?.length
    ? order.tripAllocations.map((allocation) => ({
      id: allocation.trip?.id,
      status: allocationStatus(allocation),
      qtyPlanned: allocation.qtyPlanned,
      qtyActual: allocationActual(allocation, order.unit),
    }))
    : (order?.trips || []);
}

function computeOrderProgress(order) {
  const total = typeof order?.qty === "number" ? order.qty : null;
  const rows = shipmentRows(order);
  const planned = (row) => (typeof row.qtyPlanned === "number" ? row.qtyPlanned : 0);
  const active = rows.filter((row) => row.status !== "CANCELLED");
  const tripped = active.reduce((sum, row) => sum + planned(row), 0);
  const delivered = rows
    .filter((row) => row.status === "COMPLETED")
    .reduce((sum, row) => sum + (typeof row.qtyActual === "number" ? row.qtyActual : planned(row)), 0);
  const inProgress = rows
    .filter((row) => !["COMPLETED", "CANCELLED"].includes(row.status))
    .reduce((sum, row) => sum + planned(row), 0);
  const cargoLoss = rows
    .filter((row) => row.status === "COMPLETED")
    .reduce((sum, row) => sum + Math.max(0, Number(row.qtyPlanned || 0) - Number(row.qtyActual ?? row.qtyPlanned ?? 0)), 0);
  const remaining = total == null ? null : Math.max(0, total - tripped);
  return { total, tripped, remaining, delivered, inProgress, cargoLoss };
}

module.exports = { allocationActual, allocationStatus, computeOrderProgress, shipmentRows };
