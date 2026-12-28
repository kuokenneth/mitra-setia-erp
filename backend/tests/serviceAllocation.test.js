const test = require("node:test");
const assert = require("node:assert/strict");
const { allocateServices } = require("../src/utils/serviceAllocation");
const { planReturn } = require("../src/utils/purchaseReturn");
const selection = { sourceIds: ["service"], targetIds: ["fuso", "merci"] };
function line(id, qty, purpose = "STOCK") {
  const service = id === "service";
  const unitPrice = service ? 90090 : 432433;
  const item = { id, qty, returnedQty: 0, inventoryBatch: service ? null : { id },
    purchaseOrderItem: { unitPrice, item: service ? { unit: "JASA", sku: "JASA_REPAIR_TEST" } : { unit: "PCS" } } };
  return { item, qty, unitPrice, amount: qty * unitPrice, receipt: { purchaseOrder: { request: { purpose } } } };
}
const lines = [line("service", 8, "TRUCK"), line("fuso", 5), line("merci", 3)];
test("5 Fuso + 3 Merci, invoice tetap terpisah dan retur hanya mengurangi harga barang", () => {
  const { targets, inventoryAmount } = allocateServices(selection, lines, []);
  assert.equal(inventoryAmount, 720720);
  for (const id of selection.targetIds) assert.equal(targets.get(id).unitCost, 522523);
  assert.equal(lines.reduce((sum, row) => sum + row.amount, 0), 522523 * 8);
  const billLine = { ...lines[1], serviceAllocation: targets.get("fuso"), bill: { status: "OPEN" } };
  assert.equal(planReturn({ qty: 5, supplierBillItems: [billLine] }, 1)[0].amount, 432433);
});
test("biaya armada tetap beban, biaya stok dipindah sekali", () => {
  const result = allocateServices(selection, [lines[1], line("merci", 3, "TRUCK")], [{ movement: { id: "service" }, amount: 720720 }]);
  assert.equal(result.inventoryAmount, 5 * 90090);
  assert.equal(result.targets.get("merci").unitCost, 522523);
  assert.equal(allocateServices(null, lines, []).targets.size, 0);
});
test("tolak duplikasi, jasa palsu, penerimaan parsial dan tujuan tidak valid", () => {
  for (const input of [{ sourceIds: ["service", "service"] }, { sourceIds: ["fuso"] }, { targetIds: [] }, { targetIds: ["service"] }, { targetIds: ["fuso", "fuso"] }])
    assert.throws(() => allocateServices({ ...selection, ...input }, lines, []));
  assert.throws(() => allocateServices(selection, [lines[0], { ...lines[1], qty: 2 }, lines[2]], []));
});

test("simpan dua GR dalam satu invoice tanpa menambah utang", async t => {
  const accounting = require("../src/services/accounting");
  const journal = t.mock.method(accounting, "postJournal", async () => {});
  const items = lines.map(({ item }) => ({ ...item, purchaseOrderItemId: item.id, supplierBillItems: [] }));
  const receipts = [items.slice(0, 1), items.slice(1)].map((group, index) => ({
    id: "gr" + index, items: group, purchaseOrder: { supplierId: "vendor", request: { purpose: index ? "STOCK" : "TRUCK" } },
  }));
  let saved;
  const tx = {
    goodsReceiptItem: { findUnique: ({ where }) => items.find(item => item.id === where.id), update: t.mock.fn() },
    supplierBill: { findFirst: () => null, create: ({ data }) => (saved = { ...data, id: "bill" }), findUnique: () => saved },
    stockMovementBatchAllocation: { aggregate: () => ({ _sum: { qty: 0 } }), findMany: () => [] },
    inventoryBatch: { update: t.mock.fn() },
    purchaseOrderItem: { update: t.mock.fn() },
    stockMovement: { updateMany: t.mock.fn() },
    stockUnit: { updateMany: t.mock.fn() },
    truckSparePartAssignment: { updateMany: t.mock.fn() },
  };
  const db = require("../src/prisma");
  const original = db.prisma;
  t.after(() => { db.prisma = original; });
  db.prisma = { goodsReceipt: { findMany: () => receipts }, stockMovement: { findMany: () => [] }, $transaction: fn => fn(tx) };
  const router = require("../src/routes/purchasing");
  const save = router.stack.find(layer => layer.route?.path === "/bills" && layer.route.methods.post).route.stack.at(-1).handle;
  const body = { supplierId: "vendor", invoiceDate: "2026-12-14", invoiceNumber: "TEST", receiptIds: ["gr0", "gr1"],
    itemIds: items.map(item => item.id), itemPrices: { service: 90090, fuso: 432433, merci: 432433 }, serviceAllocation: selection };
  const res = { status(code) { this.code = code; return this; }, json(value) { this.value = value; } };
  await save({ user: { email: "test@example.org" }, body }, res);
  assert.equal(res.code, 403);
  await save({ user: { email: "kenneth@mitrasetia.com", id: "tester" }, body }, res);
  assert.equal(res.code, 201, res.value.error);
  assert.equal(saved.amount, 4180184);
  assert.deepEqual(saved.items.create.map(row => row.unitPrice), [90090, 432433, 432433]);
  assert.deepEqual(tx.inventoryBatch.update.mock.calls.map(call => call.arguments[0].data.unitPrice), [522523, 522523]);
  assert.equal(journal.mock.callCount(), 1);
  assert.deepEqual(journal.mock.calls[0].arguments[1].lines, [
    { code: accounting.SYSTEM_ACCOUNTS.INVENTORY, debit: 720720 },
    { code: accounting.SYSTEM_ACCOUNTS.EXPENSE, credit: 720720 },
  ]);
});

test("inventory excludes repair services before counting and paging, including name searches", async t => {
  const { prisma } = require("../src/prisma");
  const router = require("../src/routes/inventory");
  const handler = router.stack.find(layer => layer.route?.path === "/items" && layer.route.methods.get).route.stack.at(-1).handle;
  const { count, findMany } = prisma.item;
  const transaction = prisma.$transaction;
  t.after(() => { prisma.item.count = count; prisma.item.findMany = findMany; prisma.$transaction = transaction; });
  let filter;
  prisma.$transaction = queries => Promise.all(queries);
  prisma.item.count = ({where}) => { filter = where; return 1; };
  prisma.item.findMany = ({where}) => {
    assert.deepEqual(where, filter);
    assert.deepEqual(where.NOT, {unit:"JASA", isSerialized:false, sku:{startsWith:"JASA\\_REPAIR\\_"}});
    return [{sku:"PAHA-AYAM", unit:"PCS", stocks:[]}];
  };
  for (const q of ["", "paha"]) {
    await handler({query:{q,limit:"10"}}, {json(result) {
      assert.equal(result.pagination.total, 1);
      assert.equal(result.items[0].sku, "PAHA-AYAM");
      assert.equal(filter.OR?.[1].name.contains, q || undefined);
    }});
  }
});
