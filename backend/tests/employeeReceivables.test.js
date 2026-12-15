const test = require("node:test");
const assert = require("node:assert/strict");
const { summarizeEmployeeReceivables } = require("../src/utils/employeeReceivables");

test("settled accounts retain history and follow open balances", () => {
  const employee = { id: "1", name: "A" };
  const expense = { employee, amount: 500000 };
  const payment = { employeeId: "1", amount: 500000 };
  const other = { employeeParty: { id: "1", name: "B" }, amount: 30000 };
  const rows = summarizeEmployeeReceivables([expense, other], [payment]);
  assert.deepEqual(rows.map(row => row.balance), [30000, 0]);
  assert.deepEqual(rows[1].expenses, [expense]);
  assert.deepEqual(rows[1].payments, [payment]);
  const [renewed] = summarizeEmployeeReceivables([expense, { employee, amount: 10000 }], [payment]);
  assert.equal(renewed.balance, 10000);
  assert.equal(renewed.expenses.length, 2);
});
