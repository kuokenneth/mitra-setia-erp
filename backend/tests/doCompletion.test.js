const test = require("node:test");
const assert = require("node:assert/strict");
const { separateDOs, finishDO } = require("../src/utils/doCompletion");
const { computeOrderProgress } = require("../src/utils/orderProgress");

function fixture() {
  const trip = { id: "trip", purpose: "DELIVERY", status: "ARRIVED", unitSnap: "KG",
    dispatchedAt: new Date("2025-01-01"), materialInvoices: [],
    orderAllocations: [{ id: "A", qtyPlanned: 20000 }, { id: "B", qtyPlanned: 10000 }] };
  const tx = { tripOrderAllocation: { updateMany: async ({ where, data }) => {
    Object.assign(trip.orderAllocations.find(a => a.id === where.id), data);
    return { count: 1 };
  } } };
  return { tx, trip };
}
const first = new Date("2025-01-02");
const last = new Date("2025-01-03");

test("individual DO weights and times survive final trip completion", async () => {
  const { tx, trip } = fixture();
  assert.ok(separateDOs(trip));
  Object.assign(trip, await finishDO(tx, trip, "A", 19940, first, false));
  assert.equal(trip.status, "DISPATCHED");
  assert.equal(trip.qtyActual, null);
  const [a,b] = trip.orderAllocations;
  assert.equal(b.qtyActual, undefined);
  assert.equal(computeOrderProgress({tripAllocations:[{...a,trip}]}).cargoLoss,60);
  await assert.rejects(finishDO(tx, trip, "A", 20000, last, true));
  await assert.rejects(finishDO(tx, trip, "B", 10000, last, false));
  trip.status = "ARRIVED";
  const result = await finishDO(tx, trip, "B", 9990, last, false);
  assert.equal(result.status, "COMPLETED");
  assert.equal(result.qtyActual, 29930);
  assert.deepEqual(result.completedAt,last);
  assert.equal(a.destinationCompletedAt,first);
  assert.equal(a.qtyActual,19940);
});

test("legacy planned weight requires confirmation, supports reverse entry and tons", async () => {
  const { tx, trip } = fixture();
  Object.assign(trip.orderAllocations[0], {destinationCompletedAt:last,qtyActual:20000,unitSnap:"TON"});
  Object.assign(trip,await finishDO(tx,trip,"B",10000,last,true));
  assert.equal(trip.status,"ARRIVED");
  const result=await finishDO(tx,trip,"A",19900,first,true);
  assert.equal(trip.orderAllocations[0].qtyActual,19.9);
  assert.equal(result.qtyActual,29900);
  assert.deepEqual(result.completedAt,last);
});

test("reject unknown DO, invalid weights and times, preserve single and material flows",async()=>{
  const {tx,trip}=fixture();
  for(const args of [["X",20,first],["A",0,first],["A",1,null],["A",1,new Date(0)],["A",1,new Date(Date.now()+60000)]])
    await assert.rejects(finishDO(tx,trip,...args));
  assert.equal(separateDOs({...trip,orderAllocations:[trip.orderAllocations[0]]}),false);
  trip.orderAllocations[1].order={cargoCategory:"MATERIAL"};
  assert.equal(separateDOs(trip),false);
});

test("received sacks stay separate per DO and are summed only when complete", async () => {
  const { tx, trip } = fixture();
  trip.orderAllocations[0].sackCount = 400;
  Object.assign(trip, await finishDO(tx, trip, "A", 19940, first, true, 399));
  assert.equal(trip.orderAllocations[0].sackCount, 400);
  assert.equal(trip.orderAllocations[0].receivedSackCount, 399);
  assert.equal(trip.orderAllocations[1].receivedSackCount, undefined);
  const result = await finishDO(tx, trip, "B", 9990, last, true, 200);
  assert.equal(result.receivedSackCount, 599);
  assert.equal(result.qtyActual, 29930);
});
