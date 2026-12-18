const { z } = require("zod");
const { resolveTrip, resolveTruck, resolveOrder, resolveDriver, unresolved } = require("../resolve");
const { resolvePeriod, jakartaDay } = require("../time");
const { clip, TRIP_STATUS } = require("../format");
const { loadExpenses, classify, sum, byCategory, txn } = require("../expenseRules");
const { periodJson, period } = require("./orders");
const fleet = require("../../routes/fleetProfitability");
const V = require("../visuals");

const tripListSelect = {
  id: true, tripNo: true, status: true, purpose: true, phase: true, qtyPlanned: true, qtyActual: true, unitSnap: true,
  plannedDepartAt: true, dispatchedAt: true, arrivedAt: true, completedAt: true, createdAt: true,
  plateNumberSnap: true, driverNameSnap: true, fromText: true, toText: true, billingCustomerName: true,
  truck: { select: { id: true, plateNumber: true } }, driverUser: { select: { id: true, name: true } },
  order: { select: { id: true, orderNo: true, customerName: true, unit: true, fromText: true, toText: true, customer: { select: { name: true } } } },
};

function tripRow(t) {
  return {
    id: t.id, tripNo: t.tripNo, status: TRIP_STATUS[t.status] || t.status, purpose: t.purpose,
    plate: t.truck?.plateNumber || t.plateNumberSnap, driver: t.driverUser?.name || t.driverNameSnap,
    orderNo: t.order?.orderNo || null, customer: t.order?.customer?.name || t.order?.customerName || t.billingCustomerName || null,
    from: t.fromText || t.order?.fromText, to: t.toText || t.order?.toText,
    qtyPlanned: t.qtyPlanned, qtyActual: t.qtyActual, unit: t.unitSnap || t.order?.unit || null,
    plannedDepartAt: jakartaDay(t.plannedDepartAt), dispatchedAt: jakartaDay(t.dispatchedAt), arrivedAt: jakartaDay(t.arrivedAt), completedAt: jakartaDay(t.completedAt),
  };
}

const tonnes = (qty, unit) => {
  if (qty == null) return null;
  const u = String(unit || "").toUpperCase();
  if (u === "TON") return Number(qty);
  if (u === "KG") return Number(qty) / 1000;
  return null;
};

const definitions = [
  {
    name: "searchTrips",
    description: "Cari perjalanan (trip) berdasarkan nomor trip, mobil (nomor polisi), supir, pesanan, status, atau periode. Gunakan untuk 'trip mobil BK 1234 bulan ini', 'trip yang sedang jalan', 'riwayat trip supir Budi'.",
    parameters: { type: "object", additionalProperties: false, properties: {
      q: { type: "string", description: "Nomor trip atau kata kunci tujuan/muatan" },
      truck: { type: "string", description: "Nomor polisi / sebutan mobil" },
      driver: { type: "string", description: "Nama supir" },
      orderRef: { type: "string", description: "Nomor order" },
      status: { type: "array", items: { type: "string", enum: Object.keys(TRIP_STATUS) } },
      period: periodJson,
      limit: { type: "integer", minimum: 1, maximum: 50 },
    } },
    schema: z.object({ q: z.string().max(100).optional(), truck: z.string().max(60).optional(), driver: z.string().max(80).optional(), orderRef: z.string().max(80).optional(), status: z.array(z.enum(Object.keys(TRIP_STATUS))).optional(), period, limit: z.number().int().min(1).max(50).optional() }),
    async handler({ db }, args) {
      const and = [];
      const entities = [];
      if (args.truck) {
        const r = await resolveTruck(db, args.truck);
        if (r.status !== "found") return { data: unresolved("mobil", args.truck, r) };
        and.push({ truckId: r.record.id });
        entities.push({ type: "truck", id: r.record.id, label: r.record.plateNumber });
      }
      if (args.driver) {
        const r = await resolveDriver(db, args.driver);
        if (r.status === "ambiguous") return { data: unresolved("supir", args.driver, r) };
        and.push(r.status === "found" ? { OR: [{ driverUserId: r.record.id }, { driverNameSnap: { contains: args.driver, mode: "insensitive" } }] } : { driverNameSnap: { contains: args.driver, mode: "insensitive" } });
      }
      if (args.orderRef) {
        const r = await resolveOrder(db, args.orderRef);
        if (r.status !== "found") return { data: unresolved("pesanan", args.orderRef, r) };
        and.push({ OR: [{ orderId: r.record.id }, { orderAllocations: { some: { orderId: r.record.id } } }] });
      }
      if (args.status?.length) and.push({ status: { in: args.status } });
      if (args.q) and.push({ OR: [{ tripNo: { contains: args.q, mode: "insensitive" } }, { toText: { contains: args.q, mode: "insensitive" } }, { cargoNameSnap: { contains: args.q, mode: "insensitive" } }] });
      const range = args.period ? resolvePeriod(args.period) : null;
      if (range) and.push({ OR: [{ dispatchedAt: { gte: range.gte, lt: range.lt } }, { dispatchedAt: null, plannedDepartAt: { gte: range.gte, lt: range.lt } }, { dispatchedAt: null, plannedDepartAt: null, createdAt: { gte: range.gte, lt: range.lt } }] });
      const where = { AND: and };
      const limit = args.limit || 20;
      const [total, statusCounts, trips] = await Promise.all([
        db.trip.count({ where }),
        db.trip.groupBy({ by: ["status"], where, _count: { _all: true } }),
        db.trip.findMany({ where, select: tripListSelect, orderBy: [{ dispatchedAt: "desc" }, { createdAt: "desc" }], take: limit }),
      ]);
      const rows = trips.map(tripRow);
      return {
        data: { totalMatching: total, shown: rows.length, period: range?.label || null, countByStatus: Object.fromEntries(statusCounts.map((s) => [TRIP_STATUS[s.status], s._count._all])), trips: rows },
        visuals: rows.length ? [V.table("Perjalanan", [
          { key: "tripNo", label: "Trip", format: "text" }, { key: "plate", label: "Mobil", format: "text" }, { key: "driver", label: "Supir", format: "text" },
          { key: "to", label: "Tujuan", format: "text" }, { key: "status", label: "Status", format: "text" }, { key: "dispatchedAt", label: "Berangkat", format: "date" },
          { key: "qty", label: "Muatan", format: "number", align: "right" },
        ], rows.map((r) => ({ ...r, qty: r.qtyActual ?? r.qtyPlanned, _href: `/trips/${r.id}` })))] : [],
        sources: rows.slice(0, 10).map((r) => ({ type: "trip", id: r.id, label: r.tripNo || `Trip ${r.id.slice(-6)}`, href: `/trips/${r.id}` })),
        entities: entities.concat(rows.length === 1 ? [{ type: "trip", id: rows[0].id, label: rows[0].tripNo }] : []),
      };
    },
  },
  {
    name: "getTripDetails",
    description: "Detail satu trip: mobil, supir, pelanggan, tujuan, status & tanggal, muatan, rincian pengeluaran per kategori (BBM, tol, uang jalan, bongkar muat, dll), panjar/pinjaman yang dipisahkan dari biaya final, pengeluaran yang masih diajukan, pendapatan teralokasi, kontribusi/laba trip, biaya per ton. Gunakan untuk 'trip ini pengeluarannya berapa', 'laba trip X'. Jika pengguna sedang membuka detail trip, pakai id dari konteks halaman.",
    parameters: { type: "object", additionalProperties: false, required: ["tripRef"], properties: { tripRef: { type: "string", description: "Nomor trip atau id trip" } } },
    schema: z.object({ tripRef: z.string().min(1).max(100) }),
    async handler({ db, user }, { tripRef }) {
      const r = await resolveTrip(db, tripRef);
      if (r.status !== "found") return { data: unresolved("trip", tripRef, r) };
      const trip = await db.trip.findUnique({
        where: { id: r.record.id },
        select: {
          ...tripListSelect, truckId: true, operationalReason: true, cargoNameSnap: true,
          order: { include: { invoices: true, customer: { select: { name: true } }, trips: { select: { id: true, status: true, qtyActual: true, qtyPlanned: true } } } },
          invoiceLines: { include: { invoice: true } },
          materialInvoices: { include: { billedInvoice: true, lines: true } },
          dispatchLetter: { select: { number: true } },
        },
      });
      const base = tripRow(trip);
      const { rows } = await loadExpenses(db, { tripId: trip.id });
      const b = classify(rows);
      const costTotal = sum(b.costs);
      const advanceTotal = sum(b.advances);
      // Same total the Profit Armada report uses: every paid/approved trip expense.
      const profitReportExpense = costTotal + advanceTotal;
      // Truck expenses in the trip window that are not linked to any trip are
      // shown, not counted: the ERP cannot tie them to this trip reliably.
      let unallocated = null;
      const start = trip.dispatchedAt || trip.plannedDepartAt;
      const end = trip.completedAt || trip.arrivedAt;
      if (start && end) {
        const loose = await loadExpenses(db, { truckId: trip.truckId, tripId: null, expenseDate: { gte: new Date(new Date(start).getTime() - 86400000), lte: new Date(new Date(end).getTime() + 86400000) } });
        const lb = classify(loose.rows);
        unallocated = { count: lb.costs.length + lb.advances.length, total: sum(lb.costs) + sum(lb.advances), note: "Pengeluaran mobil ini di sekitar tanggal trip yang TIDAK terhubung ke trip mana pun. Tidak dihitung ke trip ini." };
      }
      const canSeeProfit = user.canViewFleetProfitability !== false;
      let profitability = null;
      if (canSeeProfit) {
        const completed = trip.status === "COMPLETED";
        const revenue = completed ? Math.round(fleet.allocatedRevenue(trip)) : null;
        const t = tonnes(trip.qtyActual ?? trip.qtyPlanned, trip.unitSnap || trip.order?.unit);
        profitability = {
          revenueRecognized: revenue,
          revenueNote: completed ? "Pendapatan teralokasi dari invoice aktif (SENT/PARTIALLY_PAID/PAID) sesuai aturan laporan Profit Armada. 0 berarti belum ada invoice aktif." : "Pendapatan baru diakui setelah trip SELESAI.",
          invoices: fleet.revenueDocuments(trip).map((i) => ({ number: i.number, status: i.status, total: i.total })),
          cargoLossValue: completed ? Math.round(fleet.cargoLossValue(trip)) : null,
          netContributionProfitReport: revenue == null ? null : revenue - profitReportExpense,
          netContributionExcludingAdvances: revenue == null ? null : revenue - costTotal,
          costPerTonne: t ? Math.round(costTotal / t) : null,
          costPerKm: null,
          costPerKmNote: "ERP tidak mencatat jarak tempuh/odometer per trip, jadi biaya per km tidak tersedia.",
        };
      }
      return {
        data: {
          trip: { ...base, phase: trip.phase, cargo: trip.cargoNameSnap, dispatchLetter: trip.dispatchLetter?.number || null, operationalReason: clip(trip.operationalReason) },
          expenses: {
            finalCostsTotal: costTotal, finalCostsByCategory: byCategory(b.costs),
            advancesTotal: advanceTotal, advancesByCategory: byCategory(b.advances),
            advancesNote: "Panjar/pinjaman minyak/pinjaman muat adalah uang muka ke supir, bukan biaya final. Laporan Profit Armada tetap menjumlahkannya sebagai pengeluaran trip.",
            totalAsInProfitReport: profitReportExpense,
            submittedNotPaidTotal: sum(b.submitted), submittedNotPaidCount: b.submitted.length,
            excludedNonOperating: sum(b.excluded),
            transactions: [...b.costs, ...b.advances, ...b.submitted].slice(0, 30).map(txn),
            unallocatedTruckExpensesNearTrip: unallocated,
          },
          profitability: canSeeProfit ? profitability : "Pengguna tidak memiliki akses laporan profit armada.",
        },
        visuals: [
          V.cards(`Trip ${base.tripNo || ""}`, [
            { label: "Biaya trip (tanpa panjar)", value: costTotal, format: "rupiah" },
            { label: "Panjar & pinjaman", value: advanceTotal, format: "rupiah", hint: "Uang muka, terpisah" },
            b.submitted.length ? { label: "Masih diajukan", value: sum(b.submitted), format: "rupiah", hint: `${b.submitted.length} transaksi` } : null,
            profitability?.revenueRecognized != null ? { label: "Pendapatan teralokasi", value: profitability.revenueRecognized, format: "rupiah" } : null,
            profitability?.netContributionProfitReport != null ? { label: "Kontribusi (laporan Profit Armada)", value: profitability.netContributionProfitReport, format: "rupiah", tone: profitability.netContributionProfitReport < 0 ? "danger" : "good" } : null,
          ]),
          V.table("Rincian pengeluaran trip", [
            { key: "label", label: "Kategori", format: "text" }, { key: "total", label: "Jumlah", format: "rupiah", align: "right" },
          ], [...byCategory(b.costs), ...byCategory(b.advances).map((c) => ({ ...c, label: `${c.label} (uang muka)` }))]),
        ],
        sources: [{ type: "trip", id: trip.id, label: base.tripNo || `Trip ${trip.id.slice(-6)}`, href: `/trips/${trip.id}` },
          ...(trip.order ? [{ type: "order", id: trip.order.id, label: trip.order.orderNo, href: `/orders/${trip.order.id}` }] : []),
          ...rows.slice(0, 8).map((e) => ({ type: "expense", id: e.id, label: `${e.reason?.slice(0, 40) || "Pengeluaran"} · ${jakartaDay(e.expenseDate)}`, href: "/expenses" }))],
        entities: [{ type: "trip", id: trip.id, label: base.tripNo }, ...(trip.truck ? [{ type: "truck", id: trip.truck.id, label: trip.truck.plateNumber }] : [])],
      };
    },
  },
];

module.exports = { definitions, tripRow, tripListSelect, tonnes };
