const test = require("node:test");
const assert = require("node:assert/strict");
const { prisma } = require("../src/prisma");
const router = require("../src/routes/expenses");
const { money } = require("../src/utils/printDocument");
const report = router.stack.find(layer => layer.route?.path === "/report").route.stack.at(-1).handle;

test("monthly print closes each Jakarta day including the last without double counting", async t => {
  const original = prisma.expense.findMany;
  t.after(() => { prisma.expense.findMany = original; });
  prisma.expense.findMany = async () => [
    { expenseDate: new Date("2026-12-15T03:00Z"), amount: 1000 },
    { expenseDate: new Date("2026-12-15T16:59Z"), amount: 2000 },
    { expenseDate: new Date("2026-12-15T17:00Z"), amount: 4000 },
  ];
  let html;
  await report({ query: { month: "2026-12" }, user: { role: "OWNER" } }, {
    type() { return this; }, send(body) { html = body; },
  });
  const totals = html.match(/<tr class="daily-total".*?<\/tr>/g);
  assert.equal(totals.length, 2);
  assert.match(totals[0], /15 Desember 2026 · 2 transaksi/);
  assert.ok(totals[0].includes(money(3000)));
  assert.match(totals[1], /16 Desember 2026 · 1 transaksi/);
  assert.ok(totals[1].includes(money(4000)));
  assert.ok(html.split("<tfoot>")[1].includes(money(7000)));
});
