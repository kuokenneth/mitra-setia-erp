// Page context sent by the browser is treated as a hint, never as authority:
// the server re-derives the entity from the route, checks the id exists and
// that the user may open that page, and only then mentions it to the model.
const { allowed, BY_NAME } = require("./registry");
const { isDay, isMonth } = require("./time");

const ID = /^[a-z0-9_-]{8,40}$/i;
const PAGE_NAMES = {
  "/dashboard": "Dashboard", "/orders": "Daftar Pesanan", "/trips": "Daftar Perjalanan", "/trucks": "Armada", "/fleet-map": "Peta Armada",
  "/expenses": "Pengeluaran", "/expenses/vehicle": "Pengeluaran per Mobil", "/inventory": "Persediaan", "/maintenance": "Servis",
  "/purchasing": "Pembelian", "/price-analytics": "Analitik Harga Sparepart", "/receivables": "Piutang", "/fleet-profitability": "Profit Armada",
  "/accounting": "Akuntansi", "/material-stock": "Ambang / Material",
};

const can = (user, tool) => BY_NAME.has(tool) && allowed(BY_NAME.get(tool), user);

function cleanFilters(raw) {
  if (!raw || typeof raw !== "object") return {};
  const out = {};
  for (const [k, v] of Object.entries(raw).slice(0, 12)) {
    if (!/^[a-zA-Z]{1,24}$/.test(k) || v == null || v === "") continue;
    if (typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (typeof v === "string") out[k] = v.replace(/[\r\n`]/g, " ").slice(0, 60);
  }
  return out;
}

/**
 * @returns {Promise<{ summary: string|null, entity: object|null, stored: object }>}
 */
async function resolvePageContext(db, user, raw) {
  const route = typeof raw?.route === "string" ? raw.route.split("#")[0].slice(0, 200) : "";
  const [path, search = ""] = route.split("?");
  const params = new URLSearchParams(search);
  const filters = cleanFilters(raw?.filters);
  const dateRange = {};
  if (isDay(raw?.dateRange?.from)) dateRange.from = raw.dateRange.from;
  if (isDay(raw?.dateRange?.to)) dateRange.to = raw.dateRange.to;
  if (isMonth(raw?.dateRange?.month)) dateRange.month = raw.dateRange.month;
  const stored = { route: path || null, filters, dateRange };
  let entity = null;
  let summary = null;

  const orderId = path.match(/^\/orders\/([^/]+)$/)?.[1];
  const tripId = path.match(/^\/trips\/([^/]+)$/)?.[1];
  const truckId = filters.truckId;
  const itemId = path === "/price-analytics" ? params.get("item") : null;

  if (orderId && orderId !== "new" && ID.test(orderId) && can(user, "getOrderProgress")) {
    const o = await db.order.findUnique({ where: { id: orderId }, select: { id: true, orderNo: true, customerName: true, customer: { select: { name: true } } } });
    if (o) { entity = { type: "order", id: o.id, label: o.orderNo }; summary = `Pengguna sedang membuka Detail Pesanan ${o.orderNo} (pelanggan ${o.customer?.name || o.customerName || "-"}, id ${o.id}). "Pesanan ini" berarti pesanan tersebut.`; }
  } else if (tripId && ID.test(tripId) && can(user, "getTripDetails")) {
    const t = await db.trip.findUnique({ where: { id: tripId }, select: { id: true, tripNo: true, plateNumberSnap: true, truck: { select: { id: true, plateNumber: true } } } });
    if (t) { entity = { type: "trip", id: t.id, label: t.tripNo || t.id }; summary = `Pengguna sedang membuka Detail Perjalanan ${t.tripNo || t.id} (mobil ${t.truck?.plateNumber || t.plateNumberSnap || "-"}, id ${t.id}). "Trip ini" berarti trip tersebut; "mobil ini" berarti ${t.truck?.plateNumber || "mobil trip itu"}.`; }
  } else if (truckId && ID.test(truckId) && can(user, "getTruckOverview")) {
    const t = await db.truck.findUnique({ where: { id: truckId }, select: { id: true, plateNumber: true } });
    if (t) { entity = { type: "truck", id: t.id, label: t.plateNumber }; summary = `Pengguna sedang melihat data mobil ${t.plateNumber} (id ${t.id}) di halaman ${PAGE_NAMES[path] || path}. "Mobil ini" berarti ${t.plateNumber}.`; }
  } else if (itemId && ID.test(itemId) && can(user, "searchInventoryItems")) {
    const i = await db.item.findUnique({ where: { id: itemId }, select: { id: true, name: true, sku: true } });
    if (i) { entity = { type: "item", id: i.id, label: i.name }; summary = `Pengguna sedang melihat analitik harga barang ${i.name} (SKU ${i.sku}, id ${i.id}). "Barang ini" berarti barang tersebut.`; }
  }
  if (!summary && PAGE_NAMES[path]) summary = `Pengguna sedang berada di halaman ${PAGE_NAMES[path]}.`;
  const extra = [];
  if (dateRange.month) extra.push(`bulan yang dipilih di halaman: ${dateRange.month}`);
  if (dateRange.from || dateRange.to) extra.push(`rentang tanggal di halaman: ${dateRange.from || "?"} s/d ${dateRange.to || "?"}`);
  const shownFilters = Object.entries(filters).filter(([k]) => k !== "truckId");
  if (shownFilters.length) extra.push(`filter halaman: ${shownFilters.map(([k, v]) => `${k}=${v}`).join(", ")}`);
  if (extra.length) summary = `${summary || "Konteks halaman:"} (${extra.join("; ")}). Pakai hanya bila pertanyaan merujuk ke "halaman ini"/"periode ini".`;
  if (entity) stored.entity = entity;
  return { summary, entity, stored };
}

module.exports = { resolvePageContext, cleanFilters, PAGE_NAMES };
