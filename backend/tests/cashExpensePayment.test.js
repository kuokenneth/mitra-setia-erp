const test = require("node:test");
const assert = require("node:assert/strict");
const { prisma } = require("../src/prisma");
const accounting = require("../src/services/accounting");

test("cash payment skips proof, retains approval and posts once", async t => {
  const journal = t.mock.method(accounting, "postJournal", async () => {});
  const router = require("../src/routes/expenses");
  const row = { id: "expense", paymentMethod: "CASH", status: "SUBMITTED", amount: 300000 };
  const original = prisma.$transaction;
  const read = prisma.expense.findUnique;
  t.after(() => { prisma.$transaction = original; prisma.expense.findUnique = read; });
  prisma.expense.findUnique = async () => ({ ...row });
  prisma.$transaction = callback => callback({ expense: {
    updateMany: async ({ where, data }) => {
      if (!Object.entries(where).every(([key, value]) => row[key] === value)) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
    findUniqueOrThrow: async () => ({ ...row }),
  } });
  async function pay(path, role = "OWNER", body) {
    const handler = router.stack.find(l => l.route?.path === "/:id/" + path && l.route.methods.post).route.stack.at(-1).handle;
    const res = { code: 200, status(code) { this.code = code; return this; }, json(result) { this.result = result; } };
    await handler({ user: { id: "actor", role }, params: { id: row.id }, body }, res);
    return res;
  }
  assert.equal((await pay("pay-cash", "DRIVER")).code, 403);
  const responses = await Promise.all([pay("pay-cash"), pay("pay-cash")]);
  assert.deepEqual(responses.map(r => r.code).sort(), [200, 409]);
  assert.equal(row.status, "PAID");
  assert.ok(row.paidAt instanceof Date);
  assert.equal(row.proofUploadedById, undefined);
  assert.equal(journal.mock.callCount(), 1);
  assert.equal(journal.mock.calls[0].arguments[1].lines[1].code, accounting.SYSTEM_ACCOUNTS.CASH);
  assert.equal((await pay("pay-cash")).code, 400);
  row.status = "SUBMITTED";
  row.paymentMethod = "BANK_TRANSFER";
  assert.equal((await pay("pay-cash")).code, 400);
  assert.equal((await pay("proof")).code, 400);
  assert.equal((await pay("proof", "ADMIN", { proofUrl: "proof.jpg" })).code, 200);
  assert.equal(row.proofUploadedById, "actor");
  assert.equal(journal.mock.calls[1].arguments[1].lines[1].code, accounting.SYSTEM_ACCOUNTS.BANK);
});
