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
