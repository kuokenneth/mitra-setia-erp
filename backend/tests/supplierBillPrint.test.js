const test = require("node:test");
const assert = require("node:assert/strict");
const { prisma } = require("../src/prisma");
const router = require("../src/routes/purchasing");

test("supplier bill applies the PPN print mode to the payable and journals only the difference", async t => {
  const bill = {
    id: "bill", number: "BILL-01", invoiceNumber: "FPB/26/12/0216",
    invoiceDate: new Date("2026-12-15"), updatedAt: new Date("2026-12-24"),
    amount: 7201000, addedPpn: 0, status: "OPEN", printPpnMode: "exclusive", includesPpn: true,
    supplier: { name: "Supplier" }, items: [], repairItems: [], payments: [],
  };
  const originalFind = prisma.supplierBill.findUnique;
  const originalTransaction = prisma.$transaction;
  t.after(() => {
    prisma.supplierBill.findUnique = originalFind;
    prisma.$transaction = originalTransaction;
  });
  prisma.supplierBill.findUnique = async () => bill;
  const update = t.mock.fn(async ({ where, data }) => {
    assert.deepEqual(where, { id: bill.id, updatedAt: bill.updatedAt });
    Object.assign(bill, data);
    return { count: 1 };
  });
  const journals = [];
  prisma.$transaction = async run => run({
    supplierBill: { updateMany: update, findUnique: async () => bill, update: async ({ data }) => Object.assign(bill, data) },
    journalEntry: {
      findUnique: async () => null,
      findFirst: async () => null,
      create: async ({ data }) => journals.push(data),
    },
    account: { findMany: async ({ where }) => where.code.in.map(code => ({ id: code, code })) },
    purchasePayment: { findFirst: async () => null, create: async ({ data }) => data },
  });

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
    await route.route.stack.at(-1).handle({ method, params: { id: bill.id }, body: { ppn }, query: { ppn }, user: { id: "owner", role: "OWNER" } }, res);
    return res;
  }

  assert.match((await print("POST", "exclusive")).html, /Total akhir<\/th><td[^>]*>Rp\s*7\.993\.110/);
  assert.equal(bill.printPpnMode, "exclusive");
  assert.equal(bill.amount, 7993110);
  assert.equal(bill.addedPpn, 792110);
  assert.equal(journals[0].lines.create[1].credit, 792110n);
  assert.match((await print("POST", "exclusive")).html, /7\.993\.110/);
  assert.equal(journals.length, 1);
  assert.match((await print("GET")).html, /7\.993\.110/);
  assert.match((await print("GET", "shown")).html, /Harga sebelum PPN/);
  assert.equal(bill.printPpnMode, "exclusive");
  bill.payments = [{ status: "WAITING_PAYMENT_APPROVAL", amount: 7993110 }];
  assert.equal((await print("POST", "hidden")).code, 409);
  assert.equal(bill.amount, 7993110);
  bill.payments = [];
  assert.doesNotMatch((await print("POST", "hidden")).html, /Harga sebelum PPN|7\.993\.110/);
  assert.equal(bill.printPpnMode, "hidden");
  assert.equal(journals[1].lines.create[0].debit, 792110n);
  assert.match((await print("POST", "shown")).html, /Total faktur<\/th><td[^>]*>Rp\s*7\.201\.000/);
  assert.equal(bill.printPpnMode, "shown");
  assert.equal(bill.amount, 7201000);
  assert.equal((await print("POST", "invalid")).code, 400);
  assert.equal(update.mock.callCount(), 4);

  await print("POST", "exclusive");
  const pay = router.stack.find(layer => layer.route?.path === "/payments" && layer.route.methods.post).route.stack.at(-1).handle;
  async function requestPayment(amount) {
    const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    await pay({ body: { supplierBillId: bill.id, amount, method: "CASH", paymentDate: "2026-01-01" }, user: { id: "owner" } }, res);
    return res;
  }
  assert.match((await requestPayment(7993111)).body.error, /melebihi sisa tagihan/);
  assert.equal((await requestPayment(7993110)).body.payment.amount, 7993110);

  bill.payments = [{ status: "PAID", amount: 7993110 }];
  bill.status = "PAID";
  assert.match((await print("POST", "hidden")).html, /7\.201\.000/);
  assert.equal(bill.status, "PAID");
  assert.equal(bill.payments[0].amount - bill.amount, 792110);

  bill.payments[0].amount = 7201000;
  assert.match((await print("POST", "exclusive")).html, /7\.993\.110/);
  assert.equal(bill.status, "PARTIALLY_PAID");
  assert.equal(bill.amount - bill.payments[0].amount, 792110);
  assert.equal((await requestPayment(792110)).body.payment.amount, 792110);
});
