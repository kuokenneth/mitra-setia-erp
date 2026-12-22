const test = require("node:test");
const assert = require("node:assert/strict");
const { prisma } = require("../src/prisma");
const router = require("../src/routes/receivables");
const [roleCheck, cancel] = router.stack.find(layer => layer.route?.path === "/invoices/:id/void").route.stack;

test("invoice cancellation allows staff, admin and owner only", () => {
  for (const role of ["STAFF", "ADMIN", "OWNER", "DRIVER", "SPAREPART_ADMIN"]) {
    let status;
    const res = { status(code) { status = code; return this; }, json() {} };
    roleCheck.handle({ user: { role } }, res, () => { status = 200; });
    assert.equal(status, ["STAFF", "ADMIN", "OWNER"].includes(role) ? 200 : 403);
  }
});

test("staff can cancel an unpaid draft and cannot cancel paid or void invoices", async () => {
  const req = { params: { id: "inv" }, user: { role: "STAFF", id: "staff" } };
  let writes = 0;
  prisma.$transaction = run => run({
    invoice: { update: async ({ where, data }) => {
      assert.deepEqual(where, { id: "inv", status: "DRAFT", payments: { none: {} } });
      writes++;
      return data;
    } },
    materialInvoice: { updateMany: async () => {} },
  });
  for (const [status, payments] of [["DRAFT", []], ["VOID", []], ["PAID", []], ["PARTIALLY_PAID", [{}]], ["SENT", [{}]]]) {
    prisma.invoice.findUnique = async () => ({ id: "inv", billingKey: "key", status, payments });
    const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    await cancel.handle(req, res);
    if (status === "DRAFT") assert.equal(res.body.invoice.status, "VOID");
    else assert.equal(res.code, 400);
  }
  assert.equal(writes, 1);
});
