const test = require("node:test");
const assert = require("node:assert/strict");
const { prisma } = require("../src/prisma");
const router = require("../src/routes/maintenance");
const link = router.stack.find(layer => layer.route?.path === "/:id/direct-purchases").route.stack.at(-1).handle;

test("link only existing truck issues to an open service without posting new stock", async t => {
  let status = "OPEN";
  let updated = 0;
  let count = 3;
  const tx = {
    truckMaintenance: { findUnique: async () => ({ id: "service", truckId: "9813", status }) },
    stockMovement: { updateMany: async ({ where, data }) => {
      updated++;
      assert.equal(where.type, "OUT");
      assert.equal(where.toTruckId, "9813");
      assert.equal(where.maintenanceId, null);
      assert.equal(where.stockUnitId, null);
      assert.deepEqual(where.batchAllocations.some.batch.goodsReceiptItem, { priceSource: "BOSS_PURCHASE_TRUCK", returnedQty: 0 });
      assert.deepEqual(where.id.in, ["a", "b", "c"]);
      assert.deepEqual(data, { maintenanceId: "service" });
      return { count };
    } },
  };
  const original = prisma.$transaction;
  t.after(() => { prisma.$transaction = original; });
  prisma.$transaction = run => run(tx);
  const submit = async (role, movementIds = ["a", "b", "c"]) => {
    const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    await link({ user: { role }, params: { id: "service" }, body: { movementIds } }, res);
    return res.code || res.body.linked;
  };
  assert.equal(await submit("DRIVER"), 403);
  assert.equal(await submit("OWNER", ["a", "a"]), 400);
  assert.equal(await submit("OWNER"), 3);
  count = 2;
  assert.equal(await submit("OWNER"), 409);
  status = "DONE";
  assert.equal(await submit("OWNER"), 409);
  assert.equal(updated, 2);
});
