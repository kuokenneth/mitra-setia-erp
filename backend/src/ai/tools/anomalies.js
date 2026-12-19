// "Perlu dicek" list: patterns worth a human look. These are signals, not
// accusations — every item carries the comparison that triggered it.
const { z } = require("zod");
const { resolveTruck, unresolved } = require("../resolve");
const { resolvePeriod, jakartaDay, addDays, startOfDay } = require("../time");
const { rupiah, expenseLabel, EXPENSE_STATUS } = require("../format");
const { loadExpenses } = require("../expenseRules");
const { expenseLines } = require("../../services/expenseBreakdown");
const { periodJson, period } = require("./orders");
const V = require("../visuals");

const CHECKS = ["duplicates", "fuelPerTrip", "largeExpenses"];
const ADVANCE = new Set(["PANJAR", "FUEL_LOAN", "LOADING_LOAN"]);
const counted = (l) => l.status !== "REJECTED";

function median(values) {
  const s = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const routeKey = (o) => {
  const from = String(o?.fromText || "").trim().toLowerCase().replace(/\s+/g, " ");
  const to = String(o?.toText || "").trim().toLowerCase().replace(/\s+/g, " ");
  return from && to ? `${from} → ${to}` : null;
};
const dayDiff = (a, b) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 86400000;

/** Same category, same amount, same truck/trip, within 3 days of each other. */
function findDuplicates(lines) {
  const groups = new Map();
  for (const l of lines) {
    if (!counted(l) || l.amount < 50000) continue;
    const key = `${l.category}|${l.amount}|${l.truck?.id || l.truckId || "-"}|${l.tripId || "-"}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(l);
  }
  const out = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => new Date(a.expenseDate) - new Date(b.expenseDate));
    for (let i = 1; i < list.length; i += 1) {
      const a = list[i - 1]; const b = list[i];
      if (a.id === b.id || dayDiff(a.expenseDate, b.expenseDate) > 3) continue;
      out.push({ a, b });
    }
  }
  return out;
}

async function fuelPerTrip(db, scopeAnd, range) {
  // Baseline: 90 days before the period plus the period itself, so a route's
  // normal fuel cost is known even when the period is short.
  const base = { gte: startOfDay(addDays(range.from, -90)), lt: range.lt };
  const { rows } = await loadExpenses(db, { AND: [{ expenseDate: base }, { tripId: { not: null } }, ...scopeAnd] }, { take: 30000 });
  const perTrip = new Map();
  for (const r of rows) for (const l of expenseLines(r)) {
    if (l.category !== "FUEL" || !["PAID", "APPROVED"].includes(l.status)) continue;
    perTrip.set(r.tripId, (perTrip.get(r.tripId) || 0) + Number(l.amount));
  }
  if (!perTrip.size) return { items: [], routesCompared: 0 };
  const trips = await db.trip.findMany({
    where: { id: { in: [...perTrip.keys()] }, status: { not: "CANCELLED" } },
    select: { id: true, tripNo: true, status: true, plannedDepartAt: true, completedAt: true, createdAt: true, truck: { select: { id: true, plateNumber: true } }, order: { select: { fromText: true, toText: true } } },
    take: 20000,
  });
  const byRoute = new Map();
  for (const t of trips) {
    const key = routeKey(t.order);
    if (!key) continue;
    if (!byRoute.has(key)) byRoute.set(key, []);
    byRoute.get(key).push({ trip: t, fuel: perTrip.get(t.id) });
  }
  const items = [];
  let routesCompared = 0;
  for (const [route, list] of byRoute) {
    if (list.length < 3) continue;
    routesCompared += 1;
    const med = median(list.map((x) => x.fuel));
    for (const x of list) {
      const when = x.trip.plannedDepartAt || x.trip.completedAt || x.trip.createdAt;
      if (when < range.gte || when >= range.lt) continue;
      if (x.fuel >= med * 1.35 && x.fuel - med >= 300000) items.push({ ...x, route, median: med, tripsOnRoute: list.length });
    }
  }
  return { items: items.sort((a, b) => (b.fuel - b.median) - (a.fuel - a.median)), routesCompared };
}

/** A line at least 3x the median of its category (min. 5 samples, min. Rp1 jt). */
function largeExpenses(lines) {
  const byCat = new Map();
  for (const l of lines) {
    if (!counted(l) || ADVANCE.has(l.category)) continue;
    if (!byCat.has(l.category)) byCat.set(l.category, []);
    byCat.get(l.category).push(l);
  }
  const out = [];
  for (const [cat, list] of byCat) {
    if (list.length < 5) continue;
    const med = median(list.map((l) => Number(l.amount)));
    for (const l of list) if (l.amount >= med * 3 && l.amount >= 1000000) out.push({ line: l, category: cat, median: med, samples: list.length });
  }
  return out.sort((a, b) => b.line.amount / b.median - a.line.amount / a.median);
}

const definitions = [
  {
    name: "findAnomalies",
    description: "Daftar 'perlu dicek' untuk periode (default 30 hari terakhir): (1) pengeluaran yang kemungkinan tercatat dua kali (kategori, nominal, mobil/trip sama dalam 3 hari), (2) biaya solar per trip yang jauh di atas biasanya untuk rute yang sama, (3) pengeluaran yang jauh lebih besar dari biasanya untuk kategorinya. Gunakan untuk 'ada yang aneh?', 'cek kejanggalan pengeluaran', 'solar mana yang boros', 'ada nota dobel?'. Hasil adalah sinyal untuk dicek, bukan bukti kecurangan.",
    parameters: { type: "object", additionalProperties: false, properties: {
      period: periodJson, truck: { type: "string" },
      checks: { type: "array", items: { type: "string", enum: CHECKS }, description: "Default semua" },
    } },
    schema: z.object({ period, truck: z.string().max(60).optional(), checks: z.array(z.enum(CHECKS)).max(3).optional() }),
    async handler({ db, now }, args) {
      const today = jakartaDay(now || new Date());
      const range = args.period && (args.period.month || args.period.from || args.period.to)
        ? resolvePeriod(args.period, { now })
        : resolvePeriod({ from: addDays(today, -29), to: today }, { now });
      const checks = new Set(args.checks?.length ? args.checks : CHECKS);
      const scopeAnd = [];
      const entities = [];
      if (args.truck) {
        const r = await resolveTruck(db, args.truck);
        if (r.status !== "found") return { data: unresolved("mobil", args.truck, r) };
        scopeAnd.push({ OR: [{ truckId: r.record.id }, { truckId: null, trip: { truckId: r.record.id } }] });
        entities.push({ type: "truck", id: r.record.id, label: r.record.plateNumber });
      }
      let lines = [];
      let truncated = false;
      if (checks.has("duplicates") || checks.has("largeExpenses")) {
        const res = await loadExpenses(db, { AND: [{ expenseDate: { gte: range.gte, lt: range.lt } }, ...scopeAnd] }, { take: 30000 });
        truncated = res.truncated;
        lines = res.rows.flatMap((r) => expenseLines(r).map((l) => ({ ...l, truck: r.truck, trip: r.trip })));
      }
      const label = (l) => ({ id: l.id, date: jakartaDay(l.expenseDate), amount: Number(l.amount), category: expenseLabel(l.category), status: EXPENSE_STATUS[l.status] || l.status, plate: l.truck?.plateNumber || null, trip: l.trip?.tripNo || null, reason: l.reason ? String(l.reason).slice(0, 100) : null });

      const dups = checks.has("duplicates") ? findDuplicates(lines).slice(0, 15) : [];
      const fuel = checks.has("fuelPerTrip") ? await fuelPerTrip(db, scopeAnd, range) : { items: [], routesCompared: 0 };
      const large = checks.has("largeExpenses") ? largeExpenses(lines).slice(0, 10) : [];

      const rows = [
        ...dups.map(({ a, b }) => ({ type: "Kemungkinan dobel", date: jakartaDay(b.expenseDate), amount: Number(b.amount), plate: b.truck?.plateNumber || null, detail: `${expenseLabel(b.category)} ${rupiah(b.amount)} tercatat ${jakartaDay(a.expenseDate)} dan ${jakartaDay(b.expenseDate)}${b.trip?.tripNo ? ` (trip ${b.trip.tripNo})` : ""}` })),
        ...fuel.items.slice(0, 10).map((x) => ({ type: "Solar per trip tinggi", date: jakartaDay(x.trip.plannedDepartAt || x.trip.completedAt || x.trip.createdAt), amount: x.fuel, plate: x.trip.truck?.plateNumber || null, detail: `Trip ${x.trip.tripNo || "-"} rute ${x.route}: ${rupiah(x.fuel)} vs biasanya ${rupiah(x.median)} (+${Math.round((x.fuel / x.median - 1) * 100)}%, dari ${x.tripsOnRoute} trip)`, _href: `/trips/${x.trip.id}` })),
        ...large.map((x) => ({ type: "Nominal tidak biasa", date: jakartaDay(x.line.expenseDate), amount: Number(x.line.amount), plate: x.line.truck?.plateNumber || null, detail: `${expenseLabel(x.category)} ${rupiah(x.line.amount)} ≈ ${Math.round(x.line.amount / x.median)}× biasanya (${rupiah(x.median)})${x.line.reason ? ` — ${String(x.line.reason).slice(0, 60)}` : ""}` })),
      ];
      return {
        data: {
          period: range.label,
          checksRun: [...checks],
          counts: { possibleDuplicates: dups.length, fuelPerTripHigh: fuel.items.length, unusualAmounts: large.length },
          possibleDuplicates: dups.map(({ a, b }) => ({ first: label(a), second: label(b) })),
          fuelPerTripHigh: fuel.items.slice(0, 10).map((x) => ({ tripId: x.trip.id, tripNo: x.trip.tripNo, plate: x.trip.truck?.plateNumber || null, route: x.route, fuel: x.fuel, routeMedian: x.median, tripsOnRoute: x.tripsOnRoute, percentAbove: Math.round((x.fuel / x.median - 1) * 100) })),
          routesCompared: fuel.routesCompared,
          unusualAmounts: large.map((x) => ({ ...label(x.line), categoryMedian: x.median, timesMedian: Math.round((x.line.amount / x.median) * 10) / 10, samples: x.samples })),
          truncated,
          rules: "Dobel: kategori+nominal+mobil/trip sama dalam ≤3 hari. Solar tinggi: ≥35% dan ≥Rp300.000 di atas median rute (min. 3 trip, data 90 hari sebelumnya ikut jadi pembanding). Nominal tidak biasa: ≥3× median kategori dan ≥Rp1.000.000 (min. 5 transaksi). Pengeluaran ditolak dan panjar tidak dihitung.",
          note: rows.length ? "Ini sinyal untuk dicek, bukan bukti. Sebutkan alasan tiap temuan dan sarankan pengecekan nota/konfirmasi; jangan menuduh." : "Tidak ada kejanggalan menurut aturan di atas pada periode ini.",
        },
        visuals: rows.length ? [V.table(`Perlu dicek — ${range.label}`, [
          { key: "type", label: "Jenis", format: "text" }, { key: "date", label: "Tanggal", format: "date" },
          { key: "plate", label: "Mobil", format: "text" }, { key: "amount", label: "Nominal", format: "rupiah", align: "right" },
          { key: "detail", label: "Alasan", format: "text" },
        ], rows)] : [V.cards(`Pemeriksaan ${range.label}`, [
          { label: "Kemungkinan dobel", value: 0, format: "number", tone: "success" },
          { label: "Solar per trip tinggi", value: 0, format: "number", tone: "success" },
          { label: "Nominal tidak biasa", value: 0, format: "number", tone: "success" },
        ])],
        sources: [{ type: "page", id: "expenses", label: "Pengeluaran", href: "/expenses" }],
        entities,
      };
    },
  },
];

module.exports = { definitions, median, findDuplicates, largeExpenses };
