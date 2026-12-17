const test = require("node:test");
const assert = require("node:assert/strict");
const { prisma } = require("../src/prisma");
const router = require("../src/routes/expenses");
const create = router.stack.find(layer => layer.route?.path === "/" && layer.route.methods.post).route.stack.at(-1).handle;

test("completed trips accept follow-up costs, cancelled trips reject them", async t => {
  const original = prisma.trip.findUnique;
  t.after(() => { prisma.trip.findUnique = original; });
  const saved = [];
  const transaction = prisma.$transaction;
  t.after(() => { prisma.$transaction = transaction; });
  prisma.$transaction = async run => run({
    expense: { create: async ({ data }) => { saved.push(data); return data; } },
  });
  for (const status of ["COMPLETED", "CANCELLED"]) {
    prisma.trip.findUnique = async () => ({ id: "trip", status });
    const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    await create({ user: { role: "OWNER", id: "owner" }, body: {
      tripId: "trip", category: "UNLOADING_FEE", paymentMethod: "CASH",
      expenseDate: "2026-12-17", amount: 50000, reason: "Bongkar",
    } }, res);
    assert.equal(res.code, status === "COMPLETED" ? 201 : 400, JSON.stringify(res.body));
  }
  assert.equal(saved.length, 1);
  assert.equal(saved[0].tripId, "trip");
  assert.equal(saved[0].status, "SUBMITTED");
});
