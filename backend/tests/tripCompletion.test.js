const test = require("node:test");
const assert = require("node:assert/strict");
const { canFinishStops } = require("../src/utils/tripCompletion");

const arrived = { destinationArrivedAt: new Date() };
const trip = { status: "ARRIVED", orderAllocations: [arrived], materialInvoices: [] };

test("final arrival allows completion without a separate unloading event", () => {
  assert.equal(canFinishStops(trip), true);
  assert.equal(canFinishStops({ ...trip, status: "DISPATCHED" }), false);
  assert.equal(canFinishStops({ ...trip, orderAllocations: [{ destinationCompletedAt: new Date() }, arrived] }), true);
});

test("unvisited order and material stops keep the trip open", () => {
  assert.equal(canFinishStops({ ...trip, orderAllocations: [arrived, {}] }), false);
  assert.equal(canFinishStops({ ...trip, materialInvoices: [{ destinationLocationId: "next" }] }), false);
});

test("material invoice is the unloading stop for a material order", () => {
  assert.equal(canFinishStops({ ...trip, orderAllocations: [{ order: { cargoCategory: "MATERIAL" } }],
    materialInvoices: [{ ...arrived, destinationLocationId: "last" }, { destinationLocationId: null }] }), true);
});
