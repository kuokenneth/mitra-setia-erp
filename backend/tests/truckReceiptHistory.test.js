const test = require("node:test");
const assert = require("node:assert/strict");
const { prisma } = require("../src/prisma");
const router = require("../src/routes/trucks");

test("truck sparepart history excludes supplier IN before limiting, keeps usage and both return paths", async t => {
  const get = router.stack.find(l => l.route?.path === "/:id/spareparts").route.stack.at(-1).handle;
  const stub = (model, key, fn) => {
    const original = model[key];
    t.after(() => { model[key] = original; });
    model[key] = fn;
  };
  const assignments = prisma.truckSparePartAssignment;
  stub(assignments, "findMany", async () => []);
  stub(assignments, "findFirst", async () => null);
  for (const model of [assignments, prisma.stockMovement]) stub(model, "aggregate", async () => ({_sum:{}}));
  let query;
  stub(prisma.stockMovement, "findMany", async args => { query = args; return []; });
  for (const q of ["", "LEM"]) {
    await get({params:{id:"9813"},query:{q}}, {json(data) {
      assert.equal(data.rangeTotalCost,null);
    }});
    assert.equal(query.take,500);
    assert.deepEqual(query.where.OR, [
      {fromTruckId:"9813"},
      {type:{not:"IN"},OR:[{toTruckId:"9813"},{maintenance:{truckId:"9813"}}]},
      {type:"IN",maintenance:{truckId:"9813"},note:{startsWith:"RETURN_OF:"}},
    ]);
    assert.equal(Boolean(query.where.AND),Boolean(q));
  }
});

test("truck costs use inclusive WIB date filters and include direct purchases", async t => {
  const get = router.stack.find(l => l.route?.path === "/:id/spareparts").route.stack.at(-1).handle;
  const stub = (model, key, fn) => {
    const original = model[key];
    t.after(() => { model[key] = original; });
    model[key] = fn;
  };
  const units = prisma.truckSparePartAssignment;
  stub(units, "findMany", async () => []);
  stub(units, "findFirst", async () => null);
  stub(units, "aggregate", async () => ({_sum:{ installCost: 10 }}));
  stub(prisma.stockMovement, "findMany", async () => []);
  let start = "2026-11-30T17:00:00.000Z", end = "2026-12-01T16:59:59.999Z";
  stub(prisma.stockMovement, "aggregate", async ({where}) => {
    if (where.createdAt.lte) {
      assert.equal(where.createdAt.gte.toISOString(), start);
      assert.equal(where.createdAt.lte.toISOString(), end);
    }
    if (where.OR) {
      assert.deepEqual(where.OR[0], { type:"OUT", OR:[
        {maintenance:{truckId:"9813"}}, {maintenanceId:null,toTruckId:"9813"}
      ] });
      return {_sum:{totalCost:where.createdAt.lte ? 50 : 100}};
    }
    assert.equal(where.note.startsWith,"RETURN_OF:");
    return {_sum:{totalCost:5}};
  });
  let data;
  await get({params:{id:"9813"},query:{from:"2026-12-01",to:"2026-12-01"}},{json(r){data=r;}});
  assert.equal(data.rangeTotalCost,55);
  assert.equal(data.monthTotalCost,105);
  start = "2026-11-26T17:00:00.000Z";
  end = "2026-12-31T16:59:59.999Z";
  await get({params:{id:"9813"},query:{from:"2026-11-27",to:"2026-12-31"}},{json(r){data=r;}});
  assert.equal(data.rangeTotalCost,55);
});
