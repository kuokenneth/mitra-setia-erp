const test = require("node:test");
const assert = require("node:assert/strict");
const { prisma } = require("../src/prisma");
const router = require("../src/routes/purchasing");

test("supplier bill remembers the last PPN print mode without changing the payable", async t => {
  const bill = {
    id: "bill", number: "BILL-01", invoiceNumber: "FPB/26/12/0216",
    invoiceDate: new Date("2026-12-15"), updatedAt: new Date("2026-12-24"),
    amount: 11250000, includesPpn: true, supplier: { name: "Supplier" }, items: [], repairItems: [],
  };
  const originalFind = prisma.supplierBill.findUnique;
  const originalUpdate = prisma.supplierBill.updateMany;
  t.after(() => {
    prisma.supplierBill.findUnique = originalFind;
    prisma.supplierBill.updateMany = originalUpdate;
  });
  prisma.supplierBill.findUnique = async () => bill;
  const update = t.mock.fn(async ({ where, data }) => {
    assert.deepEqual(where, { id: bill.id, updatedAt: bill.updatedAt });
    assert.deepEqual(Object.keys(data), ["printPpnMode"]);
    Object.assign(bill, data);
    return { count: 1 };
  });
  prisma.supplierBill.updateMany = update;

  async function print(method, ppn) {
    const route = router.stack.find(layer => layer.route?.path === "/bills/:id/receipt-print" &&
      layer.route.methods[method.toLowerCase()]);
    const res = {
      set() { return this; },
      status(code) { this.code = code; return this; },
      type() { return this; },
      json(body) { this.error = body.error; },
      send(html) { this.html = html; },
    };
    await route.route.stack.at(-1).handle({ method, params: { id: bill.id }, body: { ppn }, query: { ppn } }, res);
    return res;
  }

  assert.match((await print("POST", "exclusive")).html, /Total akhir<\/th><td[^>]*>Rp\s*12\.487\.500/);
  assert.equal(bill.printPpnMode, "exclusive");
  assert.match((await print("GET")).html, /12\.487\.500/);
  assert.match((await print("GET", "shown")).html, /Harga sebelum PPN/);
  assert.equal(bill.printPpnMode, "exclusive");
  assert.doesNotMatch((await print("POST", "hidden")).html, /Harga sebelum PPN|12\.487\.500/);
  assert.equal(bill.printPpnMode, "hidden");
  assert.match((await print("POST", "shown")).html, /Total faktur<\/th><td[^>]*>Rp\s*11\.250\.000/);
  assert.equal(bill.printPpnMode, "shown");
  assert.equal(bill.amount, 11250000);
  assert.equal((await print("POST", "invalid")).code, 400);
  assert.equal(update.mock.callCount(), 3);
});
