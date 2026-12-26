const test = require("node:test");
const assert = require("node:assert/strict");
const { correctWeight } = require("../src/services/arrivalWeight");

function fixture() {
  const order = { orderNo: "ORD-1", unit: "KG" };
  const trip = { purpose: "DELIVERY", status: "COMPLETED", plateNumberSnap: "BK 8151 ET",
    unitSnap: "KG", qtyActual: 29970, order, materialInvoices: [],
    orderAllocations: [{ id: "a", orderId: "o", order, unitSnap: "KG", qtyActual: 29970 }] };
  const invoices = [];
  const tx = {
    trip: { findUnique: async () => trip, updateMany: async ({ data }) => {
      Object.assign(trip, data);
      return { count: 1 };
    } },
    invoice: { findMany: async () => invoices },
    tripOrderAllocation: { update: async ({ where, data }) =>
      Object.assign(trip.orderAllocations.find(a => a.id === where.id), data) },
  };
  const save = (qtyActual, previousWeight = 29970, allocationId) =>
    correctWeight(tx, "t", { qtyActual, previousWeight, allocationId }, { name: "Kenneth" });
  return { save, trip, tx, invoices };
}

test("correction updates allocation, notifies with before/after and rejects stale retries", async () => {
  const { save, trip } = fixture();
  assert.equal(await save(29970), null);
  const notice = await save(29990);
  assert.match(notice.details, /29.970 → 29.990 KG.*Kenneth/);
  assert.match(notice.title, /BK 8151 ET/);
  assert.equal(notice.path, "/trips/t");
  assert.equal(trip.qtyActual, 29990);
  assert.equal(trip.orderAllocations[0].qtyActual, 29990);
  await assert.rejects(save(30000), /berubah/);
});

test("multiple DOs require selection and keep other weights intact", async () => {
  const { save, trip } = fixture();
  trip.unitSnap = "TON";
  trip.orderAllocations[0].actualWeightKg = 19970;
  trip.orderAllocations.push({ id: "b", actualWeightKg: 10000, order: {} });
  await assert.rejects(save(30000), /alokasi/);
  await save(19950, 19970, "a");
  assert.equal(trip.qtyActual, 29.95);
  assert.equal(trip.orderAllocations[1].actualWeightKg, 10000);
});

test("protect billed trips, material and concurrent updates", async () => {
  const { save, trip, invoices, tx } = fixture();
  invoices.push({ number: "INV1", manualData: { orderTripIds: ["t"] } });
  await assert.rejects(save(30000), /INV1/);
  invoices[0].manualData.orderTripIds = ["another"];
  trip.cargoCategorySnap = "MATERIAL";
  await assert.rejects(save(30000), /Faktur/);
  trip.cargoCategorySnap = null;
  tx.trip.updateMany = async () => ({ count: 0 });
  await assert.rejects(save(30000), /berubah/);
  assert.equal(trip.orderAllocations[0].qtyActual, 29970);
});

function draftFixture() {
  const fixtureData = fixture();
  const { trip, tx, invoices } = fixtureData;
  trip.id = "t";
  trip.orderAllocations[0].qtyPlanned = 30000;
  tx.order = { findUnique: async () => ({
    unit: "KG", tripAllocations: [{ ...trip.orderAllocations[0], trip }],
  }) };
  const invoice = {
    id: "inv", number: "INV-1", sourceType: "ORDER", status: "DRAFT", updatedAt: new Date(),
    ratePerKg: 100, tax: 0, discount: 0, notes: "keep",
    manualData: { orderTripIds: ["t"], taxRate: 1, pph23Rate: 2, receipt: "R1" },
  };
  invoices.push(invoice);
  tx.invoice.updateMany = async ({ where, data }) => {
    assert.equal(where.status, "DRAFT");
    assert.equal(where.updatedAt, invoice.updatedAt);
    assert.deepEqual(where.payments, { none: {} });
    Object.assign(invoice, data);
    return { count: 1 };
  };
  return { ...fixtureData, invoice };
}

test("arrival correction reprices the stored order load, loss and deductions", async () => {
  const { invoice, save } = draftFixture();
  const notice = await save(29990);
  assert.equal(invoice.deliveredQuantity, 29990);
  assert.equal(invoice.manualData.orderLoads[0].actualKg, 29990);
  assert.equal(invoice.manualData.orderLoads[0].quantityKg, 29990);
  assert.equal(invoice.cargoLossQuantity, 10);
  assert.equal(invoice.cargoLossAmount, 1000);
  assert.equal(invoice.subtotal, 2999000);
  assert.equal(invoice.tax, 29990);
  assert.equal(invoice.discount, 59980);
  assert.equal(invoice.total, 2969010);
  assert.equal(invoice.manualData.receipt, "R1");
  assert.equal(invoice.notes, "keep");
  assert.match(notice.details, /29.990/);
});

test("draft keeps its freight basis or tolerance, also before pricing", async () => {
  const { invoice, save } = draftFixture();
  invoice.tolerancePercent = 1;
  await save(29900);
  assert.equal(invoice.billableQuantity, 30000);
  invoice.manualData.freightWeightBasis = "final";
  await save(30100, 29900);
  assert.equal(invoice.billableQuantity, 30100);
  invoice.manualData.freightWeightBasis = "initial";
  await save(29800, 30100);
  assert.equal(invoice.billableQuantity, 30000);
  const fresh = draftFixture();
  fresh.invoice.ratePerKg = null;
  await fresh.save(29980);
  assert.equal(fresh.invoice.total, 0);
  assert.equal(fresh.invoice.deliveredQuantity, 29980);
});

test("cangkang correction switches the billing column for the entire group", async () => {
  const { invoice, trip, tx, save } = draftFixture();
  Object.assign(trip, { purpose: "SINGLE_TRIP", cargoCategorySnap: "CANGKANG", orderAllocations: [] });
  invoice.sourceType = "SINGLE_TRIP_GROUP";
  invoice.singleTripLines = [
    { id: "1", tripId: "t", plannedWeightKg: 30000, actualWeightKg: 29970 },
    { id: "2", tripId: "b", plannedWeightKg: 20000, actualWeightKg: 20020 },
  ];
  tx.singleTripInvoiceLine = { update: async ({ where, data }) =>
    Object.assign(invoice.singleTripLines.find(line => line.id === where.id), data) };
  await save(29995);
  assert.equal(invoice.deliveredQuantity, 50015);
  assert.equal(invoice.billableQuantity, 50000);
  assert.equal(invoice.subtotal, 5000000);
  assert.deepEqual(invoice.singleTripLines.map(line => line.amount), [3000000, 2000000]);
});

test("sent or paid invoices and concurrent draft edits block the correction", async () => {
  for (const status of ["SENT", "PARTIALLY_PAID", "PAID"]) {
    const { invoice, save, trip } = draftFixture();
    invoice.status = status;
    await assert.rejects(save(29990), /terkunci/);
    assert.equal(trip.qtyActual, 29970);
  }
  const { tx, save } = draftFixture();
  tx.invoice.updateMany = async () => ({ count: 0 });
  await assert.rejects(save(29990), /sudah berubah/);
});

test("fertilizer bills full dispatch weight even above tolerance and after a final-weight print setting", async () => {
  const { invoice, trip, save } = draftFixture();
  trip.order.cargoCategory = "FERTILIZER";
  trip.orderAllocations[0].qtyPlanned = 200000;
  invoice.tolerancePercent = 0.3;
  invoice.ratePerKg = 636;
  invoice.manualData.taxRate = 0;
  invoice.manualData.freightWeightBasis = "final";
  await save(198990);
  assert.equal(invoice.billableQuantity, 200000);
  assert.equal(invoice.deliveredQuantity, 198990);
  assert.equal(invoice.manualData.orderLoads[0].quantityKg, 200000);
  assert.equal(invoice.manualData.orderLoads[0].basis.lossKg, 1010);
  assert.equal(invoice.total, 127200000);
  assert.equal(invoice.cargoLossAmount, 0);
  assert.equal(invoice.manualData.freightWeightBasis, "initial");
});
