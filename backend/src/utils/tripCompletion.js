// Material orders use their invoice stops, not a second unloading step.
function canFinishStops(trip) {
  const pending = [
    ...trip.orderAllocations.filter(a => a.order?.cargoCategory !== "MATERIAL"),
    ...trip.materialInvoices.filter(i => i.destinationLocationId),
  ].filter(stop => !stop.destinationCompletedAt);
  return !pending.length || (trip.status === "ARRIVED" &&
    (pending.length === 1 || pending.every(stop => stop.destinationArrivedAt)));
}

module.exports = { canFinishStops };
