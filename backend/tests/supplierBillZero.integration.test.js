const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const url = process.env.BILL_TEST_DATABASE_URL;

test("supplier bills retain free items and zero-value receipt links", { skip: !url }, async t => {
  const target = new URL(url);
  assert.equal(target.hostname, "localhost");
  assert.match(target.pathname, /^\/bill_test\w*$/);
  process.env.DATABASE_URL = url;
  const { prisma: db } = require("../src/prisma");
  t.after(() => db.$disconnect());
  const router = require("../src/routes/purchasing");
  const save = router.stack.find(layer => layer.route?.path === "/bills" && layer.route.methods.post).route.stack.at(-1).handle;
  const name = randomUUID();
  const user = await db.user.create({ data: { email: name+"@example.test", password: "unused", role: "OWNER" } });
  const createdById = user.id;
  const { id: supplierId } = await db.supplier.create({ data: { name } });
  const { id: locationId } = await db.inventoryLocation.create({ data: { name } });
  const { id: requestId } = await db.purchaseRequest.create({ data: { number: name, reason: "test", createdById } });
  const { id: purchaseOrderId } = await db.purchaseOrder.create({ data: { number: name, supplierId, requestId, createdById } });
  for (const prices of [[0,4424505,80000], [0]]) {
    const number = randomUUID();
    const { id: receiptId } = await db.goodsReceipt.create({ data: { number, purchaseOrderId, locationId, createdById } });
    const itemPrices = {};
    for (const unitPrice of prices) {
      const sku = randomUUID();
      const { id: itemId } = await db.item.create({ data: { name: sku, sku } });
      const { id: purchaseOrderItemId } = await db.purchaseOrderItem.create({ data: { purchaseOrderId, itemId, qty: 4, receivedQty: 4, unitPrice } });
      const { id } = await db.goodsReceiptItem.create({ data: { receiptId, purchaseOrderItemId, qty: 4, originalUnitPrice: unitPrice } });
      itemPrices[id] = String(unitPrice);
    }
    const itemIds = Object.keys(itemPrices);
    async function submit(price) {
      const body = { supplierId, invoiceNumber: number, invoiceDate: "2026-12-14", receiptIds: [receiptId], itemIds, itemPrices: { ...itemPrices, [itemIds[0]]: price } };
      const res = { status(code) { this.code = code; return this; }, json(data) { this.data = data; } };
      await save({ user, body }, res);
      return res;
    }
    for (const bad of ["", " ", null, false, -0.001]) assert.equal((await submit(bad)).code, 400);
    const res = await submit(prices.length === 1 ? 0 : "0");
    assert.equal(res.code, 201, JSON.stringify(res.data.error));
    const { bill } = res.data;
    assert.equal(bill.amount, prices.length === 1 ? 0 : 18018020);
    assert.equal(bill.receipts[0].receiptId, receiptId);
    assert.equal(bill.items.length, prices.length);
    assert.equal(bill.items.find(i => i.receiptItemId === itemIds[0]).amount, 0);
  }
});
