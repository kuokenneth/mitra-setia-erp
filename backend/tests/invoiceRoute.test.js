const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { prisma } = require("../src/prisma");
const router = require("../src/routes/receivables");
const handler = (path, method) => router.stack.find(layer =>
  layer.route?.path === path && layer.route.methods[method]
).route.stack.at(-1).handle;

const trips = ["A", "B"].map(id => Object.freeze({
  id, billingCustomerName: "SSS", cargoCategorySnap: "CANGKANG",
  qtyActual: 1000, unitSnap: "KG", fromText: "GPS Utama", toText: "Gudang " + id,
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
      contractSubtotal: "0", sourceType: "SINGLE_TRIP_GROUP", singleTripIds: ["A", "B"], customerName: "SSS",
      issuedAt: "2026-12-15", dueAt: "2027-01-15", fromText: " Pabrik & Kebun ", toText,
    } }, res);
    assert.equal(res.code, 201, JSON.stringify(res.body));
    assert.equal(invoice.manualData.fromText, "Pabrik & Kebun");
    assert.equal(invoice.manualData.toText, toText.trim());
    invoice.total = 1250000;
    invoice.discount = 25000;
    await handler("/invoices/:id/print", "get")({ params: { id: invoice.id } }, res);
    assert.ok(res.html.split("1.250.000").length >= 3, "receipt and detail use the total before withholding");
    assert.doesNotMatch(res.html, /1\.225\.000|<th>Tgl<\/th>/);
    assert.match(res.html, /<th>No\. Polisi<\/th><th>Tgl Bongkar<\/th>/);
    assert.ok(res.html.split("Pabrik &amp; Kebun").length >= 3, "receipt and details");
    assert.doesNotMatch(res.html, /GPS Utama/);
    assert.match(res.html, toText.trim() ? /Pelabuhan/ : /Gudang A, Gudang B/);
    if (toText.trim()) assert.doesNotMatch(res.html, /Gudang/);
  }
});
