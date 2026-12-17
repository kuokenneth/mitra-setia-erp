const test = require("node:test");
const assert = require("node:assert/strict");
const { validBreakdown, expenseLines } = require("../src/services/expenseBreakdown");
const { loadReport } = require("../src/services/vehicleExpenses");

const parts = [{ category: "PANJAR", amount: 1000000 }, { category: "TRIP_ALLOWANCE", amount: 3000000 }];
const expense = {
  id: "test-expense", amount: 4000000, category: "PANJAR", components: parts,
  expenseDate: new Date("2026-12-16T01:00:00Z"), status: "PAID",
};

test("one voucher with distinct categories and an exact total", () => {
  assert.ok(validBreakdown(parts, expense.category, expense.amount));
  assert.equal(expenseLines(expense).reduce((sum, line) => sum + line.amount, 0), expense.amount);
  assert.equal(expenseLines({ ...expense, components: null }).length, 1);
  assert.equal(expenseLines({ ...expense, components: [{type: "advance"}] }).length, 1);
  assert.ok(!validBreakdown(parts, "PANJAR", 3999999));
  for (const category of ["PANJAR", "EMPLOYEE_RECEIVABLE", "FINANCE_DEBT_PAYMENT", "INVALID"]) {
    assert.ok(!validBreakdown([parts[0], { category, amount: 3000000 }], "PANJAR", 4000000));
  }
  for (const amount of [0, -1, 0.5, 2147483647]) {
    assert.ok(!validBreakdown([parts[0], { category: "FUEL", amount }], "PANJAR", amount + 1000000));
  }
});

test("fleet reports allocate only paid amounts and preserve the voucher for void checks", async () => {
  const empty = { findMany: async () => [] };
  const db = {
    truck: { findUnique: async () => ({ id: "truck" }) },
    expense: { findMany: async () => [expense] },
    purchasePayment: empty, expenseReturn: empty, journalEntry: empty,
  };
  const report = (view, category) => loadReport(db, { truckId: "truck", month: "2026-12", view, category });
  const advance = await report("advances");
  const cash = await report("cash");
  assert.equal(advance.total, 1000000);
  assert.equal(cash.total, 3000000);
  assert.equal(advance.days[15].rows[0].number, cash.days[15].rows[0].number);
  assert.equal((await report("cash", "TRIP_ALLOWANCE")).total, 3000000);
  assert.equal((await report("cash", "FUEL")).total, 0);
  db.expense.findMany = async () => [{ ...expense, status: "SUBMITTED" }];
  assert.equal((await report("advances")).total, 0);
  db.journalEntry = { findMany: async () => [{ sourceType: "EXPENSE_PAYMENT", sourceId: expense.id }] };
  assert.equal((await report("cash")).count, 0);
});
