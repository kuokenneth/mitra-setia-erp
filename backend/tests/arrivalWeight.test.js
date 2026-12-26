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
