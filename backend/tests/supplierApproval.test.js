const { test } = require("node:test");
const assert = require("node:assert/strict");
const { pageAccess } = require("../src/pageAccess");
const { prisma } = require("../src/prisma");
const notifications = require("../src/services/ownerNotifications");
const messages = [];
notifications.notifyOwnerSafely = async payload => messages.push(payload);
const router = require("../src/routes/purchasing");
const approve = router.stack.find(layer => layer.route?.path === "/payments/:id/approve").route.stack.at(-1).handle;
const wenny = { id: "cmu29xdj8007nhm2c8dntadr4", name: "WENNY", role: "STAFF" };
function request(user) {
  return { user: { ...user, ...pageAccess(user) }, params: { id: "pay" } };
}

test("other staff including namesakes cannot approve", async () => {
  for (const role of ["STAFF", "SPAREPART_ADMIN"]) {
    const res = { status(code) { this.code = code; return this; }, json() {} };
    await approve(request({ id: "other", name: "WENNY", role }), res);
    assert.equal(res.code, 403);
  }
  assert.equal(messages.length, 0);
});

test("owners and admins retain approval without a WENNY notification", async () => {
  prisma.$transaction = async () => ({ updated: { number: "PAY-2" } });
  for (const role of ["OWNER", "ADMIN"]) {
    let response;
    await approve(request({ id: "other", role }), { json(result) { response = result; } });
    assert.equal(response.ok, true);
  }
  assert.equal(messages.length, 0);
});

test("only committed approvals notify Kenneth", async t => {
  const transaction = prisma.$transaction = t.mock.fn(async () => { throw Error("rollback"); });
  await assert.rejects(approve(request(wenny), {}), /rollback/);
  assert.equal(messages.length, 0);
  const updated = { number: "PAY-1", amount: 700000, method: "CASH", approvedAt: new Date(), paidAt: new Date("2026-12-02T17:00Z") };
  transaction.mock.mockImplementation(async () => ({ updated, supplier: "Supplier Uji", invoiceNumber: "INV-1" }));
  await approve(request(wenny), { json(result) { assert.equal(result.payment, updated); } });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].kennethOnly, true);
  assert.match(messages[0].title, /Supplier Uji · Rp700.000/);
  assert.match(messages[0].details, /WENNY.*INV-1.*PAY-1.*3\/12\/2026/s);
});

test("no broadcast if Kenneth's address is missing", async t => {
  Object.assign(process.env, { EMAIL_NOTIFICATIONS_ENABLED: "true", RESEND_API_KEY: "mock",
    EMAIL_FROM: "erp@example.com", OWNER_NOTIFICATION_EMAIL: "other@example.com" });
  const fetch = t.mock.method(global, "fetch", async () => { throw Error("unexpected delivery"); });
  await assert.rejects(require("../src/services/emailNotifications").sendOwnerEmail({ kennethOnly: true }), /Kenneth/);
  assert.equal(fetch.mock.callCount(), 0);
});
