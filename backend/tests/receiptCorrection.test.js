const test = require("node:test");
const assert = require("node:assert/strict");
const { correctReceipt } = require("../src/services/receiptCorrection");
const accounting = require("../src/services/accounting");

test("only OWNER may patch receipt corrections", () => {
  const route = require("../src/routes/purchasing").stack.find(l => l.route?.path === "/receipts/:id/correction").route;
  assert.ok(route.methods.patch);
  for (const role of ["ADMIN", "STAFF", "SPAREPART_ADMIN", "DRIVER", "OWNER"]) {
    let result;
    route.stack[0].handle({ user: { role } }, { status(code) { result = code; return this; }, json() {} }, () => { result = "allowed"; });
    assert.equal(result, role === "OWNER" ? "allowed" : 403);
  }
});

const input = { previousNote: "C01/12", previousProof: "/api/uploads/old", deliveryNote: "B35/12",
  proofUrl: "/api/uploads/new", price: { itemId: "line", previousPrice: 250000, unitPrice: 275000 } };
function fixture() {
  const line = { id: "line", qty: 1, condition: "GOOD", _count: {}, originalAmount: 250000,
    purchaseOrderItem: { id: "poi", purchaseOrderId: "p", unitPrice: 250000, receivedQty: 1, qty: 1 },
    inventoryBatch: { id: "b", remainingQty: 1, receivedQty: 1, unitPrice: 250000, stockUnits: [], consumptionAllocations: [] } };
  const gr = { id: "gr", number: "GR-2026-26/12-0001", deliveryNote: "C01/12", deliveryNoteProofUrl: input.previousProof,
    items: [line], purchaseOrder: { id: "p", number: "PO-2026-23/12-0001" }, _count: {} };
  const writes = {};
  const model = name => ({update: async ({data}) => {writes[name] = data;}});
  const tx = {
    goodsReceipt: { ...model("gr"), findUnique: async () => gr },
    storedFile: { findUnique: async () => ({ size: 100, mimeType: "image/jpeg", fileName: "bon.jpg" }) },
    goodsReceiptItem: { ...model("line"), count: async () => 0 },
    purchaseOrderItem: model("poi"), inventoryBatch: model("batch"),
    stockMovement: { ...model("move"), findMany: async () => [{qty:1, unitPrice:250000, totalCost:250000}] },
    journalEntry: { findUnique: async () => ({ status: "POSTED", lines: [
      { account: {code:"1201"}, debit:250000n }, { account: {code:"2001"}, credit:250000n },
    ] }) },
  };
  return { gr, tx, writes, line };
}

test("changes note, proof, unit costs and posts only the price difference", async t => {
  const { tx, writes } = fixture();
  const journal = t.mock.method(accounting, "postJournal", async () => {});
  await correctReceipt(tx, "gr", input, "owner");
  assert.equal(writes.gr.deliveryNote, "B35/12");
  assert.equal(writes.gr.deliveryNoteFileName, "bon.jpg");
  assert.equal(writes.line.originalAmount, 275000);
  for (const k of ["batch", "poi", "move"]) assert.equal(writes[k].unitPrice,275000);
  assert.deepEqual(journal.mock.calls[0].arguments[1].lines, [{ code:"1201", debit:25000 }, { code:"2001", credit:25000 }]);
});

test("proof alone leaves financial fields unchanged", async () => {
  const { tx, writes } = fixture();
  await correctReceipt(tx, "gr", { ...input, price: undefined, deliveryNote: undefined }, "owner");
  assert.deepEqual(Object.keys(writes), ["gr"]);
  assert.equal(writes.gr.deliveryNote, undefined);
  assert.equal(writes.gr.deliveryNoteProofUrl, input.proofUrl);
});

test("reject stale, billed, unlinked consumption or invalid proof before any write", async () => {
  for (const alter of [f => f.gr.deliveryNote = "changed", f => f.gr._count.supplierBillLines = 1,
    f => f.line.inventoryBatch.remainingQty = 0, f => f.tx.storedFile.findUnique = async () => null]) {
    const f = fixture();
    alter(f);
    await assert.rejects(correctReceipt(f.tx, "gr", input, "owner"), {name:"Error"});
    assert.deepEqual(f.writes, {});
  }
});

test("owner corrects a fully consumed relay valve, including service, journal and photo", async t => {
  const { tx, writes, line } = fixture();
  const journal = t.mock.method(accounting, "postJournal", async () => {});
  const batch = line.inventoryBatch;
  batch.remainingQty = 0;
  batch.consumptionAllocations.push({qty:1, movement: {
    id:"used", type:"OUT", qty:1, totalCost:250000, unitPrice:250000,
    maintenance:{truckId:"truck"}, batchAllocations:[{batchId:"b", qty:1, batch:{unitPrice:250000}}],
  }});
  tx.stockMovement.count = async () => 0;
  tx.truckPartStock = { updateMany: async ({data}) => { writes.truck = data; } };
  tx.journalEntry.findMany = async () => [{sourceId:"used"}];
  tx.stockMovement.update = async ({where,data}) => {writes[where.id] = data;};
  await correctReceipt(tx, "gr", input, "owner");
  assert.deepEqual(writes.used, {unitPrice:275000, totalCost:275000});
  assert.deepEqual(writes.truck, {unitPrice:275000});
  assert.deepEqual(writes.batch, {unitPrice:275000});
  assert.equal(writes.gr.deliveryNote,"B35/12");
  assert.equal(writes.gr.deliveryNoteProofUrl,input.proofUrl);
  assert.equal(journal.mock.callCount(),2);
  assert.deepEqual(journal.mock.calls[0].arguments[1].lines,[{code:"5001",debit:25000},{code:"1201",credit:25000}]);
});

test("serialized unit updates purchase and installation costs without changing status", async t => {
  const { tx, writes, line } = fixture();
  t.mock.method(accounting, "postJournal", async () => {});
  line.inventoryBatch.stockUnits.push({id:"unit",purchasePrice:250000});
  tx.stockUnit = {updateMany:async ({data})=>{writes.unit=data;}};
  tx.truckSparePartAssignment = {updateMany:async ({data})=>{writes.assignment=data;}};
  const find = tx.stockMovement.findMany;
  tx.stockMovement.findMany = async ({where}) => where.type === "IN" ? find() : [];
  await correctReceipt(tx,"gr",input,"owner");
  assert.deepEqual(writes.unit,{purchasePrice:275000});
  assert.deepEqual(writes.assignment,{installCost:275000});
});

test("two-item receipt updates only submitted prices and rejects foreign or duplicate lines", async t => {
  const journal = t.mock.method(accounting, "postJournal", async () => {});
  const { gr, line, tx } = fixture();
  line.purchaseOrderItem.itemId = "relay";
  const second = structuredClone(line);
  second.id = "other";
  second.purchaseOrderItem.id = "poi2";
  second.purchaseOrderItem.itemId = "seal";
  second.inventoryBatch.id = "b2";
  gr.items.push(second);
  const updates = [];
  tx.goodsReceiptItem.update = async ({where, data}) => updates.push([where.id, data.originalAmount]);
  const price2 = { itemId:"other", previousPrice:250000, unitPrice:220000 };
  const apply = prices => correctReceipt(tx, "gr", { ...input, price:undefined, prices }, "owner");
  await assert.rejects(apply([input.price, input.price]), /ganda/);
  await assert.rejects(apply([input.price, {...price2, itemId:"foreign"}]), /tidak ditemukan/);
  assert.deepEqual(updates, []);
  await apply([price2]);
  assert.deepEqual(updates, [["other",220000]]);
  updates.length = 0;
  await apply([input.price,price2]);
  assert.deepEqual(updates, [["line",275000],["other",220000]]);
  assert.equal(journal.mock.callCount(), 3);
  assert.deepEqual(journal.mock.calls[2].arguments[1].lines,[{code:"2001",debit:30000},{code:"1201",credit:30000}]);
});
