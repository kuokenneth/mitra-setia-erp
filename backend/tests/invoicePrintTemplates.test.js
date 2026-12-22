const test = require("node:test");
const assert = require("node:assert/strict");
const { prisma } = require("../src/prisma");
const router = require("../src/routes/receivables");
const options = router.stack.find(l => l.route?.path === "/invoices/:id/print" && l.route.methods.get).route.stack.at(-1).handle;

test("saved FIT format appears by name and does not copy invoice data", async () => {
  const fit = "PT. FERTILIZER INTI TECHNOLOGY";
  const profile = { layout: "standard", columns: ["plate", "cargo"], receipt: ["bank"] };
  const invoice = { id: "i1", customerId: "other", customerName: "Other", issuedAt: new Date(), total: 1000,
    manualLines: [], singleTripLines: [], materialInvoices: [], payments: [] };
  prisma.invoice.findUnique = async () => invoice;
  prisma.invoicePrintSetting.findMany = async ({ where }) => {
    assert.deepEqual(where.OR, [{ key:"invoice:i1" }, { key:{ startsWith:"customer:" } }]);
    return [{ key:"customer:fit", data:profile }];
  };
  prisma.customer.findMany = async () => [{id:"fit",name:fit}];
  const res = { json(data) { this.data = data; } };
  const load = () => options({ params: { id:"i1" }, query: { format:"options" } }, res);
  await load();
  assert.deepEqual(res.data.templates, [{ key:"customer:fit",name:fit,profile }]);
  assert.deepEqual(res.data.values, { rows:{}, header:{} });
  invoice.customerName = fit;
  for (const id of ["fit", null]) {
    invoice.customerId = id;
    await load();
    assert.equal(res.data.hasCustomerProfile, true);
    assert.deepEqual(res.data.profile, profile);
    assert.deepEqual(res.data.templates, []);
  }
});
