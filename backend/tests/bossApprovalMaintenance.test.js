const test = require("node:test");
const assert = require("node:assert/strict");
const { prisma } = require("../src/prisma");

test("owner approval links each existing issue only to its truck's open service", async t => {
  t.mock.method(require("../src/services/accounting"), "postJournal", async () => {});
  t.mock.method(require("../src/utils/documentNumber"), "nextDailyNumber", async () => "test");
  const router = require("../src/routes/purchasing");
  const review = router.stack.find(l => l.route?.path === "/boss-purchases/:id/review").route.stack.at(-1).handle;
  const items = ["8986", "8152", null].map(truckId => ({
    kind: "GOODS", itemId: "kit", qty: 1, unitPrice: 100, serials: [], truckId, plateNumber: truckId,
  }));
  const movements = [];
  const create = async ({ data }) => ({ ...data, id: "test" });
  const update = async () => {};
  const tx = {
    bossPurchaseReceipt: {
      updateMany: async () => ({ count: 1 }), update,
      findUniqueOrThrow: async () => ({ payload: { items, locationId: "store", receivedDate: "2026-12-23", proof: { url: "test", mimeType: "image/jpeg" } } }),
    },
    truck: { findMany: async ({select}) => {
      assert.deepEqual(select.maintenances.where, { status: "OPEN" });
      return [{ id: "8986", plateNumber: "8986", maintenances: [{ id: "job", title: "repair" }] },
        { id: "8152", plateNumber: "8152", maintenances: [] }];
    } },
    purchaseRequest: {create}, purchaseOrder: {create, update, findUnique: async () => ({
      status: "SENT_TO_SUPPLIER", tax: 0, shippingCost: 0, discount: 0,
      items: items.map(row => ({ ...row, id: row.purchaseOrderItemId, receivedQty: 0, item: {unit:"SET",name:"kit"} })),
    })},
    goodsReceipt: {create}, goodsReceiptItem: {create}, inventoryBatch: {create, update},
    inventoryStock: {upsert:update, update}, purchaseOrderItem: {update, findMany: async () => []},
    truckPartStock: {findUnique: async () => null, upsert:update}, stockMovementBatchAllocation: {create},
    stockMovement: {create: async args => { movements.push(args.data); return create(args); }},
  };
  const original = prisma.$transaction;
  t.after(() => { prisma.$transaction = original; });
  prisma.$transaction = async run => run(tx);
  const res = { status(){ return this; }, json(body){ this.body = body; } };
  await review({user:{id:"owner"},params:{id:"entry"},body:{decision:"approve"}},res);
  assert.ok(res.body.ok, res.body.error);
  assert.equal(movements.length, 5);
  assert.deepEqual(movements.filter(m=>m.type==="OUT").map(m=>[m.toTruckId,m.maintenanceId]), [["8986","job"],["8152",null]]);
});
