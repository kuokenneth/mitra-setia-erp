function separateDOs(trip) {
  return trip.purpose === "DELIVERY" && trip.orderAllocations.length > 1 &&
    trip.orderAllocations.every(a => a.order?.cargoCategory !== "MATERIAL") &&
    !trip.materialInvoices.some(i => i.destinationLocationId);
}

function orderQuantity(row, kg) {
  const unit = (row.unitSnap || "KG").trim().toUpperCase();
  if (unit === "TON") return kg / 1000;
  if (["SAK", "BAG", "ZAK"].includes(unit)) {
    if (!(row.kgPerSack > 0)) throw new Error("Berat per sak belum diisi");
    return kg / row.kgPerSack;
  }
  return kg;
}

async function finishDO(tx, trip, allocationId, kg, time, owner, receivedSackCount = null) {
  const row = trip.orderAllocations.find(a => a.id === allocationId);
  if (!row) throw new Error("Pilih satu DO untuk diselesaikan");
  if (row.actualWeightKg != null) throw new Error("Berat DO sudah dikonfirmasi");
  if (!["ARRIVED", "DISPATCHED"].includes(trip.status) ||
      (!owner && !row.destinationArrivedAt && trip.status !== "ARRIVED"))
    throw new Error("Trip belum tiba di tujuan DO");
  if (!Number.isFinite(kg) || kg <= 0) throw new Error("Berat DO wajib lebih dari nol");
  if (!time || time < trip.dispatchedAt || time > new Date()) throw new Error("Waktu selesai DO harus setelah keberangkatan dan tidak di masa depan");
  const arrival = row.destinationArrivedAt && row.destinationArrivedAt <= time ? row.destinationArrivedAt : time;
  const changed = await tx.tripOrderAllocation.updateMany({
    where: { id: row.id, tripId: trip.id, actualWeightKg: null },
    data: { receivedSackCount, actualWeightKg: kg, qtyActual: orderQuantity(row, kg), destinationArrivedAt: arrival, destinationCompletedAt: time },
  });
  if (!changed.count) throw new Error("DO sudah berubah. Muat ulang trip.");
  const others = trip.orderAllocations.filter(a => a.id !== row.id);
  const pending = others.filter(a => a.actualWeightKg == null);
  if (pending.length) {
    const arrived = pending.every(a => a.destinationArrivedAt || a.destinationCompletedAt);
    return { status: arrived ? "ARRIVED" : "DISPATCHED", phase: arrived ? "AT_DESTINATION" : "TO_DESTINATION",
      gpsArrivalCandidateAt: null, arrivedAt: arrived ? trip.arrivedAt || arrival : null, qtyActual: null };
  }
  const total = others.reduce((sum, a) => sum + a.actualWeightKg, kg);
  const counts = [...others.map(a => a.receivedSackCount), receivedSackCount];
  const totalSacks = counts.every(n => n != null) ? counts.reduce((sum, n) => sum + n, 0) : null;
  if (totalSacks > 2147483647) throw new Error("Total jumlah sak terlalu besar");
  return { status: "COMPLETED", receivedSackCount: totalSacks, phase: "COMPLETED", qtyActual: orderQuantity(trip, total),
    arrivedAt: new Date(Math.max(arrival, ...others.map(a => a.destinationArrivedAt))),
    completedAt: new Date(Math.max(time, ...others.map(a => a.destinationCompletedAt))) };
}

module.exports = { separateDOs, finishDO, orderQuantity };
