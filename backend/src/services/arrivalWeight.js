const { separateDOs, orderQuantity } = require("../utils/doCompletion");

class WeightConflict extends Error {}

const { completedAllocationWhere, orderCompletedLoads, weightKg, priceOrderDraft, priceTripGroup } = require("../utils/invoiceWeights");

function includesTrip(invoice, id) {
  const ids = invoice.manualData?.orderTripIds;
  return !Array.isArray(ids) || !ids.length || ids.includes(id);
}

async function syncDraftWeights(tx, invoices, trip, orderId) {
  let loads;
  for (const invoice of invoices) {
    if (invoice.status !== "DRAFT") continue;
    const fertilizer = invoice.sourceType === "ORDER"
      ? (trip.orderAllocations.find(a => a.orderId === orderId)?.order || trip.order)?.cargoCategory === "FERTILIZER"
      : trip.cargoCategorySnap === "FERTILIZER";
    const meta = fertilizer ? { ...invoice.manualData, freightWeightBasis: "initial" } : invoice.manualData || {};
    const tolerance = invoice.tolerancePercent ?? 0;
    const rate = invoice.ratePerKg ?? 0;
    let data;
    let lines;
    if (invoice.sourceType === "ORDER") {
      // Loss tolerance is pooled across the order, even when billed in parts.
      if (!includesTrip(invoice, trip.id) && (!tolerance || meta.freightWeightBasis || meta.billAtInitialWeight)) continue;
      if (!loads) {
        const order = await tx.order.findUnique({
          where: { id: orderId },
          select: {
            unit: true,
            trips: { where: { status: "COMPLETED" }, include: { truck: true } },
            tripAllocations: { where: completedAllocationWhere, include: {
              trip: { include: { _count: { select: { orderAllocations: true } }, truck: true } },
            } },
          },
        });
        loads = new Map(orderCompletedLoads(order).map(load => [load.id, load]));
      }
      const ids = meta.orderTripIds?.length ? meta.orderTripIds : meta.orderLoads?.map(load => load.id);
      if (!ids?.length || ids.some(id => !loads.has(id)))
        throw new WeightConflict(`Rincian trip pada draft ${invoice.number} tidak lengkap. Periksa di Piutang.`);
      const orderLoads = ids.map(id => loads.get(id));
      const deliveredQuantity = orderLoads.reduce((sum, load) => sum + load.actualKg, 0);
      const plannedQuantity = orderLoads.reduce((sum, load) => sum + load.plannedKg, 0);
      const { repriced, ...prices } = priceOrderDraft({
        ...invoice, plannedQuantity, deliveredQuantity, manualData: { ...meta, orderLoads },
      }, rate, tolerance);
      data = { ...prices, manualData: { ...meta, orderLoads: repriced,
        billingToKg: Number(meta.billingFromKg || 0) + deliveredQuantity } };
    } else if (invoice.sourceType === "SINGLE_TRIP_GROUP") {
      const kg = weightKg(trip);
      if (!kg) throw new WeightConflict("Satuan berat trip harus KG atau TON.");
      const updated = invoice.singleTripLines.map(line => line.tripId === trip.id ? { ...line, actualWeightKg: kg } : line);
      const group = priceTripGroup(updated, tolerance, trip.cargoCategorySnap === "CANGKANG", rate, meta.freightWeightBasis);
      lines = updated.map((line, i) => ({ id: line.id, data: { actualWeightKg: line.actualWeightKg, ...group.prices[i] } }));
      data = { ...(fertilizer && { manualData: meta }), deliveredQuantity: updated.reduce((sum, line) => sum + line.actualWeightKg, 0),
        billableQuantity: group.billableQuantity, cargoLossQuantity: group.cargoLossQuantity,
        subtotal: group.subtotal, contractSubtotal: group.subtotal, cargoLossAmount: 0 };
    } else if (invoice.sourceType === "SINGLE_TRIP") {
      // Legacy single trips have a fixed contract amount.
      data = { deliveredQuantity: weightKg(trip) };
    } else {
      throw new WeightConflict(`Periksa rincian draft ${invoice.number} di Piutang.`);
    }

    if (data.subtotal != null) {
      if (!rate && invoice.subtotal > 0) throw new WeightConflict(`Tarif draft ${invoice.number} tidak tersedia.`);
      data.tax = meta.taxRate == null ? invoice.tax : Math.round(data.subtotal * meta.taxRate / 100);
      data.discount = meta.pph23Rate == null ? invoice.discount : Math.round(data.subtotal * meta.pph23Rate / 100);
      data.total = data.subtotal - data.tax;
      if (rate && data.total <= 0) throw new WeightConflict(`Total draft ${invoice.number} harus positif.`);
    }
    const result = await tx.invoice.updateMany({
      where: { id: invoice.id, updatedAt: invoice.updatedAt, status: "DRAFT", payments: { none: {} } }, data,
    });
    if (!result.count) throw new WeightConflict(`Invoice ${invoice.number} sudah berubah. Muat ulang halaman.`);
    for (const line of lines || []) await tx.singleTripInvoiceLine.update({ where: { id: line.id }, data: line.data });
  }
}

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
    include: { singleTripLines: true },
  });
  const billed = invoices.find(invoice => invoice.status !== "DRAFT" && includesTrip(invoice, id));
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
  await syncDraftWeights(tx, invoices, { ...trip, id, qtyActual: total }, orderId);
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
