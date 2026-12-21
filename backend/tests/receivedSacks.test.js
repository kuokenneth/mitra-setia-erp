const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { invoiceDetailHtml } = require("../src/utils/invoiceReceipt");
const { prisma } = require("../src/prisma");
const route = require("../src/routes/trips").stack.find(layer => layer.route?.path === "/:id/received-sacks").route.stack.at(-1).handle;
after(() => prisma.$disconnect());

test("print separates starting and received sacks and hides incomplete totals", () => {
  const rows = [{ sentPackages: 400, receivedPackages: 398 }, { sentPackages: 200 }];
  const print = () => invoiceDetailHtml({ invoice: { issuedAt: new Date() }, rows, total: 0 });
  assert.match(print(), /Sak<br>Awal.*Sak<br>Tiba/);
  assert.match(print(), /<tfoot>.*>600<.*>-<.*<\/tfoot>/);
  assert.doesNotMatch(print(), /<tfoot>.*>398</);
  rows[1].receivedPackages = 200;
  assert.match(print(), /<tfoot>.*>600<.*>598</);
});

test("backfill targets one confirmed allocation and only changes sack counts", async () => {
  const rows = [{ id: "A", actualWeightKg: 19940, destinationCompletedAt: new Date() }, { id: "B" }];
  const writes = [];
  prisma.$transaction = fn => fn({
    trip: {
      findUnique: async () => ({ id: "trip", status: "ARRIVED", orderAllocations: rows }),
      updateMany: async query => { writes.push(query.data); return { count: 1 }; },
    },
    tripOrderAllocation: { updateMany: async query => { writes.push(query); return { count: 1 }; } },
  });
  async function save(allocationId, receivedSackCount) {
    const res = { status(code) { this.code = code; return this; }, json(data) { this.data = data; } };
    await route({ user: { role: "STAFF" }, params: { id: "trip" }, body: { allocationId, receivedSackCount } }, res);
    return res;
  }
  assert.equal((await save("B", 200)).code, 400);
  assert.equal((await save("A", 1.5)).code, 400);
  assert.equal((await save("A", 399)).data.ok, true);
  assert.deepEqual(writes, [
    { where: { id: "A", tripId: "trip", receivedSackCount: null }, data: { receivedSackCount: 399 } },
    { receivedSackCount: null },
  ]);
});
