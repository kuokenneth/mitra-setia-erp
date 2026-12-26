const { allocationActual } = require("./orderProgress");
const printOptions = require("./invoicePrintOptions");

// A shared truck may still be delivering another DO after this allocation is confirmed.
const completedAllocationWhere = {
  OR: [
    { trip: { status: "COMPLETED" } },
    {
      trip: { status: { not: "CANCELLED" } },
      destinationCompletedAt: { not: null },
      actualWeightKg: { not: null },
    },
  ],
};
function orderCompletedLoads(order) {
  const rows = order?.tripAllocations?.length
    ? order.tripAllocations.map(row => ({
        id: row.trip?.id,
        tripNo: row.trip?.tripNo,
        plateNumber: row.trip?.truck?.plateNumber || row.trip?.plateNumberSnap,
        completedAt: row.destinationCompletedAt ?? row.trip?.completedAt,
        plannedKg: quantityKg(row.qtyPlanned ?? row.qtyActual, row.unitSnap || order.unit),
        actualKg: quantityKg(allocationActual(row, order.unit) ?? row.qtyPlanned, row.unitSnap || order.unit),
      }))
    : (order?.trips || []).map(trip => ({
        id: trip.id,
        tripNo: trip.tripNo,
        plateNumber: trip.truck?.plateNumber || trip.plateNumberSnap,
        completedAt: trip.completedAt,
        plannedKg: quantityKg(trip.qtyPlanned ?? trip.qtyActual, trip.unitSnap || order.unit),
        actualKg: quantityKg(trip.qtyActual ?? trip.qtyPlanned, trip.unitSnap || order.unit),
      }));
  const loads = rows.filter(row => row.id && row.plannedKg > 0);
  const basis = {
    plannedKg: loads.reduce((sum, row) => sum + row.plannedKg, 0),
    lossKg: loads.reduce((sum, row) => sum + Math.max(0, row.plannedKg - row.actualKg), 0),
  };
  return priceOrderLoads(loads, basis, order.customer?.cargoLossTolerancePercent || 0, order.cargoCategory);
}

// Pool tolerance across completed allocations before filtering billed/selected trucks.
// Share only the excess among trucks with losses, keeping overweight capped at plan.
function priceOrderLoads(loads, basis, tolerance, category) {
  // Fertilizer customers settle losses separately, even above tolerance.
  if (category === "FERTILIZER") return loads.map(load => ({ ...load, basis, quantityKg: load.plannedKg }));
  const excess = Math.max(0, basis.lossKg - basis.plannedKg * tolerance / 100);
  const fraction = basis.lossKg ? excess / basis.lossKg : 0;
  return loads.map(load => ({
    ...load, basis,
    quantityKg: load.plannedKg - Math.max(0, load.plannedKg - load.actualKg) * fraction,
  }));
}


function quantityKg(qty, unit) {
  const value = Number(qty);
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (String(unit || "").toUpperCase() === "TON") return value * 1000;
  if (String(unit || "").toUpperCase() === "KG") return value;
  return 0;
}

function weightKg(trip, field = "qtyActual") {
  const qty = Number(trip?.[field]);
  const unit = String(trip?.unitSnap || "").toUpperCase();
  return quantityKg(qty, unit);
}

// Cangkang uses one weighing column for the entire invoice, including overweight trips.
function priceTripGroup(lines, tolerancePercent, isCangkang, ratePerKg = 0, freightBasis) {
  const weights = lines.map(line => billingWeight(line.plannedWeightKg ?? line.actualWeightKg, line.actualWeightKg, tolerancePercent));
  const planned = weights.reduce((sum, w) => sum + w.planned, 0);
  const actual = weights.reduce((sum, w) => sum + w.actual, 0);
  let billableQuantity = 0;
  let subtotal = 0;
  const prices = weights.map(w => {
    const billableWeightKg = freightBasis === "initial" ? w.planned
      : freightBasis === "final" ? w.actual : isCangkang ? (planned <= actual ? w.planned : w.actual) : w.billable;
    billableQuantity += billableWeightKg;
    // Round once on the invoice and allocate any rounding difference to the lines.
    const amount = freightBasis || isCangkang ? Math.round(billableQuantity * ratePerKg) - subtotal : Math.round(billableWeightKg * ratePerKg);
    subtotal += amount;
    return { ratePerKg, amount, billableWeightKg, cargoLossWeightKg: w.loss, tolerancePercent };
  });
  const cargoLossQuantity = freightBasis ? 0 : isCangkang ? billingWeight(planned, actual, tolerancePercent).claimableLoss
    : weights.reduce((sum, w) => sum + w.claimableLoss, 0);
  return { prices, billableQuantity, cargoLossQuantity, subtotal };
}

function billingWeight(plannedKg, actualKg, tolerancePercent) {
  const planned = Math.max(0, Number(plannedKg || 0));
  const actual = Math.max(0, Number(actualKg || 0));
  const loss = Math.max(0, planned - actual);
  const tolerance = Math.max(0, Number(tolerancePercent || 0));
  const toleranceWeight = planned * tolerance / 100;
  const claimableLoss = Math.max(0, loss - toleranceWeight);
  const withinTolerance = claimableLoss <= 1e-9;
  return { planned, actual, loss, tolerance, toleranceWeight, claimableLoss, withinTolerance, billable: Math.max(0, planned - claimableLoss) };
}


function priceOrderDraft(invoice, ratePerKg, requestedTolerance) {
  let repriced = null;
  const plannedKg = Number(invoice.plannedQuantity || invoice.billableQuantity || invoice.deliveredQuantity || 0);
  const actualKg = Number(invoice.deliveredQuantity || invoice.billableQuantity || 0);
  const tolerancePercent = requestedTolerance;
  const savedLoads = invoice.manualData?.orderLoads;
  const basis = savedLoads?.[0]?.basis;
  const freightBasis = invoice.order?.cargoCategory === "FERTILIZER" ? "initial" : invoice.manualData?.freightWeightBasis;
  const billAtInitialWeight = !freightBasis && invoice.sourceType === "ORDER" && invoice.manualData?.billAtInitialWeight === true;
  if (freightBasis && savedLoads?.length) {
    repriced = printOptions.orderLoadsForFreightBasis(savedLoads, freightBasis);
  } else if (basis) {
    repriced = billAtInitialWeight
      ? savedLoads.map(load => ({ ...load, quantityKg: load.plannedKg }))
      : priceOrderLoads(savedLoads, basis, tolerancePercent);
  }
  const billable = billAtInitialWeight || freightBasis === "initial" ? plannedKg
    : repriced ? repriced.reduce((sum, row) => sum + row.quantityKg, 0) : Number(invoice.billableQuantity ?? actualKg);
  const billing = { billable, claimableLoss: freightBasis ? 0 : Math.max(0, plannedKg - billable) };
  const subtotal = Math.round(billing.billable * ratePerKg);
  const contractSubtotal = Math.round(plannedKg * ratePerKg);
  const cargoLossAmount = freightBasis ? 0 : Math.max(0, contractSubtotal - subtotal);
  return { repriced, subtotal, contractSubtotal, cargoLossAmount, plannedQuantity: plannedKg,
    deliveredQuantity: actualKg, billableQuantity: billing.billable, cargoLossQuantity: billing.claimableLoss };
}

module.exports = { completedAllocationWhere, orderCompletedLoads, quantityKg, weightKg, billingWeight,
  priceTripGroup, priceOrderLoads, priceOrderDraft };
