const test = require("node:test");
const assert = require("node:assert/strict");
const accounting = require("../src/services/accounting");
const { prisma } = require("../src/prisma");

test("penerimaan jasa PO armada mencatat beban tanpa akses stok", async t => {
  const journal = t.mock.method(accounting, "postJournal", async () => {});
  const router = require("../src/routes/purchasing");
  const receive = router.stack.find(layer => layer.route?.path === "/receipts" && layer.route.methods.post).route.stack.at(-1).handle;
  const item = { sku: "JASA_REPAIR_TEST", unit: "JASA", isSerialized: false };
  const line = { id: "line", item, qty: 8, receivedQty: 0 };
  const tx = {
    purchaseOrder: {
      findUnique: () => ({ status: "SENT_TO_SUPPLIER", request: { purpose: "TRUCK", truckId: "truck" }, items: [line], tax: 0, discount: 0, shippingCost: 0 }),
      update: t.mock.fn(),
    },
    truck: { findUnique: () => ({ id: "truck" }) },
    goodsReceipt: { findFirst: () => null, create: () => ({ id: "gr" }) },
    goodsReceiptItem: { create: t.mock.fn() },
    purchaseOrderItem: { update: t.mock.fn(), findMany: () => [{ qty: 8, receivedQty: 8 }] },
  };
  const original = prisma.$transaction;
  t.after(() => { prisma.$transaction = original; });
  prisma.$transaction = callback => callback(tx);
  const body = { locationId: "warehouse", deliveryNoteProofUrl: "photo", deliveryNoteMimeType: "image/jpeg",
    items: [{ purchaseOrderItemId: "line", qty: 8, unitPrice: 100000 }] };
  await receive({ body, user: { id: "user" } }, { status() { return this; }, json(result) { assert.ok(result.ok, result.error); } });
  assert.equal(tx.goodsReceiptItem.create.mock.callCount(), 1);
  assert.equal(tx.purchaseOrderItem.update.mock.calls[0].arguments[0].data.receivedQty.increment, 8);
  assert.deepEqual(journal.mock.calls[0].arguments[1].lines[0], { code: accounting.SYSTEM_ACCOUNTS.EXPENSE, debit: 800000 });
});
