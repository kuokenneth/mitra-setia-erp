function serviceCost(job) {
  const serializedCost = (job.sparePartAssignments || []).reduce((sum, a) => {
   if (a.removedAt) return sum;
   const v = Number(a.installCost || 0);
   return sum + (Number.isFinite(v) ? v : 0);
  }, 0);
  const nonSerializedCost = (job.movements || []).reduce((sum, movement) => {
    if (movement.stockUnitId) return sum;
    const value = Number(movement.totalCost || 0);
    if (!Number.isFinite(value)) return sum;
    if (movement.type === "OUT") return sum + value;
    if (movement.type === "IN") {
      const note = String(movement.note || "");
      if (note.startsWith("RETURN_OF:")) return sum - value;
      if (note.startsWith("REPAIR_SECOND_OF:")) return sum + value;
    }
    return sum;
  }, 0);
  const totalCost = serializedCost + nonSerializedCost;

  const currency =
    job.sparePartAssignments?.find((a) => a.currency)?.currency || "IDR";
  return { totalCost, currency };
}

module.exports = { serviceCost };
