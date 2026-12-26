const { separateDOs, orderQuantity } = require("../utils/doCompletion");

class WeightConflict extends Error {}

async function correctWeight(tx, id, { qtyActual, previousWeight, allocationId }, user) {
  const order = { select: { cargoCategory: true, orderNo: true, deliveryOrderNo: true, unit: true } };
  const trip = await tx.trip.findUnique({
    where: { id },
    include: {
      order, truck: { select: { plateNumber: true } },
      orderAllocations: { include: { order } },
      materialInvoices: { select: { destinationLocationId: true } },
    },
  });
  if (!trip || trip.status !== "COMPLETED" || !["DELIVERY", "SINGLE_TRIP"].includes(trip.purpose))
    throw new WeightConflict("Hanya perjalanan selesai yang dapat dikoreksi.");
  const rows = trip.orderAllocations;
  if ([trip.cargoCategorySnap, trip.order?.cargoCategory, ...rows.map(a => a.order.cargoCategory)].includes("MATERIAL"))
    throw new WeightConflict("Berat material mengikuti Faktur Muatan.");
  const multi = rows.length > 1;
  const row = multi ? rows.find(a => a.id === allocationId) : rows[0];
  if (multi ? !separateDOs(trip) || !row || rows.some(a => a.actualWeightKg == null) : allocationId != null)
    throw new WeightConflict("Periksa kembali alokasi berat per DO.");
  const before = multi ? row.actualWeightKg : trip.qtyActual;
  if (before == null || before !== previousWeight) throw new WeightConflict("Berat sudah berubah. Muat ulang halaman.");
  if (before === qtyActual) return null;
  const orderId = row?.orderId || trip.orderId;
  const invoices = await tx.invoice.findMany({
    where: { status: { not: "VOID" }, OR: [
      { singleTripId: id }, { singleTripLines: { some: { tripId: id } } },
      ...(orderId ? [{ orderId, sourceType: "ORDER" }] : []),
    ] },
    select: { number: true, manualData: true },
  });
  const billed = invoices.find(invoice => {
    const ids = invoice.manualData?.orderTripIds;
    return !Array.isArray(ids) || !ids.length || ids.includes(id);
  });
  if (billed) throw new WeightConflict(`Berat terkunci oleh invoice ${billed.number}. Periksa invoice di Piutang.`);

  const unit = multi ? "KG" : trip.unitSnap || trip.order?.unit || "TON";
  const total = multi ? orderQuantity(trip, rows.reduce((kg, a) => kg + (a === row ? qtyActual : a.actualWeightKg), 0)) : qtyActual;
  const changed = await tx.trip.updateMany({
    where: { id, updatedAt: trip.updatedAt, status: "COMPLETED", qtyActual: trip.qtyActual },
    data: { qtyActual: total },
  });
  if (!changed.count) throw new WeightConflict("Data trip berubah. Muat ulang halaman.");
  if (row) {
    const kg = unit === "TON" ? qtyActual * 1000 : qtyActual;
    const data = multi || ["KG", "TON"].includes(unit)
      ? { actualWeightKg: kg, qtyActual: orderQuantity({ ...row, unitSnap: row.unitSnap || row.order.unit || unit }, kg) }
      : { qtyActual };
    await tx.tripOrderAllocation.update({ where: { id: row.id }, data });
  }
  const ref = row?.order || trip.order;
  const fmt = n => n.toLocaleString("id-ID", { maximumFractionDigits: 3 });
  return {
    event: "Perubahan berat tiba",
    title: [trip.truck?.plateNumber || trip.plateNumberSnap, ref?.orderNo || trip.tripNo, ref?.deliveryOrderNo].filter(Boolean).join(" · "),
    details: `${fmt(before)} → ${fmt(qtyActual)} ${unit} · Diubah oleh ${user.name || user.email || user.id} · ${new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB`,
    path: `/trips/${id}`, actionLabel: "Lihat perjalanan",
  };
}

module.exports = { correctWeight, WeightConflict };
