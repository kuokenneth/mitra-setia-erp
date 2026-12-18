const { z } = require("zod");
const { resolveTruck, resolveDriver, unresolved } = require("../resolve");
const { resolvePeriod, jakartaDay, currentMonth, monthLabel, isMonth } = require("../time");
const { round, clip, TRUCK_STATUS, TRIP_STATUS, expenseLabel } = require("../format");
const { loadExpenses, classify, byCategory } = require("../expenseRules");
const { loadReport, VIEWS } = require("../../services/vehicleExpenses");
const { periodJson, period } = require("./orders");
const { tonnes } = require("./trips");
const V = require("../visuals");

const ACTIVE_TRIP = ["PLANNED", "DISPATCHED", "ARRIVED"];

async function truckOr(db, ref) {
  const r = await resolveTruck(db, ref);
  return r.status === "found" ? { truck: r.record } : { error: unresolved("mobil", ref, r) };
}

const daysUntil = (date, now) => (date ? Math.ceil((new Date(date) - now) / 86400000) : null);

const definitions = [
  {
    name: "searchTrucks",
    description: "Daftar mobil/armada dengan status (siap, jalan, servis, pulang kosong), supir aktif, trip berjalan, lokasi GPS terakhir, dan masa berlaku STNK. Gunakan untuk 'ada berapa mobil yang belum pulang', 'mobil mana yang siap', 'STNK yang hampir habis'.",
    parameters: { type: "object", additionalProperties: false, properties: {
      q: { type: "string", description: "Nomor polisi / merek" },
      status: { type: "array", items: { type: "string", enum: Object.keys(TRUCK_STATUS) } },
      stnkWithinDays: { type: "integer", minimum: 0, maximum: 365, description: "Hanya mobil yang STNK-nya habis dalam N hari (termasuk yang sudah lewat)" },
    } },
    schema: z.object({ q: z.string().max(60).optional(), status: z.array(z.enum(Object.keys(TRUCK_STATUS))).optional(), stnkWithinDays: z.number().int().min(0).max(365).optional() }),
    async handler({ db, now }, args) {
      const and = [];
      if (args.q) and.push({ OR: [{ plateNumber: { contains: args.q, mode: "insensitive" } }, { brand: { contains: args.q, mode: "insensitive" } }, { model: { contains: args.q, mode: "insensitive" } }] });
      if (args.status?.length) and.push({ status: { in: args.status } });
      if (args.stnkWithinDays != null) and.push({ stnkExpiry: { lte: new Date(now.getTime() + args.stnkWithinDays * 86400000) } });
      const trucks = await db.truck.findMany({
        where: { AND: and }, orderBy: { plateNumber: "asc" }, take: 300,
        select: {
          id: true, plateNumber: true, brand: true, model: true, status: true, stnkExpiry: true, currentLocation: true, baseLocation: true,
          lastGpsAt: true, lastGpsLatitude: true, lastGpsLongitude: true, lastGpsSpeed: true,
          driverUser: { select: { name: true, isActive: true, status: true } },
          trips: { where: { status: { in: ACTIVE_TRIP } }, select: { id: true, tripNo: true, status: true, toText: true, dispatchedAt: true }, orderBy: { createdAt: "desc" }, take: 1 },
        },
      });
      const rows = trucks.map((t) => ({
        id: t.id, plate: t.plateNumber, type: [t.brand, t.model].filter(Boolean).join(" ") || null, status: TRUCK_STATUS[t.status],
        driver: t.driverUser?.isActive && t.driverUser.status === "ACTIVE" ? t.driverUser.name : null,
        activeTrip: t.trips[0] ? { tripNo: t.trips[0].tripNo, id: t.trips[0].id, status: TRIP_STATUS[t.trips[0].status], to: t.trips[0].toText } : null,
        lastGps: t.lastGpsAt ? { at: t.lastGpsAt, lat: t.lastGpsLatitude, lng: t.lastGpsLongitude, speedKph: t.lastGpsSpeed } : null,
        locationText: t.currentLocation, base: t.baseLocation,
        stnkExpiry: jakartaDay(t.stnkExpiry), stnkDaysLeft: daysUntil(t.stnkExpiry, now),
      }));
      const statusCount = {};
      for (const r of rows) statusCount[r.status] = (statusCount[r.status] || 0) + 1;
      const away = rows.filter((r) => r.activeTrip || ["Sedang jalan", "Menunggu muatan balik", "Pulang kosong"].includes(r.status));
      return {
        data: { total: rows.length, countByStatus: statusCount, notBackAtBaseCount: away.length, notBackDefinition: "Mobil dengan trip aktif (direncanakan/jalan/tiba) atau status Sedang jalan/Menunggu muatan balik/Pulang kosong.", trucks: rows },
        visuals: [V.table("Armada", [
          { key: "plate", label: "Mobil", format: "text" }, { key: "status", label: "Status", format: "text" }, { key: "driver", label: "Supir", format: "text" },
          { key: "trip", label: "Trip aktif", format: "text" }, { key: "stnkExpiry", label: "STNK s/d", format: "date" },
        ], rows.map((r) => ({ ...r, trip: r.activeTrip ? `${r.activeTrip.tripNo || ""} → ${r.activeTrip.to || ""}` : null, _href: r.activeTrip ? `/trips/${r.activeTrip.id}` : "/trucks" })))],
        sources: [{ type: "page", id: "trucks", label: "Armada", href: "/trucks" }, { type: "page", id: "fleet-map", label: "Peta Armada", href: "/fleet-map" }],
        entities: rows.length === 1 ? [{ type: "truck", id: rows[0].id, label: rows[0].plate }] : [],
      };
    },
  },
  {
    name: "getTruckOverview",
    description: "Ringkasan satu mobil: status, supir aktif, trip berjalan, lokasi GPS terakhir (dan kapan), STNK, servis terakhir, ganti oli terakhir, ganti ban terakhir. Gunakan untuk 'BK 1234 sudah sampai mana', 'siapa supir mobil itu', 'kapan terakhir ganti oli/ban'.",
    parameters: { type: "object", additionalProperties: false, required: ["truck"], properties: { truck: { type: "string", description: "Nomor polisi, sebutan mobil, atau id" } } },
    schema: z.object({ truck: z.string().min(1).max(60) }),
    async handler({ db, now }, args) {
      const { truck: found, error } = await truckOr(db, args.truck);
      if (error) return { data: error };
      const t = await db.truck.findUnique({
        where: { id: found.id },
        select: {
          id: true, plateNumber: true, brand: true, model: true, year: true, status: true, stnkExpiry: true, capacityTons: true,
          currentLocation: true, locationUpdatedAt: true, baseLocation: true, idleSince: true,
          lastGpsAt: true, lastGpsLatitude: true, lastGpsLongitude: true, lastGpsSpeed: true, lastGpsIgnition: true, gpsStoppedSince: true,
          driverUser: { select: { id: true, name: true, isActive: true, status: true, phone: true } },
          trips: { where: { status: { in: ACTIVE_TRIP } }, orderBy: { createdAt: "desc" }, take: 2, select: { id: true, tripNo: true, status: true, phase: true, fromText: true, toText: true, dispatchedAt: true, plannedDepartAt: true, qtyPlanned: true, unitSnap: true, order: { select: { orderNo: true, customerName: true } } } },
        },
      });
      const [lastTrip, lastMaint, lastOil, lastTire] = await Promise.all([
        db.trip.findFirst({ where: { truckId: t.id, status: "COMPLETED" }, orderBy: { completedAt: "desc" }, select: { id: true, tripNo: true, completedAt: true, toText: true } }),
        db.truckMaintenance.findFirst({ where: { truckId: t.id, status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, select: { id: true, number: true, title: true, status: true, createdAt: true, doneAt: true, odometerKm: true } }),
        db.truckMaintenance.findFirst({ where: { truckId: t.id, isOilChange: true, status: { not: "CANCELLED" } }, orderBy: [{ oilChangedAt: "desc" }, { createdAt: "desc" }], select: { number: true, title: true, oilChangedAt: true, createdAt: true, odometerKm: true } }),
        db.truckSparePartAssignment.findFirst({ where: { truckId: t.id, stockUnit: { item: { category: "TIRE" } } }, orderBy: { installedAt: "desc" }, select: { installedAt: true, note: true, stockUnit: { select: { serialNumber: true, item: { select: { name: true } } } } } }),
      ]);
      // Oil changes may also be recorded as plain oil stock issued to a service job.
      const lastOilMove = await db.stockMovement.findFirst({ where: { type: "OUT", item: { category: "OIL" }, OR: [{ maintenance: { truckId: t.id, status: { not: "CANCELLED" } } }, { toTruckId: t.id }] }, orderBy: { createdAt: "desc" }, select: { createdAt: true, qty: true, item: { select: { name: true, unit: true } }, maintenance: { select: { number: true } } } });
      const driverActive = t.driverUser?.isActive && t.driverUser.status === "ACTIVE";
      const gpsAgeMin = t.lastGpsAt ? Math.round((now - new Date(t.lastGpsAt)) / 60000) : null;
      return {
        data: {
          id: t.id, plate: t.plateNumber, type: [t.brand, t.model, t.year].filter(Boolean).join(" "), status: TRUCK_STATUS[t.status], capacityTons: t.capacityTons,
          driver: driverActive ? t.driverUser.name : null, driverNote: t.driverUser && !driverActive ? "Supir terdaftar sedang tidak aktif" : null,
          activeTrips: t.trips.map((x) => ({ id: x.id, tripNo: x.tripNo, status: TRIP_STATUS[x.status], phase: x.phase, from: x.fromText, to: x.toText, orderNo: x.order?.orderNo, customer: x.order?.customerName, dispatchedAt: jakartaDay(x.dispatchedAt), qtyPlanned: x.qtyPlanned, unit: x.unitSnap })),
          location: {
            lastGpsAt: t.lastGpsAt, gpsAgeMinutes: gpsAgeMin, lat: t.lastGpsLatitude, lng: t.lastGpsLongitude, speedKph: t.lastGpsSpeed, ignition: t.lastGpsIgnition,
            stoppedSince: t.gpsStoppedSince, locationText: t.currentLocation, locationUpdatedAt: t.locationUpdatedAt, base: t.baseLocation,
            note: t.lastGpsAt ? (gpsAgeMin > 180 ? "Data GPS sudah lebih dari 3 jam; posisi bisa sudah berubah." : null) : "Tidak ada data GPS untuk mobil ini.",
          },
          stnk: { expiry: jakartaDay(t.stnkExpiry), daysLeft: daysUntil(t.stnkExpiry, now) },
          lastCompletedTrip: lastTrip ? { tripNo: lastTrip.tripNo, completedAt: jakartaDay(lastTrip.completedAt), to: lastTrip.toText } : null,
          lastMaintenance: lastMaint ? { number: lastMaint.number, title: clip(lastMaint.title), status: lastMaint.status, date: jakartaDay(lastMaint.doneAt || lastMaint.createdAt), odometerKm: lastMaint.odometerKm } : null,
          lastOilChange: lastOil ? { date: jakartaDay(lastOil.oilChangedAt || lastOil.createdAt), job: lastOil.number, title: clip(lastOil.title), odometerKm: lastOil.odometerKm } : null,
          lastOilStockIssued: lastOilMove ? { date: jakartaDay(lastOilMove.createdAt), item: lastOilMove.item.name, qty: lastOilMove.qty, unit: lastOilMove.item.unit, job: lastOilMove.maintenance?.number || null } : null,
          lastTireInstalled: lastTire ? { date: jakartaDay(lastTire.installedAt), item: lastTire.stockUnit.item.name, serial: lastTire.stockUnit.serialNumber } : null,
          mapLink: t.lastGpsLatitude != null ? `https://www.google.com/maps?q=${t.lastGpsLatitude},${t.lastGpsLongitude}` : null,
        },
        sources: [{ type: "truck", id: t.id, label: t.plateNumber, href: "/fleet-map" }, ...t.trips.map((x) => ({ type: "trip", id: x.id, label: x.tripNo || "Trip aktif", href: `/trips/${x.id}` }))],
        entities: [{ type: "truck", id: t.id, label: t.plateNumber }],
      };
    },
  },
  {
    name: "getTruckExpenses",
    description: "Pengeluaran satu mobil per bulan memakai laporan resmi 'Pengeluaran per Mobil' (kas yang dibayar/disetujui, termasuk pembayaran sparepart ke pemasok yang teralokasi ke mobil). Memberi total, rincian kategori, tren 6 bulan, perubahan vs bulan sebelumnya, transaksi terbesar. view: cash (default) | advances (panjar & pinjaman) | inventory (pemakaian persediaan). Untuk membandingkan dua bulan tertentu pakai compareExpenses.",
    parameters: { type: "object", additionalProperties: false, required: ["truck"], properties: {
      truck: { type: "string" }, month: { type: "string", description: "YYYY-MM; default bulan ini" },
      view: { type: "string", enum: Object.keys(VIEWS) }, category: { type: "string", description: "Kode kategori opsional, mis. FUEL" },
    } },
    schema: z.object({ truck: z.string().min(1).max(60), month: z.string().optional(), view: z.enum(Object.keys(VIEWS)).optional(), category: z.string().max(40).optional() }),
    async handler({ db, now }, args) {
      const { truck, error } = await truckOr(db, args.truck);
      if (error) return { data: error };
      const month = args.month || currentMonth(now);
      if (!isMonth(month)) return { data: { status: "invalid", message: "Bulan harus YYYY-MM" } };
      const view = args.view || "cash";
      const report = await loadReport(db, { truckId: truck.id, month, view, category: args.category || "", q: "" });
      const rows = report.days.flatMap((d) => d.rows);
      const top = rows.filter((r) => r.status !== "SUBMITTED" && r.amount != null).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)).slice(0, 8);
      const submitted = rows.filter((r) => r.status === "SUBMITTED");
      return {
        data: {
          truck: report.truck.plateNumber, driver: report.truck.driver, month, monthLabel: monthLabel(month), view: VIEWS[view],
          total: report.total, previousMonthTotal: report.previous, changePercent: report.change == null ? null : round(report.change, 1),
          transactionCount: report.count, unpricedCount: report.unpriced, averagePerCalendarDay: Math.round(report.average),
          byCategory: report.categories.map((c) => ({ category: c.category, label: expenseLabel(c.category), total: c.total })),
          trend6Months: report.trend.map((m) => ({ month: m.month, total: m.total })),
          largestTransactions: top.map((r) => ({ date: r.date, number: r.number, category: expenseLabel(r.category), description: clip(r.description, 100), amount: r.amount, source: r.source })),
          submittedNotCounted: { count: submitted.length, total: submitted.reduce((s, r) => s + Number(r.amount || 0), 0) },
          rules: "Total = transaksi berstatus Dibayar/Disetujui. Transaksi Diajukan tampil tapi tidak dihitung. Panjar ada di view 'advances'.",
        },
        visuals: [
          V.cards(`${report.truck.plateNumber} · ${monthLabel(month)}`, [
            { label: "Total pengeluaran", value: report.total, format: "rupiah" },
            { label: "Bulan sebelumnya", value: report.previous, format: "rupiah" },
            { label: "Perubahan", value: report.change == null ? null : round(report.change, 1), format: "percent", tone: report.change > 0 ? "danger" : "good" },
            { label: "Jumlah transaksi", value: report.count, format: "number" },
          ]),
          V.chart("line", `Tren 6 bulan · ${report.truck.plateNumber}`, report.trend.map((m) => monthLabel(m.month)), [{ name: "Pengeluaran", values: report.trend.map((m) => m.total) }]),
          V.table("Per kategori", [{ key: "label", label: "Kategori", format: "text" }, { key: "total", label: "Jumlah", format: "rupiah", align: "right" }], report.categories.map((c) => ({ label: expenseLabel(c.category), total: c.total }))),
        ],
        sources: [{ type: "report", id: `vehicle-${truck.id}-${month}`, label: `Pengeluaran per Mobil · ${report.truck.plateNumber}`, href: "/expenses/vehicle" }],
        entities: [{ type: "truck", id: truck.id, label: truck.plateNumber }, { type: "period", id: month, label: monthLabel(month) }],
      };
    },
  },
  {
    name: "getTruckMaintenanceHistory",
    description: "Riwayat servis satu mobil: pekerjaan servis, ganti oli, pemasangan sparepart berseri (ban, aki) dan pemakaian sparepart non-seri, dengan biaya. kind: all | oil | tire | battery. Gunakan untuk 'kapan terakhir ganti ban', 'riwayat servis BK 1234', 'sparepart apa saja yang dipasang'.",
    parameters: { type: "object", additionalProperties: false, required: ["truck"], properties: { truck: { type: "string" }, kind: { type: "string", enum: ["all", "oil", "tire", "battery"] }, period: periodJson, limit: { type: "integer", minimum: 1, maximum: 50 } } },
    schema: z.object({ truck: z.string().min(1).max(60), kind: z.enum(["all", "oil", "tire", "battery"]).optional(), period, limit: z.number().int().min(1).max(50).optional() }),
    async handler({ db }, args) {
      const { truck, error } = await truckOr(db, args.truck);
      if (error) return { data: error };
      const kind = args.kind || "all";
      const range = args.period ? resolvePeriod(args.period) : null;
      const limit = args.limit || 20;
      const cat = { oil: "OIL", tire: "TIRE", battery: "BATTERY" }[kind];
      const dateWhere = (field) => (range ? { [field]: { gte: range.gte, lt: range.lt } } : {});
      const [jobs, assignments, moves] = await Promise.all([
        kind === "all" || kind === "oil" ? db.truckMaintenance.findMany({ where: { truckId: truck.id, status: { not: "CANCELLED" }, ...(kind === "oil" ? { isOilChange: true } : {}), ...dateWhere("createdAt") }, orderBy: { createdAt: "desc" }, take: limit, select: { id: true, number: true, title: true, status: true, isOilChange: true, oilChangedAt: true, createdAt: true, doneAt: true, odometerKm: true } }) : [],
        db.truckSparePartAssignment.findMany({ where: { truckId: truck.id, ...(cat ? { stockUnit: { item: { category: cat } } } : {}), ...dateWhere("installedAt") }, orderBy: { installedAt: "desc" }, take: limit, select: { installedAt: true, removedAt: true, installCost: true, stockUnit: { select: { serialNumber: true, purchasePrice: true, item: { select: { name: true, category: true } } } }, maintenance: { select: { number: true } } } }),
        db.stockMovement.findMany({ where: { type: "OUT", stockUnitId: null, ...(cat ? { item: { category: cat } } : {}), OR: [{ maintenance: { truckId: truck.id, status: { not: "CANCELLED" } } }, { toTruckId: truck.id }], ...dateWhere("createdAt") }, orderBy: { createdAt: "desc" }, take: limit, select: { createdAt: true, qty: true, totalCost: true, item: { select: { name: true, unit: true, category: true } }, maintenance: { select: { number: true } } } }),
      ]);
      const events = [
        ...jobs.map((j) => ({ date: jakartaDay(j.oilChangedAt || j.doneAt || j.createdAt), type: j.isOilChange ? "Servis ganti oli" : "Servis", detail: clip(j.title, 100), job: j.number, odometerKm: j.odometerKm, cost: null })),
        ...assignments.map((a) => ({ date: jakartaDay(a.installedAt), type: "Pasang sparepart berseri", detail: `${a.stockUnit.item.name}${a.stockUnit.serialNumber ? ` (SN ${a.stockUnit.serialNumber})` : ""}${a.removedAt ? ` · dilepas ${jakartaDay(a.removedAt)}` : ""}`, job: a.maintenance?.number || null, cost: a.installCost ?? a.stockUnit.purchasePrice })),
        ...moves.map((m) => ({ date: jakartaDay(m.createdAt), type: "Pemakaian sparepart", detail: `${m.item.name} · ${m.qty} ${m.item.unit}`, job: m.maintenance?.number || null, cost: m.totalCost })),
      ].sort((a, b) => (b.date || "").localeCompare(a.date || "")).slice(0, limit);
      return {
        data: { truck: truck.plateNumber, kind, period: range?.label || "Semua riwayat", events, totalCostShown: events.reduce((s, e) => s + Number(e.cost || 0), 0), note: events.length ? null : "Tidak ada riwayat yang cocok di database." },
        visuals: events.length ? [V.table(`Riwayat servis · ${truck.plateNumber}`, [
          { key: "date", label: "Tanggal", format: "date" }, { key: "type", label: "Jenis", format: "text" }, { key: "detail", label: "Rincian", format: "text" },
          { key: "job", label: "No. servis", format: "text" }, { key: "cost", label: "Biaya", format: "rupiah", align: "right" },
        ], events)] : [],
        sources: [{ type: "page", id: "maintenance", label: "Servis", href: "/maintenance" }],
        entities: [{ type: "truck", id: truck.id, label: truck.plateNumber }],
      };
    },
  },
  {
    name: "compareFleetCosts",
    description: "Bandingkan efisiensi biaya antar mobil dalam satu periode: biaya kas trip & mobil (tanpa panjar), jumlah trip selesai, total muatan (ton), biaya per trip dan per ton. Konteks rute/muatan ikut ditampilkan. Gunakan untuk 'mobil mana paling boros', 'bandingkan biaya armada'. Jangan menuduh supir; jelaskan faktor seperti rute dan muatan.",
    parameters: { type: "object", additionalProperties: false, properties: { period: periodJson, category: { type: "string", description: "Kode kategori opsional, mis. FUEL" }, limit: { type: "integer", minimum: 1, maximum: 50 } } },
    schema: z.object({ period, category: z.string().max(40).optional(), limit: z.number().int().min(1).max(50).optional() }),
    async handler({ db }, args) {
      const range = resolvePeriod(args.period || {});
      const { rows, truncated } = await loadExpenses(db, { expenseDate: { gte: range.gte, lt: range.lt }, OR: [{ truckId: { not: null } }, { trip: { isNot: null } }] }, { take: 20000 });
      const withTruck = await db.trip.findMany({ where: { id: { in: [...new Set(rows.filter((r) => !r.truckId && r.tripId).map((r) => r.tripId))] } }, select: { id: true, truckId: true } });
      const tripTruck = new Map(withTruck.map((t) => [t.id, t.truckId]));
      const b = classify(rows.map((r) => ({ ...r, truckId: r.truckId || tripTruck.get(r.tripId) || null })));
      const costs = args.category ? b.costs.filter((l) => l.category === args.category) : b.costs;
      const trips = await db.trip.findMany({ where: { status: "COMPLETED", OR: [{ completedAt: { gte: range.gte, lt: range.lt } }, { completedAt: null, arrivedAt: { gte: range.gte, lt: range.lt } }] }, select: { truckId: true, qtyActual: true, qtyPlanned: true, unitSnap: true, toText: true, order: { select: { unit: true } } } });
      const trucks = await db.truck.findMany({ select: { id: true, plateNumber: true, brand: true, model: true }, take: 1000 });
      const per = new Map(trucks.map((t) => [t.id, { id: t.id, plate: t.plateNumber, type: [t.brand, t.model].filter(Boolean).join(" "), cost: 0, advances: 0, trips: 0, tonnes: 0, destinations: new Set() }]));
      for (const l of costs) if (per.has(l.truckId)) per.get(l.truckId).cost += l.amount;
      for (const l of b.advances) if (per.has(l.truckId)) per.get(l.truckId).advances += l.amount;
      for (const t of trips) {
        const p = per.get(t.truckId);
        if (!p) continue;
        p.trips += 1;
        p.tonnes += tonnes(t.qtyActual ?? t.qtyPlanned, t.unitSnap || t.order?.unit) || 0;
        if (t.toText) p.destinations.add(t.toText);
      }
      const list = [...per.values()].filter((p) => p.cost || p.trips).map((p) => ({
        id: p.id, plate: p.plate, type: p.type, cost: p.cost, advances: p.advances, completedTrips: p.trips, tonnes: round(p.tonnes, 1),
        costPerTrip: p.trips ? Math.round(p.cost / p.trips) : null, costPerTonne: p.tonnes > 0 ? Math.round(p.cost / p.tonnes) : null,
        destinations: [...p.destinations].slice(0, 4),
      })).sort((a, b2) => b2.cost - a.cost);
      const limit = args.limit || 15;
      return {
        data: { period: range.label, category: args.category ? expenseLabel(args.category) : "Semua kategori biaya", trucks: list.slice(0, limit), truckCountWithActivity: list.length, truncated, method: "Biaya = pengeluaran kas Dibayar/Disetujui yang terhubung ke mobil atau trip-nya, tanpa panjar/pinjaman dan tanpa pembayaran pemasok. Trip = trip SELESAI dalam periode. Biaya per ton hanya untuk muatan bersatuan TON/KG.", caution: "Perbedaan biaya bisa karena rute, jarak, muatan, dan kondisi kendaraan. Jangan menyimpulkan kesalahan supir hanya dari angka ini." },
        visuals: [V.chart("bar", `Biaya per mobil · ${range.label}`, list.slice(0, limit).map((r) => r.plate), [{ name: "Biaya", values: list.slice(0, limit).map((r) => r.cost) }]),
          V.table("Efisiensi biaya armada", [
            { key: "plate", label: "Mobil", format: "text" }, { key: "cost", label: "Biaya", format: "rupiah", align: "right" }, { key: "completedTrips", label: "Trip", format: "number", align: "right" },
            { key: "tonnes", label: "Ton", format: "number", align: "right" }, { key: "costPerTrip", label: "Biaya/trip", format: "rupiah", align: "right" }, { key: "costPerTonne", label: "Biaya/ton", format: "rupiah", align: "right" },
          ], list.slice(0, limit))],
        sources: [{ type: "report", id: "fleet-profitability", label: "Profit Armada", href: "/fleet-profitability" }, { type: "report", id: "vehicle-expenses", label: "Pengeluaran per Mobil", href: "/expenses/vehicle" }],
        entities: [{ type: "period", id: `${range.from}..${range.to}`, label: range.label }],
      };
    },
  },
  {
    name: "getDriverPerformance",
    description: "Kinerja supir dalam satu periode: jumlah trip (selesai/berjalan/batal), total muatan, biaya trip (tanpa panjar) dan panjar yang diterima, biaya per trip/ton, tujuan. Tanpa 'driver' = bandingkan semua supir. Gunakan untuk 'trip supir Budi bulan ini', 'bandingkan supir'. Jangan menuduh kecurangan; sebutkan faktor rute dan muatan.",
    parameters: { type: "object", additionalProperties: false, properties: { driver: { type: "string", description: "Nama supir; kosongkan untuk semua" }, period: periodJson } },
    schema: z.object({ driver: z.string().max(80).optional(), period }),
    async handler({ db }, args) {
      const range = resolvePeriod(args.period || {});
      let driverFilter = {};
      if (args.driver) {
        const r = await resolveDriver(db, args.driver);
        if (r.status === "ambiguous") return { data: unresolved("supir", args.driver, r) };
        driverFilter = r.status === "found" ? { OR: [{ driverUserId: r.record.id }, { driverNameSnap: { equals: r.record.name, mode: "insensitive" } }] } : { driverNameSnap: { contains: args.driver, mode: "insensitive" } };
      }
      const trips = await db.trip.findMany({
        where: { AND: [driverFilter, { OR: [{ dispatchedAt: { gte: range.gte, lt: range.lt } }, { dispatchedAt: null, plannedDepartAt: { gte: range.gte, lt: range.lt } }] }] },
        select: { id: true, status: true, qtyActual: true, qtyPlanned: true, unitSnap: true, toText: true, driverNameSnap: true, driverUser: { select: { id: true, name: true } }, order: { select: { unit: true } } }, take: 5000,
      });
      const { rows } = await loadExpenses(db, { tripId: { in: trips.map((t) => t.id) } }, { take: 20000 });
      const b = classify(rows);
      const tripDriver = new Map(trips.map((t) => [t.id, t.driverUser?.name || t.driverNameSnap || "Tanpa nama"]));
      const per = new Map();
      const get = (name) => { if (!per.has(name)) per.set(name, { driver: name, completed: 0, active: 0, cancelled: 0, tonnes: 0, cost: 0, advances: 0, destinations: new Set() }); return per.get(name); };
      for (const t of trips) {
        const p = get(tripDriver.get(t.id));
        if (t.status === "COMPLETED") { p.completed += 1; p.tonnes += tonnes(t.qtyActual ?? t.qtyPlanned, t.unitSnap || t.order?.unit) || 0; }
        else if (t.status === "CANCELLED") p.cancelled += 1; else p.active += 1;
        if (t.toText) p.destinations.add(t.toText);
      }
      for (const l of b.costs) get(tripDriver.get(l.tripId)).cost += l.amount;
      for (const l of b.advances) get(tripDriver.get(l.tripId)).advances += l.amount;
      const list = [...per.values()].map((p) => ({ ...p, tonnes: round(p.tonnes, 1), costPerTrip: p.completed ? Math.round(p.cost / p.completed) : null, costPerTonne: p.tonnes > 0 ? Math.round(p.cost / p.tonnes) : null, destinations: [...p.destinations].slice(0, 5) })).sort((a, c) => c.completed - a.completed);
      return {
        data: { period: range.label, drivers: list.slice(0, 30), caution: "Bandingkan dengan memperhatikan rute, jarak, muatan, dan kondisi kendaraan. Angka ini bukan bukti pelanggaran." },
        visuals: [V.table(`Kinerja supir · ${range.label}`, [
          { key: "driver", label: "Supir", format: "text" }, { key: "completed", label: "Trip selesai", format: "number", align: "right" }, { key: "active", label: "Berjalan", format: "number", align: "right" },
          { key: "tonnes", label: "Ton", format: "number", align: "right" }, { key: "cost", label: "Biaya trip", format: "rupiah", align: "right" }, { key: "costPerTrip", label: "Biaya/trip", format: "rupiah", align: "right" },
        ], list.slice(0, 30))],
        sources: [{ type: "page", id: "trips", label: "Perjalanan", href: "/trips" }],
        entities: [{ type: "period", id: `${range.from}..${range.to}`, label: range.label }],
      };
    },
  },
];

module.exports = { definitions, truckOr };
// Silence unused helpers kept for future tools.
