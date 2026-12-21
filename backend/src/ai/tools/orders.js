const { z } = require("zod");
const { computeOrderProgress } = require("../../utils/orderProgress");
const { resolveOrder, resolveByName, unresolved } = require("../resolve");
const { resolvePeriod, jakartaDay, addDays } = require("../time");
const { num, round, clip, ORDER_STATUS, TRIP_STATUS } = require("../format");
const V = require("../visuals");

const period = z.object({ month: z.string().optional(), from: z.string().optional(), to: z.string().optional() }).optional();
const periodJson = {
  type: "object",
  description: "Periode. Pakai month (YYYY-MM) ATAU from/to (YYYY-MM-DD, inklusif). Hitung tanggal relatif (\"bulan lalu\") dari tanggal hari ini di instruksi.",
  properties: { month: { type: "string" }, from: { type: "string" }, to: { type: "string" } },
  additionalProperties: false,
};

const orderInclude = {
  customer: { select: { id: true, name: true } },
  pickupLocation: { select: { name: true } },
  destinationLocation: { select: { name: true } },
  trips: { select: { id: true, tripNo: true, status: true, qtyPlanned: true, qtyActual: true, dispatchedAt: true, arrivedAt: true, completedAt: true, plannedDepartAt: true, createdAt: true, plateNumberSnap: true, driverNameSnap: true } },
  tripAllocations: { select: { qtyPlanned: true, qtyActual: true, actualWeightKg: true, destinationCompletedAt: true, trip: { select: { id: true, tripNo: true, status: true, dispatchedAt: true, arrivedAt: true, completedAt: true, plannedDepartAt: true, createdAt: true, plateNumberSnap: true, driverNameSnap: true } } } },
};

function tripsOf(order) {
  if (order.tripAllocations?.length) {
    return order.tripAllocations.map((a) => ({ ...a.trip, qtyPlanned: a.qtyPlanned, qtyActual: a.qtyActual }));
  }
  return order.trips || [];
}

function summarizeOrder(order, now = new Date()) {
  const p = computeOrderProgress(order);
  const trips = tripsOf(order);
  const byStatus = Object.fromEntries(Object.keys(TRIP_STATUS).map((s) => [s, trips.filter((t) => t.status === s).length]));
  const active = trips.filter((t) => t.status !== "CANCELLED");
  const avgLoad = active.length ? active.reduce((s, t) => s + Number(t.qtyPlanned || 0), 0) / active.length : null;
  const tripsNeeded = p.remaining != null && avgLoad > 0 ? Math.ceil(p.remaining / avgLoad) : null;
  // Pace: completed quantity per day over the last 30 days of completions.
  const since = new Date(now.getTime() - 30 * 86400000);
  const recent = trips.filter((t) => t.status === "COMPLETED" && t.completedAt && new Date(t.completedAt) >= since);
  const recentQty = recent.reduce((s, t) => s + Number(t.qtyActual ?? t.qtyPlanned ?? 0), 0);
  const firstRecent = recent.reduce((min, t) => Math.min(min, new Date(t.completedAt).getTime()), now.getTime());
  const spanDays = Math.max(1, (now.getTime() - firstRecent) / 86400000);
  const perDay = recent.length >= 2 ? recentQty / spanDays : null;
  const openQty = p.remaining != null ? p.remaining + p.inProgress : null;
  const etaDays = perDay > 0 && openQty != null ? Math.ceil(openQty / perDay) : null;
  const stuck = trips.filter((t) => ["DISPATCHED", "ARRIVED"].includes(t.status) && t.dispatchedAt && now - new Date(t.dispatchedAt) > 4 * 86400000)
    .map((t) => ({ tripNo: t.tripNo, id: t.id, status: t.status, dispatchedAt: jakartaDay(t.dispatchedAt), plate: t.plateNumberSnap }));
  return {
    id: order.id, orderNo: order.orderNo, deliveryOrderNo: order.deliveryOrderNo, spkNo: order.spkNo,
    customer: order.customer?.name || order.customerName, status: order.status, statusLabel: ORDER_STATUS[order.status],
    cargo: order.cargoName, cargoCategory: order.cargoCategory, unit: order.unit,
    from: order.pickupLocation?.name || order.fromText, to: order.destinationLocation?.name || order.toText,
    plannedAt: jakartaDay(order.plannedAt), createdAt: jakartaDay(order.createdAt),
    quantities: {
      ordered: p.total, allocatedToTrips: round(p.tripped), remainingToAllocate: p.remaining == null ? null : round(p.remaining),
      inTransitOrPlanned: round(p.inProgress), deliveredCompleted: round(p.delivered), cargoLoss: round(p.cargoLoss),
      completionPercent: p.total ? round((p.delivered / p.total) * 100, 1) : null,
    },
    trips: { total: trips.length, byStatus },
    estimate: {
      averageLoadPerTrip: round(avgLoad), tripsNeededForRemaining: tripsNeeded,
      recentPacePerDay: round(perDay), estimatedCompletionDate: etaDays != null ? addDays(jakartaDay(now), etaDays) : null,
      basis: perDay ? `Rata-rata ${num(perDay)} ${order.unit || ""}/hari dari ${recent.length} trip selesai 30 hari terakhir` : "Data trip selesai 30 hari terakhir belum cukup untuk estimasi",
    },
    deadline: null,
    deadlineNote: "ERP tidak menyimpan tenggat pesanan; plannedAt adalah tanggal rencana muat.",
    possiblyDelayedTrips: stuck,
    notes: clip(order.notes, 200),
  };
}

const definitions = [
  {
    name: "searchOrders",
    description: "Cari pesanan angkut (order) berdasarkan nomor order/DO/SPK, pelanggan, muatan, status, atau periode. Mengembalikan daftar ringkas dengan sisa qty. Gunakan untuk pertanyaan seperti 'pesanan PT MAL', 'order yang masih berjalan', 'riwayat order pelanggan X'.",
    parameters: { type: "object", additionalProperties: false, properties: {
      q: { type: "string", description: "Kata kunci bebas: nomor order, DO, SPK, nama pelanggan, muatan" },
      customer: { type: "string", description: "Nama pelanggan (boleh singkatan, mis. 'MAL')" },
      status: { type: "array", items: { type: "string", enum: Object.keys(ORDER_STATUS) } },
      openOnly: { type: "boolean", description: "true = hanya order yang belum selesai/batal" },
      period: periodJson,
      limit: { type: "integer", minimum: 1, maximum: 50 },
    } },
    schema: z.object({ q: z.string().max(100).optional(), customer: z.string().max(100).optional(), status: z.array(z.enum(Object.keys(ORDER_STATUS))).optional(), openOnly: z.boolean().optional(), period, limit: z.number().int().min(1).max(50).optional() }),
    async handler({ db }, args) {
      const where = { AND: [] };
      if (args.status?.length) where.AND.push({ status: { in: args.status } });
      if (args.openOnly) where.AND.push({ status: { notIn: ["COMPLETED", "CANCELLED"] } });
      if (args.customer) {
        const c = await resolveByName(db, "customer", args.customer, { minScore: 40 });
        if (c.status === "ambiguous") return unresolved("pelanggan", args.customer, c);
        const nameFilter = { customerName: { contains: args.customer, mode: "insensitive" } };
        where.AND.push(c.status === "found" ? { OR: [{ customerId: c.record.id }, nameFilter] } : nameFilter);
      }
      if (args.q) {
        const q = args.q;
        where.AND.push({ OR: [
          { orderNo: { contains: q, mode: "insensitive" } }, { deliveryOrderNo: { contains: q, mode: "insensitive" } }, { spkNo: { contains: q, mode: "insensitive" } },
          { customerName: { contains: q, mode: "insensitive" } }, { cargoName: { contains: q, mode: "insensitive" } },
          { toText: { contains: q, mode: "insensitive" } }, { customer: { is: { name: { contains: q, mode: "insensitive" } } } },
        ] });
      }
      const range = args.period ? resolvePeriod(args.period) : null;
      if (range) where.AND.push({ OR: [{ plannedAt: { gte: range.gte, lt: range.lt } }, { plannedAt: null, createdAt: { gte: range.gte, lt: range.lt } }] });
      const limit = args.limit || 15;
      const [total, orders] = await Promise.all([
        db.order.count({ where }),
        db.order.findMany({ where, include: orderInclude, orderBy: [{ plannedAt: "desc" }, { createdAt: "desc" }], take: limit }),
      ]);
      const rows = orders.map((o) => summarizeOrder(o));
      return {
        data: { totalMatching: total, shown: rows.length, period: range?.label || null, orders: rows.map((r) => ({ id: r.id, orderNo: r.orderNo, customer: r.customer, status: r.statusLabel, unit: r.unit, ordered: r.quantities.ordered, delivered: r.quantities.deliveredCompleted, inTransit: r.quantities.inTransitOrPlanned, remaining: r.quantities.remainingToAllocate, completionPercent: r.quantities.completionPercent, plannedAt: r.plannedAt, to: r.to })) },
        visuals: rows.length ? [V.table(`Pesanan${range ? ` · ${range.label}` : ""}`, [
          { key: "orderNo", label: "Order", format: "text" }, { key: "customer", label: "Pelanggan", format: "text" }, { key: "status", label: "Status", format: "text" },
          { key: "ordered", label: "Qty order", format: "number", align: "right" }, { key: "delivered", label: "Terkirim", format: "number", align: "right" },
          { key: "remaining", label: "Sisa", format: "number", align: "right" },
        ], rows.map((r) => ({ orderNo: r.orderNo, customer: r.customer, status: r.statusLabel, ordered: r.quantities.ordered, delivered: r.quantities.deliveredCompleted, remaining: r.quantities.remainingToAllocate, _href: `/orders/${r.id}` })))] : [],
        sources: rows.map((r) => ({ type: "order", id: r.id, label: r.orderNo, href: `/orders/${r.id}` })),
        entities: rows.length === 1 ? [{ type: "order", id: rows[0].id, label: rows[0].orderNo }] : [],
      };
    },
  },
  {
    name: "getOrderProgress",
    description: "Progres satu pesanan: qty order, sudah dialokasikan ke trip, dalam perjalanan, sudah terkirim (trip selesai), sisa yang belum dialokasikan, susut, jumlah trip per status, estimasi trip & tanggal selesai. Gunakan untuk 'pesanan ini sisa berapa', 'order X sudah berapa persen'. Isi orderRef dengan nomor order / DO / id; jika pengguna sedang membuka detail pesanan, pakai id dari konteks halaman.",
    parameters: { type: "object", additionalProperties: false, required: ["orderRef"], properties: { orderRef: { type: "string", description: "Nomor order, nomor DO/SPK, atau id pesanan" } } },
    schema: z.object({ orderRef: z.string().min(1).max(100) }),
    async handler({ db, now }, { orderRef }) {
      const r = await resolveOrder(db, orderRef);
      if (r.status !== "found") return { data: unresolved("pesanan", orderRef, r) };
      const order = await db.order.findUnique({ where: { id: r.record.id }, include: orderInclude });
      const s = summarizeOrder(order, now);
      const q = s.quantities;
      const unit = s.unit || "";
      const trips = tripsOf(order).filter((t) => t.status !== "CANCELLED").sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 15);
      return {
        data: { ...s, rules: "Sisa = qty order − qty yang sudah dialokasikan ke trip non-batal (berat rencana). Terkirim = trip SELESAI (berat aktual bila ada). Dalam perjalanan = trip belum selesai/batal. Trip batal tidak dihitung. Ketiga angka tidak saling tumpang tindih." },
        visuals: [
          V.progress(`Progres ${s.orderNo}`, q.ordered ? [
            { label: "Terkirim (trip selesai)", value: q.deliveredCompleted, max: q.ordered, format: "number", hint: unit },
            { label: "Dalam perjalanan / direncanakan", value: q.inTransitOrPlanned, max: q.ordered, format: "number", hint: unit },
            { label: "Belum dialokasikan", value: q.remainingToAllocate, max: q.ordered, format: "number", hint: unit },
          ] : []),
          V.table(`Trip untuk ${s.orderNo}`, [
            { key: "tripNo", label: "Trip", format: "text" }, { key: "plate", label: "Mobil", format: "text" }, { key: "status", label: "Status", format: "text" },
            { key: "planned", label: "Qty rencana", format: "number", align: "right" }, { key: "actual", label: "Qty aktual", format: "number", align: "right" },
          ], trips.map((t) => ({ tripNo: t.tripNo || t.id.slice(-6), plate: t.plateNumberSnap, status: TRIP_STATUS[t.status], planned: t.qtyPlanned, actual: t.qtyActual, _href: `/trips/${t.id}` }))),
        ],
        sources: [{ type: "order", id: s.id, label: s.orderNo, href: `/orders/${s.id}` }],
        entities: [{ type: "order", id: s.id, label: s.orderNo }],
      };
    },
  },
];

module.exports = { definitions, summarizeOrder, periodJson, period };
