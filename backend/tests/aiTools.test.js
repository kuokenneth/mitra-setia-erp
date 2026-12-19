// Mitra AI tool tests (no database or network required).
const test = require("node:test");
const assert = require("node:assert/strict");
const { createFakePrisma } = require("./helpers/fakePrisma");
const { computeOrderProgress } = require("../src/utils/orderProgress");
const { runTool, toolsFor, ALL, ACCESS } = require("../src/ai/registry");
const { readOnlyPrisma, READ_METHODS } = require("../src/ai/readOnlyPrisma");
const { resolveTruck, resolveItem, matchScore } = require("../src/ai/resolve");
const { classify, sum } = require("../src/ai/expenseRules");
const { resolvePeriod } = require("../src/ai/time");

const NOW = new Date("2026-12-18T10:00:00+07:00");
const OWNER = { id: "u-owner", name: "Pak Owner", role: "OWNER" };
const d = (s) => new Date(`${s}T09:00:00+07:00`);

function turnCtx(prisma, user = OWNER) {
  return { prisma, user, now: NOW, stamp: "18 Desember 2026 10.00 WIB", turn: { visualSeq: 0, visuals: [], sources: [], entities: [] }, log: () => {} };
}
async function call(prisma, name, args, user) {
  const ctx = turnCtx(prisma, user);
  const res = await runTool(ctx, name, JSON.stringify(args));
  return { ...res, data: JSON.parse(res.output), turn: ctx.turn };
}

const truckA = { id: "truck-a-0001", plateNumber: "BK 1234 AB", brand: "Hino", model: "FM260", status: "DISPATCH", gpsDeviceId: null };
const truckB = { id: "truck-b-0002", plateNumber: "BK 1234 CD", brand: "Fuso", model: "Fighter", status: "READY", gpsDeviceId: null };
const truckC = { id: "truck-c-0003", plateNumber: "BK 9031 LO", brand: "Isuzu", model: "Giga", status: "READY", gpsDeviceId: null };

/* ---------------------------------------------------------------- orders */
test("order remaining quantity follows allocation, excludes cancelled trips and never double counts", () => {
  const order = { qty: 100, trips: [
    { status: "COMPLETED", qtyPlanned: 30, qtyActual: 29.5 },
    { status: "COMPLETED", qtyPlanned: 30, qtyActual: null },
    { status: "DISPATCHED", qtyPlanned: 25, qtyActual: null },
    { status: "CANCELLED", qtyPlanned: 30, qtyActual: null },
  ] };
  const p = computeOrderProgress(order);
  assert.equal(p.tripped, 85);
  assert.equal(p.remaining, 15);
  assert.equal(p.delivered, 59.5);
  assert.equal(p.inProgress, 25);
  assert.equal(p.cargoLoss, 0.5);
  // delivered + in progress + remaining never exceeds the order (plus cargo loss)
  assert.ok(p.delivered + p.inProgress + p.remaining <= order.qty);
  // Multi-stop allocations replace the trip list.
  const multi = computeOrderProgress({ qty: 50, trips: [{ status: "COMPLETED", qtyPlanned: 999 }], tripAllocations: [{ qtyPlanned: 20, qtyActual: 20, trip: { id: "t", status: "COMPLETED" } }] });
  assert.equal(multi.tripped, 20);
  assert.equal(multi.remaining, 30);
  assert.equal(computeOrderProgress({ qty: null, trips: [] }).remaining, null);
});

test("getOrderProgress resolves an order number and returns non-overlapping quantities", async () => {
  const order = { id: "order-0001-xx", orderNo: "ORD-2612-0001", customerName: "PT MAL", status: "IN_PROGRESS", qty: 100, unit: "TON", createdAt: d("2026-12-01"), plannedAt: d("2026-12-02"),
    customer: { id: "c1", name: "PT Mitra Agro Lestari" }, pickupLocation: { name: "Belawan" }, destinationLocation: { name: "Kisaran" },
    trips: [
      { id: "trip-1", tripNo: "TRP-1", status: "COMPLETED", qtyPlanned: 30, qtyActual: 30, completedAt: d("2026-12-10"), createdAt: d("2026-12-09") },
      { id: "trip-2", tripNo: "TRP-2", status: "COMPLETED", qtyPlanned: 30, qtyActual: 29, completedAt: d("2026-12-15"), createdAt: d("2026-12-14") },
      { id: "trip-3", tripNo: "TRP-3", status: "DISPATCHED", qtyPlanned: 30, dispatchedAt: d("2026-12-17"), createdAt: d("2026-12-17") },
    ], tripAllocations: [] };
  const db = createFakePrisma({ order: [order] });
  const r = await call(db, "getOrderProgress", { orderRef: "ORD-2612-0001" });
  assert.equal(r.ok, true);
  const q = r.data.quantities;
  assert.deepEqual([q.ordered, q.allocatedToTrips, q.remainingToAllocate, q.inTransitOrPlanned, q.deliveredCompleted, q.cargoLoss], [100, 90, 10, 30, 59, 1]);
  assert.equal(r.data.estimate.tripsNeededForRemaining, 1);
  assert.equal(r.data.deadline, null, "the ERP has no order deadline field — never invent one");
  assert.ok(r.data.visualsAvailable.length >= 1);
  assert.equal(r.turn.sources[0].href, "/orders/order-0001-xx");
});

/* ------------------------------------------------------------ expenses */
function expense(id, category, amount, status = "PAID", extra = {}) {
  return { id, category, amount, status, currency: "IDR", components: null, reason: `Biaya ${category}`, notes: null, expenseDate: d("2026-12-10"), paymentMethod: "CASH", tripId: null, truckId: null, ...extra };
}

test("expense rules: components are split once, advances and submitted are separated", () => {
  const rows = [
    expense("e1", "FUEL", 1000000, "PAID", { components: [{ category: "FUEL", amount: 700000 }, { category: "TOLL_PARKING", amount: 300000 }] }),
    expense("e2", "PANJAR", 500000, "APPROVED"),
    expense("e3", "LOADING_UNLOADING", 200000, "SUBMITTED"),
    expense("e4", "EMPLOYEE_RECEIVABLE", 900000, "PAID"),
    // Invalid breakdown (sum mismatch) must count the parent only.
    expense("e5", "OTHER", 100000, "PAID", { components: [{ category: "OTHER", amount: 60000 }, { category: "FUEL", amount: 60000 }] }),
  ];
  const b = classify(rows);
  assert.equal(sum(b.costs), 1100000);
  assert.deepEqual(b.costs.map((l) => l.category).sort(), ["FUEL", "OTHER", "TOLL_PARKING"]);
  assert.equal(sum(b.advances), 500000);
  assert.equal(sum(b.submitted), 200000);
  assert.equal(sum(b.excluded), 900000);
  assert.equal(sum(b.costs) + sum(b.advances) + sum(b.submitted) + sum(b.excluded), rows.reduce((s, r) => s + r.amount, 0), "every rupiah lands in exactly one bucket");
});

function tripFixture(extraExpenses = []) {
  const trip = { id: "trip-0001-xx", tripNo: "TRP-2612-007", status: "COMPLETED", purpose: "DELIVERY", phase: "COMPLETED", truckId: truckA.id, truck: truckA, qtyPlanned: 30, qtyActual: 30, unitSnap: "TON",
    dispatchedAt: d("2026-12-08"), arrivedAt: d("2026-12-09"), completedAt: d("2026-12-10"), plateNumberSnap: truckA.plateNumber, driverNameSnap: "Budi", driverUser: { id: "drv1", name: "Budi" },
    order: { id: "order-1", orderNo: "ORD-1", qty: 30, unit: "TON", customerName: "PT MAL", customer: { name: "PT MAL" }, invoices: [{ id: "inv1", number: "INV-1", sourceType: "ORDER", status: "SENT", total: 9000000, billableQuantity: 30000, tolerancePercent: 0 }], trips: [{ id: "trip-0001-xx", status: "COMPLETED", qtyActual: 30, qtyPlanned: 30 }] },
    invoiceLines: [], materialInvoices: [], dispatchLetter: { number: "SP-1" } };
  const linked = (e) => ({ ...e, tripId: trip.id, trip: { id: trip.id, tripNo: trip.tripNo, truckId: truckA.id }, truck: null });
  const expenses = [
    linked(expense("x-fuel", "FUEL", 2500000)),
    linked(expense("x-toll", "TOLL_PARKING", 600000, "APPROVED")),
    linked(expense("x-panjar", "PANJAR", 1000000)),
    linked(expense("x-sub", "LOADING_UNLOADING", 800000, "SUBMITTED")),
    linked(expense("x-void", "FUEL", 400000)),
    linked(expense("x-mirror", "SPAREPART", 999000, "PAID", { notes: "AUTO_SUPPLIER_PAYMENT:pay1" })),
    ...extraExpenses,
  ];
  return createFakePrisma({ trip: [trip], expense: expenses, journalEntry: [{ status: "VOID", sourceType: "EXPENSE_PAYMENT", sourceId: "x-void" }] });
}

test("getTripDetails: accurate totals, advances apart, voided and supplier-mirror expenses excluded", async () => {
  const loose = { ...expense("x-loose", "FUEL", 300000), truckId: truckA.id, truck: { id: truckA.id, plateNumber: truckA.plateNumber }, trip: null, expenseDate: d("2026-12-09") };
  const db = tripFixture([loose]);
  const r = await call(db, "getTripDetails", { tripRef: "TRP-2612-007" });
  const e = r.data.expenses;
  assert.equal(e.finalCostsTotal, 3100000, "FUEL 2.5jt + TOL 0.6jt; void and supplier mirror excluded");
  assert.equal(e.advancesTotal, 1000000);
  assert.equal(e.totalAsInProfitReport, 4100000, "matches Profit Armada: all paid/approved trip expenses");
  assert.equal(e.submittedNotPaidTotal, 800000);
  assert.equal(e.unallocatedTruckExpensesNearTrip.total, 300000, "truck expense without a trip is reported as unallocated, not added");
  assert.equal(r.data.profitability.revenueRecognized, 9000000);
  assert.equal(r.data.profitability.netContributionProfitReport, 9000000 - 4100000);
  assert.equal(r.data.profitability.costPerTonne, Math.round(3100000 / 30));
  assert.equal(r.data.profitability.costPerKm, null);
});

test("trip profitability is hidden from users without the fleet report permission", async () => {
  const r = await call(tripFixture(), "getTripDetails", { tripRef: "TRP-2612-007" }, { id: "u2", role: "ADMIN", canViewFleetProfitability: false });
  assert.equal(typeof r.data.profitability, "string");
});

test("compareExpenses compares two months for one truck and explains the increase", async () => {
  const mk = (id, cat, amount, day) => ({ ...expense(id, cat, amount, "PAID", { expenseDate: d(day), truckId: truckA.id }), truck: { id: truckA.id, plateNumber: truckA.plateNumber }, trip: null });
  const db = createFakePrisma({ truck: [truckA, truckC], expense: [
    mk("n1", "FUEL", 5000000, "2026-11-05"), mk("n2", "SPAREPART", 7500000, "2026-11-20"),
    mk("o1", "FUEL", 4000000, "2026-10-05"), mk("o2", "SPAREPART", 1000000, "2026-10-21"),
    { ...mk("other", "FUEL", 9999999, "2026-11-06"), truckId: truckC.id, truck: { id: truckC.id, plateNumber: truckC.plateNumber } },
  ], journalEntry: [], trip: [] });
  const r = await call(db, "compareExpenses", { truck: "BK 1234 AB", current: { month: "2026-11" }, previous: { month: "2026-10" } });
  assert.equal(r.data.current.finalCosts, 12500000);
  assert.equal(r.data.previous.finalCosts, 5000000);
  assert.equal(r.data.change, 7500000);
  assert.equal(r.data.changePercent, 150);
  assert.equal(r.data.byCategory[0].category, "SPAREPART");
  assert.equal(r.data.largestTransactionsInRisingCategories[0].id, "n2");
});

/* ----------------------------------------------------------- inventory */
test("searchInventoryItems reports stock by warehouse, serialized units and FIFO value accurately", async () => {
  const oil = { id: "item-oil-0001", name: "Oli Mesin 15W-40", sku: "OLI-1540", brand: "Meditran", partNumber: null, aliases: ["oli 15w40"], unit: "LTR", category: "OIL", isSerialized: false };
  const tyre = { id: "item-tyre-001", name: "Ban 1000-20", sku: "BAN-1000", brand: "Bridgestone", partNumber: null, aliases: [], unit: "PCS", category: "TIRE", isSerialized: true };
  const db = createFakePrisma({
    item: [oil, tyre],
    inventoryStock: [{ itemId: oil.id, qty: 120, location: { name: "Gudang Medan" } }, { itemId: oil.id, qty: 40, location: { name: "Gudang Belawan" } }],
    stockUnit: [{ itemId: tyre.id, status: "IN_STOCK" }, { itemId: tyre.id, status: "IN_STOCK" }, { itemId: tyre.id, status: "ASSIGNED" }],
    inventoryBatch: [{ itemId: oil.id, remainingQty: 100, unitPrice: 50000 }, { itemId: oil.id, remainingQty: 60, unitPrice: 52000 }],
    stockMovement: [{ itemId: oil.id, type: "OUT", qty: 90, totalCost: 4500000, createdAt: d("2026-11-15") }],
    purchaseOrderItem: [{ itemId: oil.id, qty: 200, receivedQty: 150, purchaseOrder: { status: "PARTIALLY_RECEIVED" } }],
  });
  const r = await call(db, "searchInventoryItems", { q: "oli 15w40" });
  const it = r.data.items[0];
  assert.equal(it.name, "Oli Mesin 15W-40");
  assert.equal(it.inStock, 160);
  assert.equal(it.byLocation.length, 2);
  assert.equal(it.valueFifo, 100 * 50000 + 60 * 52000);
  assert.equal(it.avgMonthlyUse, 30);
  assert.equal(it.onOpenPurchaseOrders, 50);
  const t = await call(db, "searchInventoryItems", { q: "BAN-1000" });
  assert.equal(t.data.items[0].inStock, 2, "serialized stock counts units in the warehouse only");
});

test("cross-module: oil usage per truck is compared with completed trips", async () => {
  const db = createFakePrisma({
    item: [],
    stockMovement: [
      { type: "OUT", stockUnitId: null, createdAt: d("2026-11-03"), qty: 20, totalCost: 1000000, itemId: "oil", toTruckId: null, item: { name: "Oli", unit: "LTR", category: "OIL" }, maintenance: { truckId: truckA.id, status: "DONE" } },
      { type: "OUT", stockUnitId: null, createdAt: d("2026-11-20"), qty: 10, totalCost: 500000, itemId: "oil", toTruckId: truckC.id, item: { name: "Oli", unit: "LTR", category: "OIL" }, maintenance: null },
      { type: "OUT", stockUnitId: null, createdAt: d("2026-11-21"), qty: 50, totalCost: 900000, itemId: "oil", toTruckId: null, item: { name: "Oli", unit: "LTR", category: "OIL" }, maintenance: { truckId: truckC.id, status: "CANCELLED" } },
    ],
    truckSparePartAssignment: [],
    truck: [truckA, truckC],
    trip: [
      { truckId: truckA.id, status: "COMPLETED", completedAt: d("2026-11-10") }, { truckId: truckA.id, status: "COMPLETED", completedAt: d("2026-11-12") },
      { truckId: truckC.id, status: "COMPLETED", completedAt: d("2026-11-11") }, { truckId: truckC.id, status: "COMPLETED", completedAt: d("2026-11-12") },
      { truckId: truckC.id, status: "COMPLETED", completedAt: d("2026-11-13") }, { truckId: truckC.id, status: "COMPLETED", completedAt: d("2026-11-14") },
      { truckId: truckC.id, status: "COMPLETED", completedAt: d("2026-11-15") },
    ],
  });
  const r = await call(db, "getSparePartUsage", { groupBy: "truck", category: "OIL", period: { from: "2026-09-01", to: "2026-11-30" } });
  const [first, second] = r.data.rows;
  assert.equal(first.label, "BK 1234 AB");
  assert.equal(first.qtyPerTrip, 10);
  assert.equal(second.label, "BK 9031 LO");
  assert.equal(second.qty, 10, "cancelled service job is excluded");
  assert.equal(second.qtyPerTrip, 2);
});

/* ------------------------------------------------- ambiguity & missing */
test("ambiguous truck references are returned as choices, never guessed", async () => {
  const db = createFakePrisma({ truck: [truckA, truckB, truckC] });
  const r = await resolveTruck(db, "1234");
  assert.equal(r.status, "ambiguous");
  assert.deepEqual(r.candidates.map((c) => c.label.split(" ·")[0]).sort(), ["BK 1234 AB", "BK 1234 CD"]);
  assert.equal((await resolveTruck(db, "bk9031lo")).record.id, truckC.id, "spacing and case do not matter");
  assert.equal((await resolveTruck(db, "BK 9031 L0")).record?.id, truckC.id, "one typo is forgiven");
  const tool = await call(db, "getTruckOverview", { truck: "1234" });
  assert.equal(tool.data.status, "ambiguous");
  assert.equal(tool.data.candidates.length, 2);
});

test("missing data is reported as not found or empty instead of invented", async () => {
  const db = createFakePrisma({ truck: [truckC], order: [], item: [], expense: [], journalEntry: [], trip: [] });
  assert.equal((await call(db, "getOrderProgress", { orderRef: "ORD-404" })).data.status, "not_found");
  assert.equal((await call(db, "getTruckExpenses", { truck: "BK 7777 ZZ" })).data.status, "not_found");
  assert.equal((await call(db, "searchInventoryItems", { q: "kampas kopling xyz" })).data.status, "not_found");
  const summary = await call(db, "getExpenseSummary", { period: { month: "2026-11" } });
  assert.equal(summary.data.finalCostsTotal, 0);
  assert.equal((await resolveItem(db, "")).status, "not_found");
});

test("fuzzy item matching handles abbreviations and punctuation", () => {
  assert.ok(matchScore("oli 15w40", "Oli Mesin 15W-40") >= 60);
  assert.ok(matchScore("15w-40", "OLI-1540 15W40") >= 60);
  assert.equal(matchScore("ban", ""), 0);
});

/* ------------------------------------------------ security & read-only */
test("read-only Prisma view blocks every write, raw query and transaction", async () => {
  const db = readOnlyPrisma(createFakePrisma({ expense: [expense("e1", "FUEL", 1)] }));
  for (const op of ["create", "update", "delete", "upsert", "deleteMany", "updateMany", "createMany"]) {
    assert.throws(() => db.expense[op]({}), /hanya dapat membaca/i, op);
  }
  for (const op of ["$executeRaw", "$queryRaw", "$queryRawUnsafe", "$executeRawUnsafe", "$transaction", "$connect"]) {
    assert.throws(() => db[op], /hanya dapat membaca/i, op);
  }
  assert.equal((await db.expense.findMany({})).length, 1);
});

test("unbounded reads are capped", async () => {
  const fake = createFakePrisma({ item: Array.from({ length: 2500 }, (_, i) => ({ id: `i${i}` })) });
  const rows = await readOnlyPrisma(fake).item.findMany({});
  assert.equal(rows.length, 2000);
});

test("every tool only ever calls read methods", async () => {
  // A database that answers every read with empty data and records each call.
  const seen = [];
  const empty = new Proxy({}, { get: (_, modelName) => new Proxy({}, { get: (__, method) => async () => {
    seen.push(`${String(modelName)}.${String(method)}`);
    return { findMany: [], groupBy: [], count: 0, aggregate: { _count: { _all: 0 }, _sum: {} } }[method] ?? null;
  } }) });
  const sample = {
    searchOrders: { q: "x" }, getOrderProgress: { orderRef: "x" }, searchTrips: { status: ["DISPATCHED"] }, getTripDetails: { tripRef: "x" },
    searchTrucks: {}, getTruckOverview: { truck: "x" }, getTruckExpenses: { truck: "x" }, getTruckMaintenanceHistory: { truck: "x" },
    compareFleetCosts: {}, getDriverPerformance: {}, searchInventoryItems: {}, getInventoryMovements: {}, getSparePartUsage: { groupBy: "month" },
    getRestockRecommendations: {}, getExpenseSummary: {}, findExpensesByAmount: { amount: 5200000, paymentMethod: "CASH" }, findAnomalies: {}, compareExpenses: {}, getSupplierPayables: {}, getCustomerReceivables: {},
    getRevenueSummary: {}, getPurchaseOrders: {}, getSparePartPriceHistory: { item: "x" }, getOperationalSummary: {},
    queryRecords: { entity: "expense", groupBy: ["category"], aggregate: { sum: ["amount"] } },
  };
  assert.deepEqual(Object.keys(sample).sort(), ALL.map((t) => t.name).sort(), "every registered tool is exercised");
  for (const [name, args] of Object.entries(sample)) {
    const r = await call(empty, name, args);
    assert.ok(r.data.status !== "error", `${name}: ${r.data.message}`);
  }
  const methods = new Set(seen.map((s) => s.split(".")[1]));
  for (const m of methods) assert.ok(READ_METHODS.has(m), `write-like method used: ${m}`);
});

test("tool access follows ERP roles and the result never includes unknown tools", async () => {
  assert.equal(toolsFor({ role: "DRIVER" }).length, 0);
  const sparepart = toolsFor({ role: "SPAREPART_ADMIN" }).map((t) => t.name);
  assert.ok(sparepart.includes("searchInventoryItems"));
  assert.ok(!sparepart.includes("getExpenseSummary"));
  assert.ok(!toolsFor({ role: "STAFF" }).map((t) => t.name).includes("queryRecords"));
  const workshop = toolsFor({ role: "STAFF", allowedPages: ["/inventory", "/purchasing"] }).map((t) => t.name);
  assert.ok(!workshop.includes("getTripDetails"));
  assert.deepEqual(Object.keys(ACCESS).sort(), ALL.map((t) => t.name).sort());
  const db = createFakePrisma({});
  const denied = await call(db, "getExpenseSummary", {}, { id: "s", role: "SPAREPART_ADMIN" });
  assert.equal(denied.ok, false);
  assert.equal(denied.data.status, "forbidden");
  const unknown = await call(db, "deleteExpense", { id: "e1" });
  assert.equal(unknown.data.status, "forbidden", "a tool name invented by the model is refused");
});

test("invalid or injected tool arguments are rejected by validation", async () => {
  const db = createFakePrisma({});
  const bad = await call(db, "getTruckOverview", { truck: "x".repeat(500) });
  assert.equal(bad.data.status, "invalid_arguments");
  const q = await call(db, "queryRecords", { entity: "user", filters: [] });
  assert.equal(q.data.status, "invalid_arguments", "users/passwords are not a queryable entity");
  const field = await call(db, "queryRecords", { entity: "expense", filters: [{ field: "password", op: "eq", value: "x" }] });
  assert.equal(field.data.status, "error");
  assert.match(field.data.message, /tidak diizinkan/);
  const notJson = await runTool(turnCtx(db), "searchTrucks", "{not json");
  assert.equal(JSON.parse(notJson.output).status, "invalid_arguments");
});

test("periods use Jakarta boundaries and reject oversized ranges", () => {
  const nov = resolvePeriod({ month: "2026-11" });
  assert.equal(nov.gte.toISOString(), "2026-10-31T17:00:00.000Z");
  assert.equal(nov.lt.toISOString(), "2026-11-30T17:00:00.000Z");
  assert.throws(() => resolvePeriod({ from: "2020-01-01", to: "2026-12-01" }), /maksimal/);
  assert.throws(() => resolvePeriod({ month: "2026-13" }), /YYYY-MM/);
});

test("findExpensesByAmount: '5.2 jt tunai' suggests the real 5.025.000 cash expense instead of 'not found'", async () => {
  const mk = (id, amount, extra = {}) => ({ ...expense(id, "FUEL", amount, "PAID", { expenseDate: d("2026-11-14"), ...extra }), truck: { id: truckA.id, plateNumber: truckA.plateNumber }, trip: null });
  const db = createFakePrisma({ truck: [truckA], journalEntry: [], trip: [], expense: [
    mk("real", 5025000, { reason: "Solar 3 trip Kuala Tanjung" }),
    mk("transfer", 5200000, { paymentMethod: "BANK_TRANSFER" }), // exact amount but not cash
    mk("small", 150000),
    mk("combo", 6000000, { category: "TOLL_PARKING", components: [{ category: "TOLL_PARKING", amount: 800000 }, { category: "SPAREPART", amount: 5190000 }, { category: "OTHER", amount: 10000 }] }),
    mk("old", 5200000, { expenseDate: d("2025-06-01") }), // outside the default 12 months
  ] });
  const r = await call(db, "findExpensesByAmount", { amount: 5200000, paymentMethod: "CASH" });
  assert.equal(r.data.exactMatches, 0);
  assert.ok(r.data.note.includes("kandidat terdekat"));
  const ids = r.data.nearest.map((n) => n.id);
  assert.ok(!ids.includes("transfer"), "payment method filter applies");
  assert.ok(!ids.includes("old"), "default period is the last 12 months");
  // Nearest first: the 5.19 jt component inside a combined expense, then the real 5.025.000.
  assert.equal(r.data.nearest[0].id, "combo");
  assert.equal(r.data.nearest[0].componentOf.total, 6000000);
  const real = r.data.nearest.find((n) => n.id === "real");
  assert.equal(real.amount, 5025000);
  assert.equal(real.difference, -175000);
  assert.equal(real.match, "close");
  assert.equal(real.paymentMethod, "Tunai");
  assert.equal(r.turn.visuals[0].type, "table");

  const exact = await call(db, "findExpensesByAmount", { amount: 5025000 });
  assert.equal(exact.data.exactMatches, 1);
  assert.equal(exact.data.nearest[0].id, "real");
});

test("findAnomalies flags a likely double entry, a high-fuel trip on its route and an unusually large expense — and nothing else", async () => {
  const route = { fromText: "Gudang Belawan", toText: "Kebun Aek Nabara" };
  const otherRoute = { fromText: "Belawan", toText: "Siantar" };
  const trip = (id, day, extra = {}) => ({ id, tripNo: `TR-${id}`, status: "COMPLETED", plannedDepartAt: d(day), completedAt: d(day), createdAt: d(day), truckId: truckA.id, truck: { id: truckA.id, plateNumber: truckA.plateNumber }, order: route, ...extra });
  const trips = [
    trip("t1", "2026-11-25"), trip("t2", "2026-11-28"), trip("t3", "2026-12-02"), trip("t4", "2026-12-05"), trip("t5", "2026-12-12"),
    trip("o1", "2026-12-03", { order: otherRoute }), trip("o2", "2026-12-06", { order: otherRoute }),
  ];
  const ex = (id, cat, amount, day, extra = {}) => ({ ...expense(id, cat, amount, "PAID", { expenseDate: d(day), truckId: truckA.id, ...extra }), truck: { id: truckA.id, plateNumber: truckA.plateNumber }, trip: extra.tripId ? { id: extra.tripId, tripNo: `TR-${extra.tripId}` } : null });
  const expenses = [
    ex("f1", "FUEL", 2000000, "2026-11-25", { tripId: "t1" }), ex("f2", "FUEL", 2100000, "2026-11-28", { tripId: "t2" }),
    ex("f3", "FUEL", 1900000, "2026-12-02", { tripId: "t3" }), ex("f4", "FUEL", 2050000, "2026-12-05", { tripId: "t4" }),
    ex("f5", "FUEL", 3400000, "2026-12-12", { tripId: "t5" }), // +65% vs route median -> flagged
    ex("g1", "FUEL", 4000000, "2026-12-03", { tripId: "o1" }), ex("g2", "FUEL", 4100000, "2026-12-06", { tripId: "o2" }), // route with <3 trips: not compared
    ex("d1", "TOLL_PARKING", 450000, "2026-12-08"), ex("d2", "TOLL_PARKING", 450000, "2026-12-09"), // same within 3 days -> possible double
    ex("d3", "TOLL_PARKING", 450000, "2026-12-16"), // 7 days later: not a double
    ...[1, 2, 3, 4, 5].map((i) => ex(`s${i}`, "SPAREPART", 400000 + i * 10000, `2026-12-0${i}`)),
    ex("big", "SPAREPART", 4800000, "2026-12-14", { reason: "Ganti kopling" }), // ~11x median -> unusual
    ex("rej", "SPAREPART", 9000000, "2026-12-15", { status: "REJECTED" }), // rejected: ignored
    ex("pj", "PANJAR", 9000000, "2026-12-15"), // advance: not "unusual amount"
  ];
  const db = createFakePrisma({ truck: [truckA], trip: trips, expense: expenses, journalEntry: [] });
  const r = await call(db, "findAnomalies", { period: { from: "2026-12-01", to: "2026-12-18" } });
  assert.equal(r.data.counts.possibleDuplicates, 1);
  assert.deepEqual([r.data.possibleDuplicates[0].first.id, r.data.possibleDuplicates[0].second.id], ["d1", "d2"]);
  assert.equal(r.data.counts.fuelPerTripHigh, 1);
  assert.equal(r.data.fuelPerTripHigh[0].tripNo, "TR-t5");
  assert.equal(r.data.fuelPerTripHigh[0].routeMedian, 2050000);
  assert.equal(r.data.routesCompared, 1);
  assert.equal(r.data.counts.unusualAmounts, 1);
  assert.equal(r.data.unusualAmounts[0].id, "big");
  assert.match(r.data.note, /bukan bukti/);
  assert.equal(r.turn.visuals[0].type, "table");
  assert.equal(r.turn.visuals[0].rows.length, 3);

  const clean = await call(createFakePrisma({ truck: [truckA], trip: [], expense: [ex("only", "FUEL", 100000, "2026-12-10")], journalEntry: [] }), "findAnomalies", {});
  assert.equal(clean.turn.visuals[0].type, "cards");
});
