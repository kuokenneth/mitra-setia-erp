const test = require("node:test");
const assert = require("node:assert/strict");
const { pageAccess, allowsRequest } = require("../src/pageAccess");

const access = pageAccess({ id: "cmsir027x0000gg1uwxtqubdq" });
test("workshop account gets only six destinations and required APIs", () => {
  assert.deepEqual(access.allowedPages, ["/dashboard", "/material-stock", "/inventory", "/maintenance", "/purchasing", "/receipt-proof-search"]);
  for (const baseUrl of ["/inventory", "/maintenance", "/material-stock", "/purchasing", "/api/uploads"]) {
    assert.ok(allowsRequest(access, { baseUrl, method: "POST", path: "/" }));
  }
  for (const baseUrl of ["/trucks", "/customers"]) {
    assert.ok(allowsRequest(access, { baseUrl, method: "GET", path: "/" }));
    assert.equal(allowsRequest(access, { baseUrl, method: "POST", path: "/" }), false);
    assert.equal(allowsRequest(access, { baseUrl, method: "GET", path: "/123" }), false);
  }
});
test("other staff retain existing permissions", () => {
  const other = pageAccess({ id: "other", name: "Erwin", role: "STAFF" });
  assert.deepEqual(other, {});
  for (const baseUrl of ["/users", "/orders", "/trips", "/price-analytics", "/fleet-profitability", "/expenses", "/receivables", "/dispatch"]) {
    const req = { baseUrl, method: "GET", path: "/" };
    assert.equal(allowsRequest(access, req), false);
    assert.ok(allowsRequest(other, req));
  }
});

test("Erwin can create and edit drafts but cannot send, void or record payments", () => {
  for (const user of [{role:"STAFF", id:"ordinary"}, {role:"STAFF", id:"cmsir027x0000gg1uwxtqubdq"}, {role:"SPAREPART_ADMIN", id:"other"}]) {
    const access = pageAccess({ ...user, email: "mitra.setiaa40@gmail.com" });
    assert.equal(access.receivablesDraftOnly, true);
    if (user.id === "cmsir027x0000gg1uwxtqubdq") assert.ok(access.allowedPages.includes("/receivables"));
    const allowed = (method, path) => allowsRequest(access, { baseUrl: "/receivables", method, path });
    assert.ok(allowed("GET", "/overview"));
    for (const path of ["/invoices", "/manual-invoices"]) {
      assert.ok(allowed("POST", path));
      assert.ok(allowed("PATCH", path + "/1/draft"));
    }
    assert.equal(allowed("PATCH", "/invoices/1/send"), false);
    for (const path of ["/invoices/1/payments", "/employees/1/payments", "/employee-debtors/USER/1/payments"]) {
      assert.equal(allowed("POST", path), false);
    }
    assert.ok(allowed("POST", "/invoices/1/print"));
    assert.equal(allowed("POST", "/payments/batch"), false);
    assert.equal(allowed("PATCH", "/invoices/1/void"), false);
    assert.equal(pageAccess({ ...user, email: "other@example.com" }).receivablesDraftOnly, undefined);
  }
});

test("Erwin can inspect orders and trips and correct weights without creating trips", () => {
  for (const role of ["STAFF", "SPAREPART_ADMIN"]) {
    const user = pageAccess({ id: "cmsir027x0000gg1uwxtqubdq", role, email: "mitra.setiaa40@gmail.com" });
    assert.equal(user.operationsWeightOnly, true);
    const allowed = (baseUrl, method, path) => allowsRequest(user, { baseUrl, method, path });
    for (const base of ["/orders", "/trips"]) {
      assert.ok(user.allowedPages.includes(base));
      assert.ok(allowed(base, "GET", "/"));
      assert.ok(allowed(base, "GET", "/123"));
      assert.equal(allowed(base, "PATCH", "/123"), false);
      assert.equal(allowed(base, "POST", "/"), false);
    }
    assert.ok(allowed("/trips", "GET", "/control-center"));
    assert.ok(allowed("/trips", "PATCH", "/123/arrival-weight"));
    assert.equal(allowed("/orders", "POST", "/123/trips"), false);
    for (const path of ["/single", "/empty-return", "/123/allocations", "/123/actions"])
      assert.equal(allowed("/trips", "POST", path), false);
    for (const path of ["/123/status", "/123/load", "/123/received-sacks"])
      assert.equal(allowed("/trips", "PATCH", path), false);
    assert.equal(allowed("/trips", "PATCH", "/123/arrival-weight/extra"), false);
  }
});
