const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { prisma } = require("../src/prisma");
const router = require("../src/routes/receivables");
const handler = (path, method) => router.stack.find(layer =>
  layer.route?.path === path && layer.route.methods[method]
).route.stack.at(-1).handle;

const trips = ["A", "B"].map(id => Object.freeze({
  id, billingCustomerName: "SSS", cargoCategorySnap: "CANGKANG",
  qtyPlanned: id === "A" ? 30960 : 30780, qtyActual: id === "A" ? 30780 : 30960, unitSnap: "KG", fromText: "GPS Utama", toText: "Gudang " + id,
}));
let invoice;
prisma.$transaction = async run => run({
  trip: { findMany: async () => trips },
  invoice: {
    findFirst: async () => null,
    create: async ({ data }) => {
      invoice = { ...data, id: "inv", payments: [], materialInvoices: [], manualLines: [],
        singleTripLines: data.singleTripLines.create.map((line, i) => ({ ...line, trip: trips[i] })) };
      return invoice;
    },
  },
});
prisma.invoice.findUnique = async () => invoice;
after(() => prisma.$disconnect());

test("grouped invoice uses billing locations and keeps original destinations when blank", async () => {
  for (const toText of ["  ", " Pelabuhan "]) {
    const res = {
      status(code) { this.code = code; return this; },
      json(body) { this.body = body; },
      type() { return this; },
      send(html) { this.html = html; },
    };
    await handler("/invoices", "post")({ user: { id: "owner" }, body: {
      tolerancePercent: 0.3, contractSubtotal: "0", sourceType: "SINGLE_TRIP_GROUP", singleTripIds: ["A", "B"], customerName: "SSS",
      issuedAt: "2026-12-15", dueAt: "2027-01-15", fromText: " Pabrik & Kebun ", toText,
    } }, res);
    assert.equal(res.code, 201, JSON.stringify(res.body));
    assert.equal(invoice.manualData.fromText, "Pabrik & Kebun");
    assert.equal(invoice.manualData.toText, toText.trim());
    assert.equal(invoice.billableQuantity, 61560);
    invoice.total = 1250000;
    invoice.discount = 25000;
    await handler("/invoices/:id/print", "get")({ params: { id: invoice.id } }, res);
    assert.ok(res.html.split("1.250.000").length >= 3, "receipt and detail use the total before withholding");
    assert.doesNotMatch(res.html, /1\.225\.000|<th>Tgl<\/th>/);
    assert.match(res.html, /<th>No\. Polisi<\/th><th>Tanggal<\/th>/);
    assert.ok(res.html.split("Pabrik &amp; Kebun").length >= 3, "receipt and details");
    assert.doesNotMatch(res.html, /GPS Utama/);
    assert.match(res.html, toText.trim() ? /Pelabuhan/ : /Gudang A, Gudang B/);
    if (toText.trim()) assert.doesNotMatch(res.html, /Gudang/);
  }
});

test("repricing an old cangkang draft ignores customer tolerance", async () => {
  const line = { plannedWeightKg: 30960, actualWeightKg: 30780, trip: trips[0] };
  const draft = { id: "old", status: "DRAFT", sourceType: "SINGLE_TRIP_GROUP",
    tolerancePercent: 0.3, customerId: "sss", singleTripLines: [line], payments: [] };
  prisma.$transaction = async run => run({
    invoice: { findUnique: async () => draft, update: async ({ data }) => Object.assign(draft, data) },
    singleTripInvoiceLine: { update: async ({ data }) => Object.assign(line, data) },
  });
  const res = { status() { return this; }, json(body) { this.body = body; } };
  await handler("/invoices/:id/draft", "patch")({ params: { id: draft.id },
    body: { ratePerKg: 485, issuedAt: "2026-12-22", dueAt: "2027-01-15" } }, res);
  assert.ok(res.body.ok, res.body.error);
  assert.equal(line.billableWeightKg, 30780);
  assert.equal(draft.tolerancePercent, 0.3);
  assert.ok(Math.abs(draft.cargoLossQuantity - 87.12) < 1e-6);
  assert.equal(line.amount, 14928300);
  assert.equal(draft.total, 14928300);
  assert.equal(draft.discount, 298566);
});
