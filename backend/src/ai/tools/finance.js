const { z } = require("zod");
const { resolveTruck, resolveByName, resolveItem, unresolved } = require("../resolve");
const { resolvePeriod, jakartaDay, currentMonth, shiftMonth, addDays } = require("../time");
const { round, pct, rupiah, expenseLabel, EXPENSE_STATUS, PAYMENT_METHOD } = require("../format");
const { expenseLines } = require("../../services/expenseBreakdown");
const { loadExpenses, classify, sum, byCategory, txn } = require("../expenseRules");
const { periodJson, period } = require("./orders");
const pa = require("../../services/priceAnalytics");
const V = require("../visuals");

const ACTIVE_INVOICE = ["SENT", "PARTIALLY_PAID", "PAID"];

async function scopeFilter(db, { truck, category, customer }) {
  const and = [];
  const entities = [];
  if (truck) {
    const r = await resolveTruck(db, truck);
    if (r.status !== "found") return { error: unresolved("mobil", truck, r) };
    // Same vehicle allocation as the Pengeluaran per Mobil report.
    and.push({ OR: [{ truckId: r.record.id }, { truckId: null, trip: { truckId: r.record.id } }] });
    entities.push({ type: "truck", id: r.record.id, label: r.record.plateNumber });
  }
  if (customer) {
    const r = await resolveByName(db, "customer", customer, { minScore: 40 });
    if (r.status === "ambiguous") return { error: unresolved("pelanggan", customer, r) };
    const name = { contains: customer, mode: "insensitive" };
    and.push({ OR: [{ clientName: name }, { trip: { order: r.status === "found" ? { customerId: r.record.id } : { customerName: name } } }] });
  }
  // Category is applied after splitting multi-category expenses (classify), so
  // a component inside a combined expense is still found.
  void category;
  return { and, entities };
}

function groupLines(lines, groupBy) {
  const map = new Map();
  const keyOf = {
    category: (l) => l.category,
    truck: (l) => l.truck?.plateNumber || "Tanpa mobil",
    month: (l) => jakartaDay(l.expenseDate).slice(0, 7),
    day: (l) => jakartaDay(l.expenseDate),
    paymentMethod: (l) => l.paymentMethod,
    status: (l) => EXPENSE_STATUS[l.status] || l.status,
  }[groupBy];
  for (const l of lines) {
    const k = keyOf(l);
    if (!map.has(k)) map.set(k, { key: k, total: 0, count: 0 });
    const g = map.get(k); g.total += l.amount; g.count += 1;
  }
  const rows = [...map.values()].map((g) => ({ ...g, label: groupBy === "category" ? expenseLabel(g.key) : g.key }));
  return groupBy === "month" || groupBy === "day" ? rows.sort((a, b) => a.key.localeCompare(b.key)) : rows.sort((a, b) => b.total - a.total);
}

async function periodExpenses(db, range, scope) {
  const { rows, truncated } = await loadExpenses(db, { AND: [{ expenseDate: { gte: range.gte, lt: range.lt } }, ...scope.and] }, { take: 30000 });
  // Trip-linked expenses without a truck take the trip's truck (report rule).
  const missing = [...new Set(rows.filter((r) => !r.truck && r.tripId).map((r) => r.tripId))];
  if (missing.length) {
    const trips = await db.trip.findMany({ where: { id: { in: missing } }, select: { id: true, truck: { select: { id: true, plateNumber: true } } } });
    const map = new Map(trips.map((t) => [t.id, t.truck]));
    for (const r of rows) if (!r.truck && r.tripId) r.truck = map.get(r.tripId) || null;
  }
  return { b: classify(rows), truncated };
}

const definitions = [
  {
    name: "findExpensesByAmount",
    description: "Cari transaksi pengeluaran berdasarkan NOMINAL (mis. 'pengeluaran tunai yang 5.2 jt', 'ada bayar 1.250.000?'). Nominal yang disebut pengguna dianggap PERKIRAAN: alat mengembalikan transaksi yang persis sama (jika ada) dan transaksi dengan nominal TERDEKAT beserta selisihnya, termasuk komponen di dalam pengeluaran gabungan. Default periode 12 bulan terakhir. Opsional: metode bayar (CASH=tunai, BANK_TRANSFER=transfer, GIRO, OTHER), mobil, kategori.",
    parameters: { type: "object", additionalProperties: false, required: ["amount"], properties: {
      amount: { type: "number", description: "Nominal dalam Rupiah, mis. 5200000 untuk '5.2 jt'" },
      paymentMethod: { type: "string", enum: ["CASH", "BANK_TRANSFER", "GIRO", "OTHER"] },
      period: periodJson, truck: { type: "string" }, category: { type: "string" },
    } },
    schema: z.object({ amount: z.number().positive().max(1e12), paymentMethod: z.enum(["CASH", "BANK_TRANSFER", "GIRO", "OTHER"]).optional(), period, truck: z.string().max(60).optional(), category: z.string().max(40).optional() }),
    async handler({ db, now }, args) {
      const today = jakartaDay(now || new Date());
      const range = args.period && (args.period.month || args.period.from || args.period.to)
        ? resolvePeriod(args.period, { now })
        : resolvePeriod({ from: addDays(today, -365), to: today }, { now });
      const scope = await scopeFilter(db, args);
      if (scope.error) return { data: scope.error };
      const where = { AND: [{ expenseDate: { gte: range.gte, lt: range.lt } }, ...(args.paymentMethod ? [{ paymentMethod: args.paymentMethod }] : []), ...scope.and] };
      const { rows, truncated } = await loadExpenses(db, where, { take: 30000 });
      const target = Math.round(args.amount);
      // Candidates: each whole expense, plus each component of a combined expense.
      const candidates = [];
      for (const r of rows) {
        const parts = expenseLines(r);
        if (!args.category || r.category === args.category) candidates.push({ row: r, amount: Number(r.amount), part: null });
        if (parts.length > 1) for (const p of parts) if (!args.category || p.category === args.category) candidates.push({ row: r, amount: Number(p.amount), part: p.category });
      }
      const ranked = candidates.map((c) => ({ ...c, diff: c.amount - target })).sort((a, b) => Math.abs(a.diff) - Math.abs(b.diff));
      const seen = new Set();
      const nearest = [];
      for (const c of ranked) {
        const key = `${c.row.id}:${c.part || ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        nearest.push(c);
        if (nearest.length >= 10) break;
      }
      const shape = (c) => ({
        id: c.row.id, date: jakartaDay(c.row.expenseDate), amount: c.amount, difference: c.diff,
        differencePercent: Math.round((c.diff / target) * 1000) / 10,
        match: c.diff === 0 ? "exact" : Math.abs(c.diff) / target <= 0.05 ? "close" : "near",
        category: expenseLabel(c.part || c.row.category), componentOf: c.part ? { total: Number(c.row.amount), category: expenseLabel(c.row.category) } : null,
        paymentMethod: PAYMENT_METHOD[c.row.paymentMethod] || c.row.paymentMethod, status: EXPENSE_STATUS[c.row.status] || c.row.status,
        reason: c.row.reason ? String(c.row.reason).slice(0, 120) : null, plate: c.row.truck?.plateNumber || null, trip: c.row.trip?.tripNo || null,
      });
      const exact = nearest.filter((c) => c.diff === 0).map(shape);
      const list = nearest.map(shape);
      return {
        data: {
          query: { amount: target, paymentMethod: args.paymentMethod ? PAYMENT_METHOD[args.paymentMethod] : "semua", period: range.label, searched: rows.length },
          exactMatches: exact.length,
          nearest: list,
          truncated,
          note: exact.length ? undefined : "Tidak ada nominal yang persis sama. Tunjukkan kandidat terdekat (dengan selisihnya) dan tanyakan apakah salah satunya yang dimaksud — jangan menjawab 'tidak ada'.",
        },
        visuals: list.length ? [V.table(`Pengeluaran dengan nominal terdekat ke ${rupiah(target)}`, [
          { key: "date", label: "Tanggal", format: "date" }, { key: "amount", label: "Nominal", format: "rupiah", align: "right" },
          { key: "difference", label: "Selisih", format: "rupiah", align: "right" }, { key: "category", label: "Kategori", format: "text" },
          { key: "paymentMethod", label: "Metode", format: "text" }, { key: "status", label: "Status", format: "text" },
          { key: "plate", label: "Mobil", format: "text" }, { key: "reason", label: "Keterangan", format: "text" },
        ], list.map((r) => ({ ...r, _href: "/expenses" })))] : [],
        sources: [{ type: "page", id: "expenses", label: "Pengeluaran", href: "/expenses" }],
      };
    },
  },
  {
    name: "getExpenseSummary",
    description: "Ringkasan pengeluaran kas perusahaan untuk periode (harian/mingguan/bulanan/tahunan), opsional dibatasi mobil, kategori, atau pelanggan, dan dikelompokkan per kategori/mobil/bulan/hari/metode bayar/status. Memisahkan biaya final, panjar & pinjaman (uang muka), pengeluaran yang masih diajukan, dan pos non-operasional. Gunakan untuk 'pengeluaran bulan ini', 'biaya BBM tahun ini per bulan', 'kategori pengeluaran terbesar'.",
    parameters: { type: "object", additionalProperties: false, properties: {
      period: periodJson, groupBy: { type: "string", enum: ["category", "truck", "month", "day", "paymentMethod", "status"] },
      truck: { type: "string" }, category: { type: "string", description: "Kode kategori, mis. FUEL, TOLL_PARKING, PANJAR" }, customer: { type: "string" },
    } },
    schema: z.object({ period, groupBy: z.enum(["category", "truck", "month", "day", "paymentMethod", "status"]).optional(), truck: z.string().max(60).optional(), category: z.string().max(40).optional(), customer: z.string().max(100).optional() }),
    async handler({ db }, args) {
      const range = resolvePeriod(args.period || {});
      const scope = await scopeFilter(db, args);
      if (scope.error) return { data: scope.error };
      const { b, truncated } = await periodExpenses(db, range, scope);
      const groupBy = args.groupBy || "category";
      const filterCat = (lines) => (args.category ? lines.filter((l) => l.category === args.category) : lines);
      const costs = filterCat(b.costs);
      const advances = filterCat(b.advances);
      const groups = groupLines(costs, groupBy);
      const top = [...costs].sort((a, c) => c.amount - a.amount).slice(0, 8).map(txn);
      return {
        data: {
          period: range.label, groupBy, scope: { truck: args.truck || null, category: args.category ? expenseLabel(args.category) : null, customer: args.customer || null },
          finalCostsTotal: sum(costs), finalCostsCount: costs.length, advancesTotal: sum(advances), advancesCount: advances.length,
          submittedNotPaidTotal: sum(filterCat(b.submitted)), nonOperatingTotal: sum(b.excluded),
          groups: groups.slice(0, 40), largestTransactions: top, truncated,
          definitions: "Biaya final = Dibayar/Disetujui tanpa panjar. Panjar/pinjaman = uang muka supir. Diajukan = belum dibayar (tidak dihitung). Non-operasional = piutang karyawan & cicilan finance. Pembayaran ke pemasok (utang dagang) tidak termasuk di sini.",
        },
        visuals: [
          V.cards(`Pengeluaran · ${range.label}`, [
            { label: "Biaya final", value: sum(costs), format: "rupiah", hint: `${costs.length} transaksi` },
            { label: "Panjar & pinjaman", value: sum(advances), format: "rupiah", hint: "Uang muka" },
            { label: "Masih diajukan", value: sum(filterCat(b.submitted)), format: "rupiah" },
          ]),
          groupBy === "month" || groupBy === "day"
            ? V.chart("line", `Pengeluaran per ${groupBy === "month" ? "bulan" : "hari"}`, groups.map((g) => g.label), [{ name: "Biaya final", values: groups.map((g) => g.total) }])
            : V.chart("bar", `Pengeluaran per ${{ category: "kategori", truck: "mobil", paymentMethod: "metode bayar", status: "status" }[groupBy]}`, groups.slice(0, 12).map((g) => g.label), [{ name: "Biaya final", values: groups.slice(0, 12).map((g) => g.total) }]),
          V.table("Rincian", [{ key: "label", label: "Kelompok", format: "text" }, { key: "count", label: "Transaksi", format: "number", align: "right" }, { key: "total", label: "Jumlah", format: "rupiah", align: "right" }], groups),
        ],
        sources: [{ type: "page", id: "expenses", label: "Pengeluaran", href: "/expenses" }],
        entities: [...scope.entities, { type: "period", id: `${range.from}..${range.to}`, label: range.label }],
      };
    },
  },
  {
    name: "compareExpenses",
    description: "Bandingkan pengeluaran dua periode (mis. bulan ini vs bulan lalu, November vs Oktober), untuk seluruh perusahaan atau satu mobil/kategori/pelanggan. Memberi selisih total, kategori yang paling naik/turun, dan transaksi terbesar penyebab kenaikan. Gunakan juga untuk 'kenapa naik?'. Default: bulan ini vs bulan lalu.",
    parameters: { type: "object", additionalProperties: false, properties: {
      current: periodJson, previous: periodJson, truck: { type: "string" }, category: { type: "string" }, customer: { type: "string" },
    } },
    schema: z.object({ current: period, previous: period, truck: z.string().max(60).optional(), category: z.string().max(40).optional(), customer: z.string().max(100).optional() }),
    async handler({ db, now }, args) {
      const cur = resolvePeriod(args.current || { month: currentMonth(now) });
      const prev = resolvePeriod(args.previous || { month: shiftMonth(cur.from.slice(0, 7), -1) });
      const scope = await scopeFilter(db, args);
      if (scope.error) return { data: scope.error };
      const [a, b] = await Promise.all([periodExpenses(db, cur, scope), periodExpenses(db, prev, scope)]);
      const pick = (lines) => (args.category ? lines.filter((l) => l.category === args.category) : lines);
      const ca = pick(a.b.costs); const cb = pick(b.b.costs);
      const catA = new Map(byCategory(ca).map((c) => [c.category, c.total]));
      const catB = new Map(byCategory(cb).map((c) => [c.category, c.total]));
      const cats = [...new Set([...catA.keys(), ...catB.keys()])].map((c) => ({ category: c, label: expenseLabel(c), current: catA.get(c) || 0, previous: catB.get(c) || 0 }))
        .map((r) => ({ ...r, change: r.current - r.previous, changePercent: r.previous ? pct(((r.current - r.previous) / r.previous) * 100) : null })).sort((x, y) => Math.abs(y.change) - Math.abs(x.change));
      const totalA = sum(ca); const totalB = sum(cb);
      const rising = cats.filter((c) => c.change > 0).slice(0, 3).map((c) => c.category);
      const drivers = ca.filter((l) => rising.includes(l.category)).sort((x, y) => y.amount - x.amount).slice(0, 8).map(txn);
      return {
        data: {
          current: { period: cur.label, finalCosts: totalA, advances: sum(pick(a.b.advances)), count: ca.length },
          previous: { period: prev.label, finalCosts: totalB, advances: sum(pick(b.b.advances)), count: cb.length },
          change: totalA - totalB, changePercent: totalB ? pct(((totalA - totalB) / totalB) * 100) : null,
          byCategory: cats.slice(0, 20), largestTransactionsInRisingCategories: drivers,
          note: "Perbandingan memakai biaya final (Dibayar/Disetujui, tanpa panjar). Bandingkan periode dengan panjang hari yang sama bila memungkinkan; bulan berjalan belum lengkap.",
          currentPeriodIncomplete: cur.to >= jakartaDay(now) && cur.from <= jakartaDay(now),
        },
        visuals: [
          V.cards("Perbandingan pengeluaran", [
            { label: cur.label, value: totalA, format: "rupiah" }, { label: prev.label, value: totalB, format: "rupiah" },
            { label: "Selisih", value: totalA - totalB, format: "rupiah", tone: totalA > totalB ? "danger" : "good" },
            { label: "Perubahan", value: totalB ? pct(((totalA - totalB) / totalB) * 100) : null, format: "percent", tone: totalA > totalB ? "danger" : "good" },
          ]),
          V.chart("bar", "Per kategori", cats.slice(0, 10).map((c) => c.label), [{ name: prev.label, values: cats.slice(0, 10).map((c) => c.previous) }, { name: cur.label, values: cats.slice(0, 10).map((c) => c.current) }]),
          V.table("Selisih per kategori", [
            { key: "label", label: "Kategori", format: "text" }, { key: "previous", label: prev.label, format: "rupiah", align: "right" }, { key: "current", label: cur.label, format: "rupiah", align: "right" },
            { key: "change", label: "Selisih", format: "rupiah", align: "right" }, { key: "changePercent", label: "%", format: "percent", align: "right" },
          ], cats.slice(0, 20)),
        ],
        sources: [{ type: "page", id: "expenses", label: "Pengeluaran", href: "/expenses" }, ...(args.truck ? [{ type: "report", id: "vehicle-expenses", label: "Pengeluaran per Mobil", href: "/expenses/vehicle" }] : [])],
        entities: [...scope.entities, { type: "period", id: `${cur.from}..${cur.to}`, label: cur.label }],
      };
    },
  },
  {
    name: "getSupplierPayables",
    description: "Utang ke pemasok (tagihan pemasok belum lunas): sisa per tagihan & per pemasok, jatuh tempo, yang sudah lewat tempo, dan pembayaran yang menunggu persetujuan. Gunakan untuk 'total utang supplier', 'utang ke toko X', 'tagihan yang jatuh tempo minggu ini'.",
    parameters: { type: "object", additionalProperties: false, properties: { supplier: { type: "string" }, dueWithinDays: { type: "integer", minimum: 0, maximum: 365 } } },
    schema: z.object({ supplier: z.string().max(100).optional(), dueWithinDays: z.number().int().min(0).max(365).optional() }),
    async handler({ db, now }, args) {
      const where = { status: { notIn: ["VOID", "PAID"] } };
      if (args.supplier) {
        const r = await resolveByName(db, "supplier", args.supplier, { minScore: 40 });
        if (r.status !== "found") return { data: unresolved("pemasok", args.supplier, r) };
        where.supplierId = r.record.id;
      }
      const bills = await db.supplierBill.findMany({ where, select: { id: true, number: true, invoiceNumber: true, invoiceDate: true, dueDate: true, amount: true, status: true, supplier: { select: { id: true, name: true } }, payments: { select: { amount: true, status: true } } }, take: 3000 });
      const rows = bills.map((b) => {
        const paid = b.payments.filter((p) => p.status === "PAID").reduce((s, p) => s + p.amount, 0);
        const pending = b.payments.filter((p) => p.status === "WAITING_PAYMENT_APPROVAL").reduce((s, p) => s + p.amount, 0);
        const daysToDue = b.dueDate ? Math.ceil((new Date(b.dueDate) - now) / 86400000) : null;
        return { id: b.id, number: b.number, invoiceNumber: b.invoiceNumber, supplier: b.supplier.name, invoiceDate: jakartaDay(b.invoiceDate), dueDate: jakartaDay(b.dueDate), daysToDue, amount: b.amount, paid, outstanding: Math.max(0, b.amount - paid), pendingApproval: pending, overdue: daysToDue != null && daysToDue < 0 };
      }).filter((r) => r.outstanding > 0).filter((r) => args.dueWithinDays == null || (r.daysToDue != null && r.daysToDue <= args.dueWithinDays));
      const bySupplier = new Map();
      for (const r of rows) { const s = bySupplier.get(r.supplier) || { supplier: r.supplier, outstanding: 0, bills: 0, overdue: 0 }; s.outstanding += r.outstanding; s.bills += 1; if (r.overdue) s.overdue += r.outstanding; bySupplier.set(r.supplier, s); }
      const suppliers = [...bySupplier.values()].sort((a, b) => b.outstanding - a.outstanding);
      const total = rows.reduce((s, r) => s + r.outstanding, 0);
      return {
        data: { asOf: jakartaDay(now), totalOutstanding: total, overdueTotal: rows.filter((r) => r.overdue).reduce((s, r) => s + r.outstanding, 0), pendingApprovalTotal: rows.reduce((s, r) => s + r.pendingApproval, 0), billCount: rows.length, bySupplier: suppliers.slice(0, 25), bills: rows.sort((a, b) => (a.daysToDue ?? 9999) - (b.daysToDue ?? 9999)).slice(0, 25), definitions: "Sisa = nilai tagihan − pembayaran berstatus PAID. Pembayaran menunggu persetujuan belum mengurangi sisa. Tagihan VOID tidak dihitung. Barang yang diterima tapi belum ditagih pemasok tidak termasuk." },
        visuals: [V.cards("Utang pemasok", [{ label: "Total sisa utang", value: total, format: "rupiah", hint: `${rows.length} tagihan` }, { label: "Lewat jatuh tempo", value: rows.filter((r) => r.overdue).reduce((s, r) => s + r.outstanding, 0), format: "rupiah", tone: "danger" }, { label: "Menunggu persetujuan bayar", value: rows.reduce((s, r) => s + r.pendingApproval, 0), format: "rupiah" }]),
          V.table("Per pemasok", [{ key: "supplier", label: "Pemasok", format: "text" }, { key: "bills", label: "Tagihan", format: "number", align: "right" }, { key: "overdue", label: "Lewat tempo", format: "rupiah", align: "right" }, { key: "outstanding", label: "Sisa", format: "rupiah", align: "right" }], suppliers.slice(0, 25))],
        sources: [{ type: "page", id: "purchasing", label: "Pembelian · Tagihan", href: "/purchasing" }],
      };
    },
  },
  {
    name: "getCustomerReceivables",
    description: "Piutang pelanggan: invoice aktif yang belum lunas, sisa per pelanggan, lewat jatuh tempo. Gunakan untuk 'piutang PT X', 'invoice yang belum dibayar', 'total piutang'.",
    parameters: { type: "object", additionalProperties: false, properties: { customer: { type: "string" } } },
    schema: z.object({ customer: z.string().max(100).optional() }),
    async handler({ db, now }, args) {
      const where = { status: { notIn: ["VOID", "PAID", "DRAFT"] } };
      if (args.customer) {
        const r = await resolveByName(db, "customer", args.customer, { minScore: 40 });
        if (r.status === "ambiguous") return { data: unresolved("pelanggan", args.customer, r) };
        where.OR = [{ customerName: { contains: args.customer, mode: "insensitive" } }, ...(r.status === "found" ? [{ customerId: r.record.id }] : [])];
      }
      const invoices = await db.invoice.findMany({ where, select: { id: true, number: true, customerName: true, status: true, issuedAt: true, dueAt: true, total: true, payments: { select: { amount: true } } }, take: 3000 });
      const rows = invoices.map((i) => { const paid = i.payments.reduce((s, p) => s + p.amount, 0); const balance = Math.max(0, i.total - paid); return { id: i.id, number: i.number, customer: i.customerName, issuedAt: jakartaDay(i.issuedAt), dueAt: jakartaDay(i.dueAt), total: i.total, paid, balance, overdue: new Date(i.dueAt) < now }; }).filter((r) => r.balance > 0);
      const byCustomer = new Map();
      for (const r of rows) { const c = byCustomer.get(r.customer) || { customer: r.customer, balance: 0, overdue: 0, invoices: 0 }; c.balance += r.balance; c.invoices += 1; if (r.overdue) c.overdue += r.balance; byCustomer.set(r.customer, c); }
      const total = rows.reduce((s, r) => s + r.balance, 0);
      return {
        data: { asOf: jakartaDay(now), totalOutstanding: total, overdueTotal: rows.filter((r) => r.overdue).reduce((s, r) => s + r.balance, 0), invoiceCount: rows.length, byCustomer: [...byCustomer.values()].sort((a, b) => b.balance - a.balance).slice(0, 25), invoices: rows.sort((a, b) => a.dueAt.localeCompare(b.dueAt)).slice(0, 25), definitions: "Sisa = total invoice − pembayaran tercatat (termasuk potongan PPh23/klaim yang dicatat sebagai pembayaran). Invoice DRAFT/VOID/PAID tidak dihitung. Pekerjaan yang sudah selesai tapi belum ditagih tidak termasuk." },
        visuals: [V.cards("Piutang pelanggan", [{ label: "Total piutang", value: total, format: "rupiah", hint: `${rows.length} invoice` }, { label: "Lewat jatuh tempo", value: rows.filter((r) => r.overdue).reduce((s, r) => s + r.balance, 0), format: "rupiah", tone: "danger" }]),
          V.table("Per pelanggan", [{ key: "customer", label: "Pelanggan", format: "text" }, { key: "invoices", label: "Invoice", format: "number", align: "right" }, { key: "overdue", label: "Lewat tempo", format: "rupiah", align: "right" }, { key: "balance", label: "Sisa", format: "rupiah", align: "right" }], [...byCustomer.values()].sort((a, b) => b.balance - a.balance).slice(0, 25))],
        sources: [{ type: "page", id: "receivables", label: "Piutang", href: "/receivables" }],
      };
    },
  },
  {
    name: "getRevenueSummary",
    description: "Pendapatan periode: invoice yang diterbitkan (akrual, status terkirim/sebagian/lunas) per pelanggan, dan kas yang diterima dari pelanggan pada periode itu. Bukan laba. Gunakan untuk 'pendapatan bulan ini', 'omzet per pelanggan', 'uang masuk bulan lalu'.",
    parameters: { type: "object", additionalProperties: false, properties: { period: periodJson } },
    schema: z.object({ period }),
    async handler({ db }, args) {
      const range = resolvePeriod(args.period || {});
      const [invoices, payments] = await Promise.all([
        db.invoice.findMany({ where: { status: { in: ACTIVE_INVOICE }, issuedAt: { gte: range.gte, lt: range.lt } }, select: { id: true, number: true, customerName: true, total: true, status: true }, take: 5000 }),
        db.receivablePayment.aggregate({ where: { receivedAt: { gte: range.gte, lt: range.lt }, invoice: { status: { not: "VOID" } } }, _sum: { amount: true, pph23Amount: true, claimAmount: true, adminFee: true }, _count: { _all: true } }),
      ]);
      const byCustomer = new Map();
      for (const i of invoices) byCustomer.set(i.customerName, (byCustomer.get(i.customerName) || 0) + i.total);
      const invoiced = invoices.reduce((s, i) => s + i.total, 0);
      const received = payments._sum.amount || 0;
      return {
        data: { period: range.label, invoicedRevenue: invoiced, invoiceCount: invoices.length, paymentsRecorded: received, paymentCount: payments._count._all, pph23Withheld: payments._sum.pph23Amount || 0, claimDeductions: payments._sum.claimAmount || 0, adminFees: payments._sum.adminFee || 0, byCustomer: [...byCustomer].map(([customer, total]) => ({ customer, total })).sort((a, b) => b.total - a.total).slice(0, 20), definitions: "Pendapatan = total invoice aktif yang terbit di periode (akrual). Pembayaran = penerimaan tercatat di periode (bisa untuk invoice periode lain). Laba tidak sama dengan pendapatan; untuk laba armada lihat laporan Profit Armada." },
        visuals: [V.cards(`Pendapatan · ${range.label}`, [{ label: "Invoice terbit", value: invoiced, format: "rupiah", hint: `${invoices.length} invoice` }, { label: "Pembayaran diterima", value: received, format: "rupiah" }]),
          V.table("Per pelanggan", [{ key: "customer", label: "Pelanggan", format: "text" }, { key: "total", label: "Invoice", format: "rupiah", align: "right" }], [...byCustomer].map(([customer, total]) => ({ customer, total })).sort((a, b) => b.total - a.total).slice(0, 20))],
        sources: [{ type: "page", id: "receivables", label: "Piutang", href: "/receivables" }, { type: "report", id: "fleet-profitability", label: "Profit Armada", href: "/fleet-profitability" }],
        entities: [{ type: "period", id: `${range.from}..${range.to}`, label: range.label }],
      };
    },
  },
  {
    name: "getPurchaseOrders",
    description: "Purchase order (PO) sparepart: status, pemasok, barang, qty dipesan vs diterima. outstandingOnly=true untuk PO yang barangnya belum diterima penuh. Gunakan untuk 'PO yang belum datang', 'pesanan ke pemasok X'.",
    parameters: { type: "object", additionalProperties: false, properties: { supplier: { type: "string" }, outstandingOnly: { type: "boolean" }, item: { type: "string" }, period: periodJson, limit: { type: "integer", minimum: 1, maximum: 40 } } },
    schema: z.object({ supplier: z.string().max(100).optional(), outstandingOnly: z.boolean().optional(), item: z.string().max(100).optional(), period, limit: z.number().int().min(1).max(40).optional() }),
    async handler({ db }, args) {
      const and = [{ status: { not: "CANCELLED" } }];
      if (args.outstandingOnly) and.push({ status: { in: ["DRAFT", "APPROVED", "SENT_TO_SUPPLIER", "PARTIALLY_RECEIVED"] } });
      if (args.supplier) {
        const r = await resolveByName(db, "supplier", args.supplier, { minScore: 40 });
        if (r.status !== "found") return { data: unresolved("pemasok", args.supplier, r) };
        and.push({ supplierId: r.record.id });
      }
      if (args.item) {
        const r = await resolveItem(db, args.item);
        if (r.status !== "found") return { data: unresolved("barang", args.item, r) };
        and.push({ items: { some: { itemId: r.record.id } } });
      }
      if (args.period) { const range = resolvePeriod(args.period); and.push({ createdAt: { gte: range.gte, lt: range.lt } }); }
      const orders = await db.purchaseOrder.findMany({ where: { AND: and }, orderBy: { createdAt: "desc" }, take: args.limit || 20, select: { id: true, number: true, status: true, createdAt: true, estimatedArrival: true, supplier: { select: { name: true } }, items: { select: { qty: true, receivedQty: true, unitPrice: true, item: { select: { name: true, unit: true } } } } } });
      const rows = orders.map((o) => ({ id: o.id, number: o.number, status: o.status, supplier: o.supplier.name, createdAt: jakartaDay(o.createdAt), estimatedArrival: jakartaDay(o.estimatedArrival), value: Math.round(o.items.reduce((s, i) => s + i.qty * i.unitPrice, 0)), items: o.items.slice(0, 8).map((i) => ({ item: i.item.name, ordered: i.qty, received: i.receivedQty, outstanding: Math.max(0, i.qty - i.receivedQty), unit: i.item.unit })) }));
      return {
        data: { count: rows.length, orders: rows },
        visuals: [V.table("Purchase order", [{ key: "number", label: "PO", format: "text" }, { key: "supplier", label: "Pemasok", format: "text" }, { key: "status", label: "Status", format: "text" }, { key: "createdAt", label: "Tanggal", format: "date" }, { key: "value", label: "Nilai", format: "rupiah", align: "right" }], rows)],
        sources: [{ type: "page", id: "purchasing", label: "Pembelian", href: "/purchasing" }],
      };
    },
  },
  {
    name: "getSparePartPriceHistory",
    description: "Riwayat harga beli satu sparepart dari penerimaan barang: harga terakhir, terendah, tertinggi, rata-rata, perbandingan antar pemasok, dan transaksi terakhir. Memakai logika Analitik Harga Sparepart. Gunakan untuk 'harga oli X dari supplier mana paling murah', 'harga ban naik?'.",
    parameters: { type: "object", additionalProperties: false, required: ["item"], properties: { item: { type: "string" }, period: periodJson } },
    schema: z.object({ item: z.string().min(1).max(100), period }),
    async handler({ db }, args) {
      const r = await resolveItem(db, args.item);
      if (r.status !== "found") return { data: unresolved("barang", args.item, r) };
      const range = args.period ? resolvePeriod(args.period) : null;
      const [dataset, settings] = await Promise.all([pa.loadDataset(db, { itemId: r.record.id }), pa.loadSettings(db)]);
      let lines = dataset.byItem.get(r.record.id) || [];
      if (range) lines = lines.filter((l) => l.date >= range.gte && l.date < range.lt);
      if (!lines.length) return { data: { item: r.record.name, status: "no_data", message: "Belum ada pembelian tercatat untuk barang ini pada periode tersebut." } };
      const s = pa.summarize(lines);
      const comparison = pa.supplierComparison(lines, settings);
      const recent = lines.slice(-10).reverse().map((l) => ({ date: jakartaDay(l.date), supplier: l.supplierName, unitPrice: l.unitPrice, qty: l.qty, unit: l.unit, po: l.poNumber, change: l.change, priceStatus: l.priceStatus }));
      return {
        data: { item: r.record.name, sku: r.record.sku, period: range?.label || "Seluruh riwayat", transactions: s.count, averagePrice: s.averagePrice, latest: pa.slimLine(s.latest), lowest: pa.slimLine(s.lowest), highest: pa.slimLine(s.highest), suppliers: comparison.rows.map((x) => ({ supplier: x.supplierName, latestPrice: x.latestPrice, latestDate: jakartaDay(x.latestDate), lowestPrice: x.lowestPrice, averagePrice: x.averagePrice, transactions: x.transactionCount, isLowest: x.isLowest, differenceToLowestPct: x.differenceToLowestPct })), recent, note: "Harga satuan dari penerimaan barang (PO), memakai harga tagihan pemasok bila sudah ada. Harga beda satuan/pajak tidak dibandingkan langsung." },
        visuals: [V.chart("line", `Harga ${r.record.name}`, lines.slice(-30).map((l) => jakartaDay(l.date)), [{ name: "Harga satuan", values: lines.slice(-30).map((l) => l.unitPrice) }]),
          V.table("Per pemasok", [{ key: "supplier", label: "Pemasok", format: "text" }, { key: "latestPrice", label: "Harga terakhir", format: "rupiah", align: "right" }, { key: "lowestPrice", label: "Terendah", format: "rupiah", align: "right" }, { key: "transactions", label: "Transaksi", format: "number", align: "right" }], comparison.rows.map((x) => ({ supplier: x.supplierName, latestPrice: x.latestPrice, lowestPrice: x.lowestPrice, transactions: x.transactionCount })))],
        sources: [{ type: "report", id: "price-analytics", label: "Analitik Harga Sparepart", href: `/price-analytics?item=${r.record.id}` }],
        entities: [{ type: "item", id: r.record.id, label: r.record.name }],
      };
    },
  },
];

module.exports = { definitions };
