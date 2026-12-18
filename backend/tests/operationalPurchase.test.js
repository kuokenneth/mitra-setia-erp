const test = require("node:test");
const assert = require("node:assert/strict");
const { prisma } = require("../src/prisma");
const router = require("../src/routes/purchasing");

async function post(path, body) {
  const handler = router.stack.find(layer => layer.route?.path === path && layer.route.methods.post).route.stack.at(-1).handle;
  let result;
  await handler({ body, user: { id: "owner", role: "OWNER" } }, { status() { return this; }, json(value) { result = value; } });
  assert.ok(result.ok, result.error);
  return result;
}

for (const purpose of ["STOCK", "TRUCK", "OPERATIONAL"]) {
  test("PO langsung dan penerimaan sebagian " + purpose, async t => {
    const item = { id: "part", unit: "PCS", name: "Baut", isSerialized: false };
    const truck = { id: "truck", plateNumber: "BK" };
    const mock = (obj, key, fn) => {
      const original = obj[key];
      t.after(() => { obj[key] = original; });
      obj[key] = fn;
    };
    mock(prisma.item, "findMany", () => [item]);
    mock(prisma.item, "findFirst", () => null);
    mock(prisma.supplier, "findUnique", () => ({ id: "supplier" }));
    mock(prisma.truck, "findUnique", () => truck);
    const table = { findFirst: () => null, create: ({ data }) => ({ ...data, id: "created" }) };
    let balance = 7;
    const movements = [], journals = [], allocations = [];
    const tx = {
      purchaseRequest: table, purchaseOrder: { ...table, update: () => {} },
      truck: { findUnique: () => truck },
      goodsReceipt: table, goodsReceiptItem: table,
      purchaseOrderItem: { update: () => {}, findMany: () => [{ qty: 5, receivedQty: 2 }] },
      inventoryStock: { upsert: ({ update }) => balance += update.qty.increment, update: ({ data }) => balance -= data.qty.decrement },
      inventoryBatch: { create: ({ data }) => ({ id: "new", ...data }), update: ({ where }) => assert.equal(where.id, "new") },
      stockMovement: { create: ({ data }) => { movements.push(data); return { id: "movement" }; } },
      stockMovementBatchAllocation: { create: ({ data }) => allocations.push(data) },
      truckPartStock: { findUnique: () => null, upsert: t.mock.fn() },
      journalEntry: { ...table, findUnique: () => null, create: ({ data }) => journals.push(data) },
      account: { findMany: ({ where }) => where.code.in.map(code => ({ id: code, code })) },
    };
    mock(prisma, "$transaction", callback => callback(tx));
    const { request, order } = await post("/orders/direct", { purpose, truckId: truck.id, supplierId: "supplier", items: [{ itemId: item.id, qty: 5 }] });
    assert.equal(request.purpose, purpose);
    assert.equal(request.truckId, purpose === "TRUCK" ? truck.id : null);
    tx.purchaseOrder.findUnique = () => ({ ...order, request, items: [{ ...order.items.create[0], id: "line", receivedQty: 0, item }] });
    await post("/receipts", { purchaseOrderId: order.id, locationId: "warehouse", deliveryNoteProofUrl: "photo", deliveryNoteMimeType: "image/jpeg",
      items: [{ purchaseOrderItemId: "line", qty: 2, unitPrice: 1000 }] });
    assert.equal(balance, purpose === "STOCK" ? 9 : 7);
    assert.deepEqual(movements.map(m => m.type), purpose === "STOCK" ? ["IN"] : ["IN", "OUT"]);
    assert.equal(tx.truckPartStock.upsert.mock.callCount(), purpose === "TRUCK" ? 1 : 0);
    if (purpose === "OPERATIONAL") {
      assert.equal(movements[1].toTruckId, undefined);
      assert.deepEqual(allocations, [{ movementId: "movement", batchId: "new", qty: 2 }]);
      assert.deepEqual(journals.map(j => j.sourceType), ["INVENTORY_USAGE", "GOODS_RECEIPT"]);
      assert.equal(journals[0].lines.create[0].debit, 2000n);
    }
  });
}
