const { z } = require("zod");
const { resolveItem, resolveTruck, unresolved } = require("../resolve");
const { resolvePeriod, jakartaDay, shiftMonth, currentMonth, monthLabel } = require("../time");
const { round, clip } = require("../format");
const { periodJson, period } = require("./orders");
const V = require("../visuals");

const CATEGORY = { GENERAL_SPAREPART: "Sparepart umum", TIRE: "Ban", BATTERY: "Aki", OIL: "Oli", OTHER: "Lainnya" };
const UNIT_STATUS = { IN_STOCK: "Di gudang", IN_TRANSIT: "Dalam pengiriman", ASSIGNED: "Terpasang", RETREADING: "Vulkanisir", REPAIRING: "Perbaikan", SCRAPPED: "Afkir", LOST: "Hilang", RETURNED_TO_SUPPLIER: "Diretur" };

async function stockFor(db, itemIds) {
  const [stocks, units, batches] = await Promise.all([
    db.inventoryStock.findMany({ where: { itemId: { in: itemIds } }, select: { itemId: true, qty: true, location: { select: { name: true } } } }),
    db.stockUnit.groupBy({ by: ["itemId", "status"], where: { itemId: { in: itemIds } }, _count: { _all: true } }),
    // FIFO batches carry the remaining quantity and purchase price used for valuation.
    db.inventoryBatch.findMany({ where: { itemId: { in: itemIds }, remainingQty: { gt: 0 } }, select: { itemId: true, remainingQty: true, unitPrice: true } }),
  ]);
  const map = new Map(itemIds.map((id) => [id, { byLocation: [], total: 0, units: {}, batchValue: 0, batchQty: 0 }]));
  for (const s of stocks) { const m = map.get(s.itemId); m.byLocation.push({ location: s.location.name, qty: s.qty }); m.total += s.qty; }
  for (const u of units) map.get(u.itemId).units[UNIT_STATUS[u.status] || u.status] = u._count._all;
  for (const b of batches) { const m = map.get(b.itemId); m.batchQty += b.remainingQty; if (b.unitPrice != null) m.batchValue += b.remainingQty * b.unitPrice; }
  return map;
}

async function usageByItem(db, itemIds, since) {
  const rows = await db.stockMovement.groupBy({ by: ["itemId"], where: { itemId: { in: itemIds }, type: "OUT", createdAt: { gte: since } }, _sum: { qty: true, totalCost: true } });
  return new Map(rows.map((r) => [r.itemId, { qty: r._sum.qty || 0, cost: r._sum.totalCost || 0 }]));
}

async function openPurchaseQty(db, itemIds) {
  const rows = await db.purchaseOrderItem.findMany({ where: { itemId: { in: itemIds }, purchaseOrder: { status: { in: ["APPROVED", "SENT_TO_SUPPLIER", "PARTIALLY_RECEIVED"] } } }, select: { itemId: true, qty: true, receivedQty: true } });
  const map = new Map();
  for (const r of rows) map.set(r.itemId, (map.get(r.itemId) || 0) + Math.max(0, r.qty - r.receivedQty));
  return map;
}

const definitions = [
  {
    name: "searchInventoryItems",
    description: "Cari barang/sparepart (nama, SKU, merek, part number, alias, nomor seri ban) dan tampilkan stok per gudang, unit berseri per status, nilai persediaan (FIFO sisa batch), pemakaian 90 hari, dan PO yang belum diterima. Gunakan untuk 'oli 15W-40 masih ada berapa', 'stok ban', 'nomor seri ban X di mana'.",
    parameters: { type: "object", additionalProperties: false, properties: {
      q: { type: "string", description: "Nama, SKU, merek, part number, alias, atau nomor seri" },
      category: { type: "string", enum: Object.keys(CATEGORY) },
      limit: { type: "integer", minimum: 1, maximum: 30 },
    } },
    schema: z.object({ q: z.string().max(100).optional(), category: z.enum(Object.keys(CATEGORY)).optional(), limit: z.number().int().min(1).max(30).optional() }),
    async handler({ db, now }, args) {
      // Serial number lookup first (tyres, batteries).
      if (args.q && args.q.replace(/\s/g, "").length >= 4) {
        const unit = await db.stockUnit.findFirst({ where: { OR: [{ serialNumber: { equals: args.q.trim(), mode: "insensitive" } }, { barcode: { equals: args.q.trim(), mode: "insensitive" } }] }, select: { id: true, serialNumber: true, status: true, purchasePrice: true, purchasedAt: true, retreadCount: true, item: { select: { id: true, name: true, sku: true } }, location: { select: { name: true } }, assignments: { where: { removedAt: null }, select: { installedAt: true, truck: { select: { id: true, plateNumber: true } } }, take: 1 } } });
        if (unit) {
          return {
            data: { matchType: "serialNumber", unit: { serial: unit.serialNumber, item: unit.item.name, sku: unit.item.sku, status: UNIT_STATUS[unit.status], location: unit.location?.name || null, installedOn: unit.assignments[0] ? { truck: unit.assignments[0].truck.plateNumber, since: jakartaDay(unit.assignments[0].installedAt) } : null, purchasePrice: unit.purchasePrice, purchasedAt: jakartaDay(unit.purchasedAt), retreadCount: unit.retreadCount } },
            sources: [{ type: "page", id: "inventory", label: "Persediaan", href: "/inventory" }],
            entities: [{ type: "item", id: unit.item.id, label: unit.item.name }],
          };
        }
      }
      let items;
      if (args.q) {
        const r = await resolveItem(db, args.q);
        if (r.status === "found") items = [r.record];
        else if (r.status === "ambiguous") items = await db.item.findMany({ where: { id: { in: r.candidates.map((c) => c.id) } }, select: { id: true, name: true, sku: true, brand: true, unit: true, category: true, isSerialized: true } });
        else return { data: unresolved("barang", args.q, r) };
      } else {
        items = await db.item.findMany({ where: args.category ? { category: args.category } : {}, select: { id: true, name: true, sku: true, brand: true, unit: true, category: true, isSerialized: true }, orderBy: { name: "asc" }, take: args.limit || 20 });
      }
      if (args.category) items = items.filter((i) => i.category === args.category);
      items = items.slice(0, args.limit || 20);
      const ids = items.map((i) => i.id);
      const since = new Date(now.getTime() - 90 * 86400000);
      const [stock, usage, onOrder] = await Promise.all([stockFor(db, ids), usageByItem(db, ids, since), openPurchaseQty(db, ids)]);
      const rows = items.map((i) => {
        const s = stock.get(i.id);
        const u = usage.get(i.id) || { qty: 0, cost: 0 };
        const inStock = i.isSerialized ? (s.units["Di gudang"] || 0) : s.total;
        const monthly = u.qty / 3;
        return {
          id: i.id, name: i.name, sku: i.sku, brand: i.brand, category: CATEGORY[i.category], unit: i.unit, serialized: i.isSerialized,
          inStock: round(inStock), byLocation: s.byLocation.map((l) => ({ ...l, qty: round(l.qty) })), serialUnitsByStatus: i.isSerialized ? s.units : undefined,
          valueFifo: s.batchValue ? Math.round(s.batchValue) : null, used90Days: round(u.qty), avgMonthlyUse: round(monthly), onOpenPurchaseOrders: round(onOrder.get(i.id) || 0),
          monthsOfCover: monthly > 0 ? round(inStock / monthly, 1) : null,
        };
      });
      return {
        data: { ambiguous: rows.length > 1 && !!args.q, items: rows, valuationMethod: "Nilai = sisa qty batch × harga beli batch (FIFO). Kosong jika batch tidak berharga.", asOf: jakartaDay(now) },
        visuals: [V.table("Stok barang", [
          { key: "name", label: "Barang", format: "text" }, { key: "sku", label: "SKU", format: "text" }, { key: "inStock", label: "Stok", format: "number", align: "right" },
          { key: "unit", label: "Satuan", format: "text" }, { key: "avgMonthlyUse", label: "Pakai/bln", format: "number", align: "right" }, { key: "valueFifo", label: "Nilai", format: "rupiah", align: "right" },
        ], rows)],
        sources: [{ type: "page", id: "inventory", label: "Persediaan", href: "/inventory" }],
        entities: rows.length === 1 ? [{ type: "item", id: rows[0].id, label: rows[0].name }] : [],
      };
    },
  },
  {
    name: "getInventoryMovements",
    description: "Riwayat pergerakan stok (masuk, keluar/pemakaian, penyesuaian, transfer) untuk satu barang dan/atau satu mobil dalam periode.",
    parameters: { type: "object", additionalProperties: false, properties: { item: { type: "string" }, truck: { type: "string" }, type: { type: "string", enum: ["IN", "OUT", "ADJUST", "TRANSFER"] }, period: periodJson, limit: { type: "integer", minimum: 1, maximum: 50 } } },
    schema: z.object({ item: z.string().max(100).optional(), truck: z.string().max(60).optional(), type: z.enum(["IN", "OUT", "ADJUST", "TRANSFER"]).optional(), period, limit: z.number().int().min(1).max(50).optional() }),
    async handler({ db }, args) {
      const and = [];
      const entities = [];
      if (args.item) {
        const r = await resolveItem(db, args.item);
        if (r.status !== "found") return { data: unresolved("barang", args.item, r) };
        and.push({ itemId: r.record.id });
        entities.push({ type: "item", id: r.record.id, label: r.record.name });
      }
      if (args.truck) {
        const r = await resolveTruck(db, args.truck);
        if (r.status !== "found") return { data: unresolved("mobil", args.truck, r) };
        and.push({ OR: [{ toTruckId: r.record.id }, { fromTruckId: r.record.id }, { maintenance: { truckId: r.record.id } }] });
        entities.push({ type: "truck", id: r.record.id, label: r.record.plateNumber });
      }
      if (args.type) and.push({ type: args.type });
      const range = resolvePeriod(args.period || {});
      and.push({ createdAt: { gte: range.gte, lt: range.lt } });
      const moves = await db.stockMovement.findMany({ where: { AND: and }, orderBy: { createdAt: "desc" }, take: args.limit || 30, select: { createdAt: true, type: true, qty: true, unitPrice: true, totalCost: true, note: true, item: { select: { name: true, unit: true } }, fromLocation: { select: { name: true } }, toLocation: { select: { name: true } }, toTruck: { select: { plateNumber: true } }, fromTruck: { select: { plateNumber: true } }, maintenance: { select: { number: true, truck: { select: { plateNumber: true } } } } } });
      const rows = moves.map((m) => ({ date: jakartaDay(m.createdAt), type: { IN: "Masuk", OUT: "Keluar", ADJUST: "Penyesuaian", TRANSFER: "Transfer" }[m.type], item: m.item.name, qty: m.qty, unit: m.item.unit, cost: m.totalCost, from: m.fromLocation?.name || m.fromTruck?.plateNumber || null, to: m.toLocation?.name || m.toTruck?.plateNumber || m.maintenance?.truck?.plateNumber || null, job: m.maintenance?.number || null, note: clip(m.note, 80) }));
      return {
        data: { period: range.label, count: rows.length, movements: rows },
        visuals: rows.length ? [V.table(`Pergerakan stok · ${range.label}`, [
          { key: "date", label: "Tanggal", format: "date" }, { key: "type", label: "Jenis", format: "text" }, { key: "item", label: "Barang", format: "text" },
          { key: "qty", label: "Qty", format: "number", align: "right" }, { key: "to", label: "Ke", format: "text" }, { key: "cost", label: "Nilai", format: "rupiah", align: "right" },
        ], rows)] : [],
        sources: [{ type: "page", id: "inventory", label: "Persediaan", href: "/inventory" }],
        entities,
      };
    },
  },
  {
    name: "getSparePartUsage",
    description: "Konsumsi sparepart/oli/ban dikelompokkan per mobil, per barang, atau per bulan dalam periode, termasuk unit berseri yang dipasang. Untuk per mobil juga memberi jumlah trip selesai dan rasio pemakaian per trip. Gunakan untuk 'mobil mana paling banyak menghabiskan oli dibanding jumlah trip 3 bulan terakhir', 'pemakaian oli per bulan', 'sparepart paling sering dipakai'.",
    parameters: { type: "object", additionalProperties: false, required: ["groupBy"], properties: {
      groupBy: { type: "string", enum: ["truck", "item", "month"] }, category: { type: "string", enum: Object.keys(CATEGORY) }, item: { type: "string" }, period: periodJson, limit: { type: "integer", minimum: 1, maximum: 50 },
    } },
    schema: z.object({ groupBy: z.enum(["truck", "item", "month"]), category: z.enum(Object.keys(CATEGORY)).optional(), item: z.string().max(100).optional(), period, limit: z.number().int().min(1).max(50).optional() }),
    async handler({ db, now }, args) {
      const range = resolvePeriod(args.period || { from: `${shiftMonth(currentMonth(now), -2)}-01` });
      const itemWhere = {};
      if (args.category) itemWhere.category = args.category;
      if (args.item) {
        const r = await resolveItem(db, args.item);
        if (r.status !== "found") return { data: unresolved("barang", args.item, r) };
        itemWhere.id = r.record.id;
      }
      const [moves, installs] = await Promise.all([
        db.stockMovement.findMany({ where: { type: "OUT", stockUnitId: null, createdAt: { gte: range.gte, lt: range.lt }, item: itemWhere }, select: { createdAt: true, qty: true, totalCost: true, itemId: true, toTruckId: true, item: { select: { name: true, unit: true } }, maintenance: { select: { truckId: true, status: true } } }, take: 20000 }),
        db.truckSparePartAssignment.findMany({ where: { installedAt: { gte: range.gte, lt: range.lt }, stockUnit: { item: itemWhere } }, select: { installedAt: true, truckId: true, installCost: true, stockUnit: { select: { purchasePrice: true, itemId: true, item: { select: { name: true, unit: true } } } } }, take: 20000 }),
      ]);
      const lines = [
        ...moves.filter((m) => m.maintenance?.status !== "CANCELLED").map((m) => ({ date: m.createdAt, truckId: m.maintenance?.truckId || m.toTruckId || null, itemId: m.itemId, item: m.item.name, unit: m.item.unit, qty: m.qty, cost: m.totalCost || 0 })),
        ...installs.map((a) => ({ date: a.installedAt, truckId: a.truckId, itemId: a.stockUnit.itemId, item: a.stockUnit.item.name, unit: a.stockUnit.item.unit, qty: 1, cost: a.installCost ?? a.stockUnit.purchasePrice ?? 0 })),
      ];
      const groups = new Map();
      const keyOf = (l) => (args.groupBy === "truck" ? l.truckId || "__none" : args.groupBy === "item" ? l.itemId : jakartaDay(l.date).slice(0, 7));
      for (const l of lines) {
        const k = keyOf(l);
        if (!groups.has(k)) groups.set(k, { key: k, qty: 0, cost: 0, units: new Set(), items: new Map() });
        const g = groups.get(k);
        g.qty += l.qty; g.cost += Number(l.cost || 0); g.units.add(l.unit); g.items.set(l.item, (g.items.get(l.item) || 0) + l.qty);
      }
      let rows = [...groups.values()];
      if (args.groupBy === "truck") {
        const trucks = await db.truck.findMany({ where: { id: { in: rows.map((r) => r.key).filter((k) => k !== "__none") } }, select: { id: true, plateNumber: true } });
        const plate = new Map(trucks.map((t) => [t.id, t.plateNumber]));
        const trips = await db.trip.groupBy({ by: ["truckId"], where: { status: "COMPLETED", truckId: { in: [...plate.keys()] }, OR: [{ completedAt: { gte: range.gte, lt: range.lt } }, { completedAt: null, arrivedAt: { gte: range.gte, lt: range.lt } }] }, _count: { _all: true } });
        const tripCount = new Map(trips.map((t) => [t.truckId, t._count._all]));
        rows = rows.map((r) => ({ label: r.key === "__none" ? "Tidak terhubung ke mobil" : plate.get(r.key) || r.key, truckId: r.key === "__none" ? null : r.key, qty: round(r.qty), unit: [...r.units].join("/"), cost: Math.round(r.cost), completedTrips: tripCount.get(r.key) || 0, qtyPerTrip: tripCount.get(r.key) ? round(r.qty / tripCount.get(r.key), 2) : null, topItems: [...r.items].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, q]) => `${n} (${round(q)})`) }));
        rows.sort((a, b) => (b.qtyPerTrip ?? -1) - (a.qtyPerTrip ?? -1) || b.qty - a.qty);
      } else if (args.groupBy === "item") {
        const names = new Map(lines.map((l) => [l.itemId, l.item]));
        rows = rows.map((r) => ({ label: names.get(r.key), itemId: r.key, qty: round(r.qty), unit: [...r.units].join("/"), cost: Math.round(r.cost) })).sort((a, b) => b.qty - a.qty);
      } else {
        rows = rows.map((r) => ({ label: monthLabel(r.key), month: r.key, qty: round(r.qty), unit: [...r.units].join("/"), cost: Math.round(r.cost) })).sort((a, b) => a.month.localeCompare(b.month));
      }
      const limit = args.limit || 20;
      const mixedUnits = new Set(lines.map((l) => l.unit)).size > 1;
      return {
        data: { period: range.label, groupBy: args.groupBy, filter: { category: args.category ? CATEGORY[args.category] : null, item: args.item || null }, rows: rows.slice(0, limit), totalQty: round(lines.reduce((s, l) => s + l.qty, 0)), totalCost: Math.round(lines.reduce((s, l) => s + Number(l.cost || 0), 0)), mixedUnitsWarning: mixedUnits ? "Barang memakai satuan berbeda; jumlah qty gabungan hanya indikatif." : null, method: "Pemakaian = stok keluar ke servis/mobil (non-seri, servis batal dikecualikan) + unit berseri yang dipasang." },
        visuals: [V.chart(args.groupBy === "month" ? "line" : "bar", `Pemakaian · ${range.label}`, rows.slice(0, limit).map((r) => r.label), [{ name: args.groupBy === "truck" ? "Qty per trip" : "Qty", values: rows.slice(0, limit).map((r) => (args.groupBy === "truck" ? r.qtyPerTrip ?? 0 : r.qty)) }], { format: "number" }),
          V.table("Rincian pemakaian", [
            { key: "label", label: args.groupBy === "truck" ? "Mobil" : args.groupBy === "item" ? "Barang" : "Bulan", format: "text" }, { key: "qty", label: "Qty", format: "number", align: "right" },
            ...(args.groupBy === "truck" ? [{ key: "completedTrips", label: "Trip", format: "number", align: "right" }, { key: "qtyPerTrip", label: "Qty/trip", format: "number", align: "right" }] : []),
            { key: "cost", label: "Nilai", format: "rupiah", align: "right" },
          ], rows.slice(0, limit))],
        sources: [{ type: "page", id: "inventory", label: "Persediaan", href: "/inventory" }, { type: "page", id: "maintenance", label: "Servis", href: "/maintenance" }],
        entities: [{ type: "period", id: `${range.from}..${range.to}`, label: range.label }],
      };
    },
  },
  {
    name: "getRestockRecommendations",
    description: "Barang dengan stok menipis dibanding pemakaian 90 hari terakhir, plus saran jumlah beli ulang (cakupan target dalam bulan dikurangi stok dan PO terbuka). Gunakan untuk 'stok apa yang hampir habis', 'perlu beli apa'.",
    parameters: { type: "object", additionalProperties: false, properties: { coverMonths: { type: "number", minimum: 0.5, maximum: 6, description: "Target cakupan stok dalam bulan (default 1.5)" }, category: { type: "string", enum: Object.keys(CATEGORY) }, limit: { type: "integer", minimum: 1, maximum: 50 } } },
    schema: z.object({ coverMonths: z.number().min(0.5).max(6).optional(), category: z.enum(Object.keys(CATEGORY)).optional(), limit: z.number().int().min(1).max(50).optional() }),
    async handler({ db, now }, args) {
      const since = new Date(now.getTime() - 90 * 86400000);
      const used = await db.stockMovement.groupBy({ by: ["itemId"], where: { type: "OUT", createdAt: { gte: since }, ...(args.category ? { item: { category: args.category } } : {}) }, _sum: { qty: true } });
      const ids = used.filter((u) => (u._sum.qty || 0) > 0).map((u) => u.itemId);
      if (!ids.length) return { data: { items: [], note: "Tidak ada pemakaian stok dalam 90 hari terakhir." } };
      const [items, stock, onOrder] = await Promise.all([
        db.item.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, sku: true, unit: true, isSerialized: true } }),
        stockFor(db, ids), openPurchaseQty(db, ids),
      ]);
      const cover = args.coverMonths || 1.5;
      const usedMap = new Map(used.map((u) => [u.itemId, u._sum.qty || 0]));
      const rows = items.map((i) => {
        const monthly = usedMap.get(i.id) / 3;
        const s = stock.get(i.id);
        const inStock = i.isSerialized ? (s.units["Di gudang"] || 0) : s.total;
        const open = onOrder.get(i.id) || 0;
        const suggest = Math.max(0, Math.ceil(monthly * cover - inStock - open));
        return { id: i.id, name: i.name, sku: i.sku, unit: i.unit, inStock: round(inStock), avgMonthlyUse: round(monthly), monthsOfCover: monthly > 0 ? round(inStock / monthly, 1) : null, onOpenPO: round(open), suggestedOrderQty: suggest };
      }).filter((r) => r.suggestedOrderQty > 0).sort((a, b) => (a.monthsOfCover ?? 99) - (b.monthsOfCover ?? 99));
      return {
        data: { coverMonths: cover, items: rows.slice(0, args.limit || 20), method: `Saran = rata-rata pemakaian bulanan (90 hari) × ${cover} bulan − stok − sisa PO terbuka. Ini perkiraan; cek kebutuhan servis terjadwal.` },
        visuals: [V.table("Saran beli ulang", [
          { key: "name", label: "Barang", format: "text" }, { key: "inStock", label: "Stok", format: "number", align: "right" }, { key: "avgMonthlyUse", label: "Pakai/bln", format: "number", align: "right" },
          { key: "monthsOfCover", label: "Cukup (bln)", format: "number", align: "right" }, { key: "onOpenPO", label: "PO terbuka", format: "number", align: "right" }, { key: "suggestedOrderQty", label: "Saran beli", format: "number", align: "right" },
        ], rows.slice(0, args.limit || 20))],
        sources: [{ type: "page", id: "inventory", label: "Persediaan", href: "/inventory" }, { type: "page", id: "purchasing", label: "Pembelian", href: "/purchasing" }],
      };
    },
  },
];

module.exports = { definitions, CATEGORY };
