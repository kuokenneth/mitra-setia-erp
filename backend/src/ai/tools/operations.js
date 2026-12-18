const { z } = require("zod");
const { jakartaDay, resolvePeriod, currentMonth } = require("../time");
const { TRUCK_STATUS, TRIP_STATUS } = require("../format");
const { computeOrderProgress } = require("../../utils/orderProgress");
const V = require("../visuals");

const definitions = [
  {
    name: "getOperationalSummary",
    description: "Ringkasan kondisi perusahaan saat ini: armada per status, trip aktif per status, trip selesai hari ini & bulan ini, pesanan terbuka dan sisa qty, pengeluaran yang menunggu pembayaran/persetujuan, utang pemasok & piutang lewat tempo, STNK yang segera habis. Gunakan untuk 'bagaimana kondisi hari ini', 'ringkasan operasional', atau sebagai pembuka analisis.",
    parameters: { type: "object", additionalProperties: false, properties: {} },
    schema: z.object({}).passthrough(),
    async handler({ db, now }) {
      const today = resolvePeriod({ from: jakartaDay(now), to: jakartaDay(now) });
      const month = resolvePeriod({ month: currentMonth(now) });
      const [trucks, activeTrips, doneToday, doneMonth, openOrders, submitted, paidAwaiting, bills, invoices, stnk] = await Promise.all([
        db.truck.groupBy({ by: ["status"], _count: { _all: true } }),
        db.trip.groupBy({ by: ["status"], where: { status: { in: ["PLANNED", "DISPATCHED", "ARRIVED"] } }, _count: { _all: true } }),
        db.trip.count({ where: { status: "COMPLETED", completedAt: { gte: today.gte, lt: today.lt } } }),
        db.trip.count({ where: { status: "COMPLETED", completedAt: { gte: month.gte, lt: month.lt } } }),
        db.order.findMany({ where: { status: { in: ["CONFIRMED", "IN_PROGRESS"] } }, select: { id: true, qty: true, unit: true, trips: { select: { status: true, qtyPlanned: true, qtyActual: true } }, tripAllocations: { select: { qtyPlanned: true, qtyActual: true, trip: { select: { id: true, status: true } } } } }, take: 2000 }),
        db.expense.aggregate({ where: { status: "SUBMITTED" }, _sum: { amount: true }, _count: { _all: true } }),
        db.expense.aggregate({ where: { status: "PAID" }, _sum: { amount: true }, _count: { _all: true } }),
        db.supplierBill.findMany({ where: { status: { notIn: ["VOID", "PAID"] } }, select: { amount: true, dueDate: true, payments: { where: { status: "PAID" }, select: { amount: true } } }, take: 3000 }),
        db.invoice.findMany({ where: { status: { in: ["SENT", "PARTIALLY_PAID"] } }, select: { total: true, dueAt: true, payments: { select: { amount: true } } }, take: 3000 }),
        db.truck.count({ where: { stnkExpiry: { lte: new Date(now.getTime() + 30 * 86400000) } } }),
      ]);
      const remainingByUnit = {};
      for (const o of openOrders) { const p = computeOrderProgress(o); if (p.remaining != null) remainingByUnit[o.unit || "?"] = (remainingByUnit[o.unit || "?"] || 0) + p.remaining; }
      const payable = bills.map((b) => ({ out: Math.max(0, b.amount - b.payments.reduce((s, p) => s + p.amount, 0)), overdue: b.dueDate && new Date(b.dueDate) < now }));
      const receivable = invoices.map((i) => ({ out: Math.max(0, i.total - i.payments.reduce((s, p) => s + p.amount, 0)), overdue: new Date(i.dueAt) < now }));
      const sumOut = (rows, onlyOverdue) => rows.filter((r) => !onlyOverdue || r.overdue).reduce((s, r) => s + r.out, 0);
      const truckStatus = Object.fromEntries(trucks.map((t) => [TRUCK_STATUS[t.status], t._count._all]));
      const tripStatus = Object.fromEntries(activeTrips.map((t) => [TRIP_STATUS[t.status], t._count._all]));
      return {
        data: {
          asOf: jakartaDay(now), trucksByStatus: truckStatus, activeTripsByStatus: tripStatus, tripsCompletedToday: doneToday, tripsCompletedThisMonth: doneMonth,
          openOrders: openOrders.length, openOrderRemainingQtyByUnit: remainingByUnit,
          expensesSubmitted: { count: submitted._count._all, amount: submitted._sum.amount || 0, note: "Diajukan, belum dibayar" },
          expensesPaidAwaitingApproval: { count: paidAwaiting._count._all, amount: paidAwaiting._sum.amount || 0, note: "Sudah dibayar, menunggu persetujuan" },
          supplierPayables: { outstanding: sumOut(payable), overdue: sumOut(payable, true) },
          customerReceivables: { outstanding: sumOut(receivable), overdue: sumOut(receivable, true) },
          trucksWithStnkExpiringIn30Days: stnk,
        },
        visuals: [V.cards("Ringkasan operasional", [
          { label: "Trip aktif", value: activeTrips.reduce((s, t) => s + t._count._all, 0), format: "number" },
          { label: "Trip selesai bulan ini", value: doneMonth, format: "number" },
          { label: "Pesanan terbuka", value: openOrders.length, format: "number" },
          { label: "Pengeluaran diajukan", value: submitted._sum.amount || 0, format: "rupiah", hint: `${submitted._count._all} transaksi` },
          { label: "Utang pemasok", value: sumOut(payable), format: "rupiah", hint: `Lewat tempo ${new Intl.NumberFormat("id-ID").format(sumOut(payable, true))}` },
          { label: "Piutang pelanggan", value: sumOut(receivable), format: "rupiah" },
        ]), V.chart("bar", "Armada per status", Object.keys(truckStatus), [{ name: "Mobil", values: Object.values(truckStatus) }], { format: "number" })],
        sources: [{ type: "page", id: "dashboard", label: "Dashboard", href: "/dashboard" }],
      };
    },
  },
];

module.exports = { definitions };
