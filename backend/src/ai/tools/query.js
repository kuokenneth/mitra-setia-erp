// Validated, read-only query layer for questions the specialised tools do not
// cover. The model may only name approved entities, fields, operators and
// aggregations; everything is translated to parameterised Prisma calls.
// No raw SQL, no relations beyond the approved ones, no sensitive fields.
const { z } = require("zod");
const { jakartaDay } = require("../time");
const V = require("../visuals");

// type: text | number | date | enum | bool | id
const ENTITIES = {
  order: { model: "order", label: "Pesanan", href: (r) => `/orders/${r.id}`, fields: {
    orderNo: "text", deliveryOrderNo: "text", spkNo: "text", customerName: "text", cargoName: "text", cargoCategory: "enum", status: "enum", orderType: "enum",
    qty: "number", unit: "text", fromText: "text", toText: "text", plannedAt: "date", createdAt: "date", customerId: "id" } },
  trip: { model: "trip", label: "Perjalanan", href: (r) => `/trips/${r.id}`, fields: {
    tripNo: "text", status: "enum", purpose: "enum", phase: "enum", plateNumberSnap: "text", driverNameSnap: "text", fromText: "text", toText: "text", cargoNameSnap: "text",
    qtyPlanned: "number", qtyActual: "number", unitSnap: "text", plannedDepartAt: "date", dispatchedAt: "date", arrivedAt: "date", completedAt: "date", createdAt: "date",
    truckId: "id", orderId: "id", driverUserId: "id", billingCustomerName: "text" } },
  truck: { model: "truck", label: "Mobil", href: () => "/trucks", fields: {
    plateNumber: "text", brand: "text", model: "text", year: "number", status: "enum", stnkExpiry: "date", capacityTons: "number", currentLocation: "text", baseLocation: "text", lastGpsAt: "date", createdAt: "date" } },
  expense: { model: "expense", label: "Pengeluaran", href: () => "/expenses", fields: {
    status: "enum", category: "enum", paymentMethod: "enum", amount: "number", currency: "text", reason: "text", clientName: "text", expenseDate: "date", paidAt: "date", approvedAt: "date", createdAt: "date", truckId: "id", tripId: "id" } },
  item: { model: "item", label: "Barang", href: () => "/inventory", fields: { name: "text", sku: "text", brand: "text", partNumber: "text", category: "enum", unit: "text", isSerialized: "bool", createdAt: "date" } },
  stockMovement: { model: "stockMovement", label: "Pergerakan stok", href: () => "/inventory", fields: { type: "enum", qty: "number", unitPrice: "number", totalCost: "number", createdAt: "date", itemId: "id", toTruckId: "id", fromTruckId: "id", maintenanceId: "id" } },
  maintenance: { model: "truckMaintenance", label: "Servis", href: () => "/maintenance", fields: { number: "text", title: "text", status: "enum", isOilChange: "bool", odometerKm: "number", oilChangedAt: "date", createdAt: "date", doneAt: "date", truckId: "id" } },
  purchaseOrder: { model: "purchaseOrder", label: "Purchase order", href: () => "/purchasing", fields: { number: "text", status: "enum", tax: "number", shippingCost: "number", discount: "number", estimatedArrival: "date", createdAt: "date", supplierId: "id" } },
  supplierBill: { model: "supplierBill", label: "Tagihan pemasok", href: () => "/purchasing", fields: { number: "text", invoiceNumber: "text", status: "enum", amount: "number", invoiceDate: "date", dueDate: "date", createdAt: "date", supplierId: "id" } },
  invoice: { model: "invoice", label: "Invoice pelanggan", href: () => "/receivables", fields: { number: "text", status: "enum", customerName: "text", total: "number", subtotal: "number", tax: "number", issuedAt: "date", dueAt: "date", paidAt: "date", customerId: "id" } },
  customer: { model: "customer", label: "Pelanggan", href: () => "/orders", fields: { name: "text", createdAt: "date" } },
  supplier: { model: "supplier", label: "Pemasok", href: () => "/purchasing", fields: { name: "text", createdAt: "date" } },
};

const OPS = ["eq", "neq", "in", "contains", "startsWith", "gt", "gte", "lt", "lte", "isNull", "notNull"];
const MAX_LIMIT = 50;

function coerce(type, value) {
  if (value == null) return value;
  if (type === "number") { const n = Number(value); if (!Number.isFinite(n)) throw new Error("Nilai angka tidak valid"); return n; }
  if (type === "date") {
    const s = String(value);
    const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00+07:00`) : new Date(s);
    if (Number.isNaN(d.getTime())) throw new Error("Nilai tanggal tidak valid (YYYY-MM-DD)");
    return d;
  }
  if (type === "bool") return value === true || value === "true";
  return String(value).slice(0, 120);
}

function buildWhere(entity, filters = []) {
  const spec = ENTITIES[entity];
  const and = [];
  for (const f of filters) {
    const type = spec.fields[f.field];
    if (!type) throw new Error(`Field "${f.field}" tidak diizinkan untuk ${entity}`);
    const textual = type === "text";
    const v = (x) => coerce(type, x);
    switch (f.op) {
      case "eq": and.push({ [f.field]: textual ? { equals: v(f.value), mode: "insensitive" } : v(f.value) }); break;
      case "neq": and.push({ NOT: { [f.field]: v(f.value) } }); break;
      case "in": if (!Array.isArray(f.value) || f.value.length > 50) throw new Error("Operator in butuh daftar (maks 50)"); and.push({ [f.field]: { in: f.value.map(v) } }); break;
      case "contains": case "startsWith":
        if (!textual) throw new Error(`${f.op} hanya untuk teks`);
        and.push({ [f.field]: { [f.op]: v(f.value), mode: "insensitive" } }); break;
      case "gt": case "gte": case "lt": case "lte":
        if (!["number", "date"].includes(type)) throw new Error(`${f.op} hanya untuk angka/tanggal`);
        and.push({ [f.field]: { [f.op]: v(f.value) } }); break;
      case "isNull": and.push({ [f.field]: null }); break;
      case "notNull": and.push({ NOT: { [f.field]: null } }); break;
      default: throw new Error(`Operator "${f.op}" tidak dikenal`);
    }
  }
  if (entity === "expense") and.push({ currency: "IDR" });
  return { AND: and };
}

const filterSchema = z.object({ field: z.string().max(40), op: z.enum(OPS), value: z.union([z.string().max(120), z.number(), z.boolean(), z.array(z.union([z.string().max(120), z.number()])).max(50), z.null()]).optional() });

const definitions = [
  {
    name: "queryRecords",
    description: `Kueri fleksibel tervalidasi (hanya baca) untuk pertanyaan yang tidak tercakup alat lain: filter, kelompokkan, agregasi, urutkan. Entitas & field yang diizinkan: ${Object.entries(ENTITIES).map(([k, s]) => `${k}{${Object.keys(s.fields).join(",")}}`).join("; ")}. Operator: ${OPS.join(", ")}. Tanggal pakai YYYY-MM-DD (WIB). Untuk total uang (pengeluaran/laba/utang) PRIORITASKAN alat khusus karena alat ini tidak memisahkan panjar, komponen biaya, atau transaksi void.`,
    parameters: { type: "object", additionalProperties: false, required: ["entity"], properties: {
      entity: { type: "string", enum: Object.keys(ENTITIES) },
      filters: { type: "array", maxItems: 10, items: { type: "object", additionalProperties: false, required: ["field", "op"], properties: { field: { type: "string" }, op: { type: "string", enum: OPS }, value: {} } } },
      groupBy: { type: "array", maxItems: 2, items: { type: "string" } },
      aggregate: { type: "object", additionalProperties: false, properties: { sum: { type: "array", items: { type: "string" } }, avg: { type: "array", items: { type: "string" } }, min: { type: "array", items: { type: "string" } }, max: { type: "array", items: { type: "string" } } } },
      select: { type: "array", maxItems: 10, items: { type: "string" }, description: "Field untuk mode daftar" },
      orderBy: { type: "object", additionalProperties: false, properties: { field: { type: "string" }, direction: { type: "string", enum: ["asc", "desc"] } } },
      limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT },
    } },
    schema: z.object({
      entity: z.enum(Object.keys(ENTITIES)), filters: z.array(filterSchema).max(10).optional(), groupBy: z.array(z.string().max(40)).max(2).optional(),
      aggregate: z.object({ sum: z.array(z.string()).max(5).optional(), avg: z.array(z.string()).max(5).optional(), min: z.array(z.string()).max(5).optional(), max: z.array(z.string()).max(5).optional() }).optional(),
      select: z.array(z.string().max(40)).max(10).optional(), orderBy: z.object({ field: z.string().max(40), direction: z.enum(["asc", "desc"]).optional() }).optional(), limit: z.number().int().min(1).max(MAX_LIMIT).optional(),
    }),
    async handler({ db }, args) {
      const spec = ENTITIES[args.entity];
      const delegate = db[spec.model];
      const where = buildWhere(args.entity, args.filters);
      const check = (f, types) => { const t = spec.fields[f]; if (!t || (types && !types.includes(t))) throw new Error(`Field "${f}" tidak diizinkan di sini`); return f; };
      const limit = Math.min(args.limit || 20, MAX_LIMIT);
      const aggSpec = {};
      for (const kind of ["sum", "avg", "min", "max"]) {
        const fields = args.aggregate?.[kind];
        if (fields?.length) aggSpec[`_${kind}`] = Object.fromEntries(fields.map((f) => [check(f, kind === "sum" || kind === "avg" ? ["number"] : ["number", "date"]), true]));
      }
      if (args.groupBy?.length) {
        const by = args.groupBy.map((f) => check(f, ["text", "enum", "bool", "id", "number"]));
        const orderField = args.orderBy?.field;
        const orderBy = orderField && by.includes(orderField) ? { [orderField]: args.orderBy.direction || "asc" } : { _count: { [by[0]]: "desc" } };
        const rows = await delegate.groupBy({ by, where, _count: { _all: true }, ...aggSpec, orderBy, take: limit });
        const flat = rows.map((r) => ({ ...Object.fromEntries(by.map((f) => [f, r[f]])), count: r._count._all, ...Object.fromEntries(Object.entries(aggSpec).flatMap(([k, fields]) => Object.keys(fields).map((f) => [`${k.slice(1)}_${f}`, r[k]?.[f] instanceof Date ? jakartaDay(r[k][f]) : r[k]?.[f] ?? null]))) }));
        const firstNumeric = Object.keys(flat[0] || {}).find((k) => k.startsWith("sum_")) || "count";
        return {
          data: { entity: args.entity, mode: "groupBy", groupBy: by, rows: flat },
          visuals: flat.length ? [V.table(`${spec.label} per ${by.join(" & ")}`, Object.keys(flat[0]).map((k) => ({ key: k, label: k, format: k.startsWith("sum_") || k.startsWith("avg_") ? (["amount", "total", "totalCost", "subtotal"].some((m) => k.endsWith(m)) ? "rupiah" : "number") : k === "count" ? "number" : "text", align: k === "count" || k.includes("_") ? "right" : undefined })), flat),
            V.chart("bar", `${spec.label} per ${by[0]}`, flat.slice(0, 15).map((r) => String(r[by[0]] ?? "—")), [{ name: firstNumeric, values: flat.slice(0, 15).map((r) => Number(r[firstNumeric] || 0)) }], { format: ["amount", "total", "totalCost"].some((m) => firstNumeric.endsWith(m)) ? "rupiah" : "number" })] : [],
          sources: [{ type: "page", id: args.entity, label: spec.label, href: spec.href({}) }],
        };
      }
      if (Object.keys(aggSpec).length) {
        const r = await delegate.aggregate({ where, _count: { _all: true }, ...aggSpec });
        const out = { count: r._count._all };
        for (const [k, fields] of Object.entries(aggSpec)) for (const f of Object.keys(fields)) out[`${k.slice(1)}_${f}`] = r[k]?.[f] instanceof Date ? jakartaDay(r[k][f]) : r[k]?.[f] ?? null;
        return { data: { entity: args.entity, mode: "aggregate", result: out }, sources: [{ type: "page", id: args.entity, label: spec.label, href: spec.href({}) }] };
      }
      const fields = (args.select?.length ? args.select : Object.keys(spec.fields).slice(0, 8)).map((f) => check(f));
      const orderBy = args.orderBy ? { [check(args.orderBy.field)]: args.orderBy.direction || "desc" } : undefined;
      const [count, rows] = await Promise.all([delegate.count({ where }), delegate.findMany({ where, select: { id: true, ...Object.fromEntries(fields.map((f) => [f, true])) }, orderBy, take: limit })]);
      const clean = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? jakartaDay(v) : typeof v === "string" ? v.slice(0, 160) : v])));
      return {
        data: { entity: args.entity, mode: "list", totalMatching: count, shown: clean.length, rows: clean },
        visuals: clean.length ? [V.table(spec.label, fields.map((f) => ({ key: f, label: f, format: spec.fields[f] === "number" ? (["amount", "total", "totalCost"].includes(f) ? "rupiah" : "number") : spec.fields[f] === "date" ? "date" : "text" })), clean.map((r) => ({ ...r, _href: spec.href(r) })))] : [],
        sources: clean.slice(0, 8).map((r) => ({ type: args.entity, id: r.id, label: r.orderNo || r.tripNo || r.number || r.plateNumber || r.name || r.id.slice(-6), href: spec.href(r) })),
      };
    },
  },
];

module.exports = { definitions, ENTITIES, buildWhere, OPS };
