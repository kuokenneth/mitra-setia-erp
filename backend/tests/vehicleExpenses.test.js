const test = require("node:test");
const assert = require("node:assert/strict");
const { summarize, monthRange } = require("../src/services/vehicleExpenses");

test("report periods use Jakarta midnight and handle leap days and year rollover", () => {
  assert.equal(monthRange("2024-02").toISOString(), "2024-01-31T17:00:00.000Z");
  assert.equal(monthRange("2024-02", 1).toISOString(), "2024-02-29T17:00:00.000Z");
  assert.equal(summarize("2024-02", []).days.at(-1).date, "2024-02-29");
  assert.equal(summarize("2026-02", []).days.length, 28);
  assert.equal(summarize("2026-04", []).days.length, 30);
  assert.equal(summarize("2026-12", []).days.length, 31);
  assert.equal(monthRange("2026-01", -1).toISOString(), "2025-11-30T17:00:00.000Z");
});

test("monthly summary includes empty days, signed adjustments, and unpriced transactions", () => {
  const result = summarize("2024-02", [
    { date: "2023-09-30", amount: 15, category: "FUEL" },
    { date: "2024-01-15", amount: 100, category: "FUEL" },
    { date: "2024-02-01", amount: 180, category: "INVENTORY_USE" },
    { date: "2024-02-01", amount: -30, category: "INVENTORY_RETURN" },
    { date: "2024-02-29", amount: null, category: "INVENTORY_USE" },
  ]);
  assert.deepEqual(result.trend.map(row => row.total), [15, 0, 0, 0, 100, 150]);
  assert.equal(result.days[0].rows.length, 2);
  assert.equal(result.days[0].total, 150);
  assert.deepEqual(result.days[1], { date: "2024-02-02", rows: [], total: 0 });
  assert.equal(result.total, 150);
  assert.equal(result.previous, 100);
  assert.equal(result.average, 150 / 29);
  assert.equal(result.change, 50);
  assert.equal(result.count, 3);
  assert.equal(result.unpriced, 1);
  assert.equal(summarize("2024-03", []).change, null);
});

test("submitted expenses appear on their transaction date without affecting cash totals", () => {
  const result = summarize("2026-12", [
    { date: "2026-11-15", status: "SUBMITTED", amount: 100, category: "FUEL" },
    { date: "2026-12-09", status: "SUBMITTED", amount: 70, category: "FUEL" },
    { date: "2026-12-09", status: "PAID", amount: 50, category: "FUEL" },
  ]);
  assert.equal(result.days[8].rows.length, 2);
  assert.equal(result.days[8].total, 50);
  assert.equal(result.previous, 0);
  assert.equal(result.total, 50);
  assert.deepEqual(result.categories, [{ category: "FUEL", total: 50 }]);
});

const databaseUrl = process.env.VEHICLE_EXPENSES_TEST_DATABASE_URL;
test("PostgreSQL includes direct vehicle expenses and counts paid expenses, excluding voids", { skip: !databaseUrl }, async () => {
  const { randomUUID } = require("node:crypto");
  const { PrismaClient } = require("@prisma/client");
  const { loadReport } = require("../src/services/vehicleExpenses");
  const url = new URL(databaseUrl);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname.startsWith("/vehicle_report_test"));
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const rollback = new Error("Rollback report fixtures");
  try {
    await prisma.$transaction(async tx => {
      const tag = randomUUID();
      const expenseDate = new Date("2024-02-29T23:59:59+07:00");
      const user = await tx.user.create({ data: { email: `${tag}@example.test`, password: "unused" } });
      const truck = await tx.truck.create({ data: { plateNumber: tag } });
      const trip = await tx.trip.create({ data: { truckId: truck.id } });
      const job = await tx.truckMaintenance.create({ data: { truckId: truck.id, number: tag, title: "Servis" } });
      const item = await tx.item.create({ data: { sku: tag, name: tag } });
      const movement = await tx.stockMovement.create({ data: {
        itemId: item.id, maintenanceId: job.id, type: "OUT", qty: 1, totalCost: 100, createdAt: expenseDate,
      } });
      const supplier = await tx.supplier.create({ data: { name: tag } });
      const bill = await tx.supplierBill.create({ data: {
        supplierId: supplier.id, number: tag, invoiceNumber: tag, invoiceDate: expenseDate, amount: 100,
        createdById: user.id, status: "PAID",
        repairItems: { create: { movementId: movement.id, qty: 1, unitPrice: 100, amount: 100 } },
      } });
      const payment = await tx.purchasePayment.create({ data: {
        supplierBillId: bill.id, number: tag, amount: 100, method: "CASH", status: "PAID",
        paidAt: expenseDate, createdById: user.id,
      } });
      const expense = { truckId: truck.id, tripId: trip.id, expenseDate, reason: "BBM", category: "FUEL", amount: 50 };
      const voided = await tx.expense.create({ data: { ...expense, status: "APPROVED" } });
      await tx.journalEntry.create({ data: {
        number: tag, description: "Void fixture", status: "VOID", sourceType: "EXPENSE_PAYMENT", sourceId: voided.id,
      } });
      const mirror = { ...expense, category: "SPAREPART", status: "APPROVED", notes: `AUTO_SUPPLIER_PAYMENT:${payment.id}`, amount: 100 };
      await tx.expense.createMany({ data: [
        { ...expense, status: "APPROVED" },
        { ...expense, truckId: null, status: "APPROVED" },
        { ...expense, tripId: null, status: "PAID" },
        { ...expense, tripId: null, status: "SUBMITTED", amount: 70 },
        mirror, mirror,
      ] });
      const filters = { truckId: truck.id, month: "2024-02", category: "", q: "" };
      const cash = await loadReport(tx, { ...filters, view: "cash" });
      const inventory = await loadReport(tx, { ...filters, view: "inventory" });
      assert.equal(cash.days.at(-1).date, "2024-02-29");
      assert.equal(cash.count, 5);
      assert.equal(cash.total, 250);
      const direct = cash.days.at(-1).rows.filter(row => row.source === "Pengeluaran langsung kendaraan");
      assert.deepEqual(direct.map(row => row.status).sort(), ["PAID", "SUBMITTED"]);
      assert.equal(inventory.count, 1);
      assert.equal(inventory.total, 100);
      throw rollback;
    }, { timeout: 15000 });
  } catch (error) {
    if (error !== rollback) throw error;
  } finally {
    await prisma.$disconnect();
  }
});
