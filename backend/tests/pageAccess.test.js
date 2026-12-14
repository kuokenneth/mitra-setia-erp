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
