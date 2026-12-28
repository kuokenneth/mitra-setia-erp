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
    inventoryBatch: { id: "b", remainingQty: 1, receivedQty: 1, unitPrice: 250000, _count: {} } };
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

test("reject stale, billed, consumed or invalid proof before any write", async () => {
  for (const alter of [f => f.gr.deliveryNote = "changed", f => f.gr._count.supplierBillLines = 1,
    f => f.line.inventoryBatch.remainingQty = 0, f => f.tx.storedFile.findUnique = async () => null]) {
    const f = fixture();
    alter(f);
    await assert.rejects(correctReceipt(f.tx, "gr", input, "owner"), {name:"Error"});
    assert.deepEqual(f.writes, {});
  }
});
