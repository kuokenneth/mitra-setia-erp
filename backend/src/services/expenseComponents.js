const { Prisma } = require("@prisma/client");
const { SYSTEM_ACCOUNTS, cashCode } = require("./accounting");
const labels = {
  advance: "Panjar",
  allowance: "Uang jalan",
  remainder: "Sisa uang jalan",
  deposit: "Panjar borongan",
  settlement: "Sisa borongan",
  contract: "Borongan",
  salary: "Gaji sopir",
  other: "Lainnya",
};
const contractTypes = ["deposit", "settlement", "contract"];
const tripSelect = {
  id: true,
  tripNo: true,
  truckId: true,
  driverUserId: true,
  payKind: true,
  contractAmount: true,
  salaryExpenseId: true,
  status: true,
  completedAt: true,
  dispatchedAt: true,
  plannedDepartAt: true,
  createdAt: true,
  fromText: true,
  toText: true,
  purpose: true,
  driverNameSnap: true,
  driverUser: { select: { name: true } },
  order: { select: { fromText: true, toText: true, orderNo: true } },
};
function check(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 400 });
}
function tripInfo(t) {
  return {
    id: t.id,
    number: t.tripNo || t.order?.orderNo || t.id,
    route: [t.fromText || t.order?.fromText, t.toText || t.order?.toText].filter(Boolean).join(" → ") || t.purpose,
    driver: t.driverUser?.name || t.driverNameSnap,
    driverId: t.driverUserId,
    date: (t.dispatchedAt || t.plannedDepartAt || t.completedAt || t.createdAt).toISOString(),
    kind: t.payKind,
    agreement: t.contractAmount,
    status: t.status,
    claimed: !!t.salaryExpenseId,
  };
}
function pairTrips(trips) {
  const open = new Map(),
    pairs = [];
  for (const t of [...trips].sort((a, b) => a.date.localeCompare(b.date))) {
    if (t.status !== "COMPLETED" || t.claimed || !t.driverId) continue;
    if (t.kind === "OUT") {
      if (!open.has(t.driverId)) open.set(t.driverId, []);
      open.get(t.driverId).push(t);
    }
    if (t.kind === "BACK" && open.get(t.driverId)?.length) pairs.push([open.get(t.driverId).shift(), t]);
  }
  return pairs;
}
async function balance(tx, employeeId) {
  const debt = await tx.expense.aggregate({
    where: { employeeId, category: "EMPLOYEE_RECEIVABLE", status: { in: ["PAID", "APPROVED"] } },
    _sum: { amount: true },
  });
  const paid = await tx.employeeReceivablePayment.aggregate({ where: { employeeId }, _sum: { amount: true } });
  return Math.max(0, (debt._sum.amount || 0) - (paid._sum.amount || 0));
}
const truckWhere = (truckId) => ({ OR: [{ truckId }, { trip: { is: { truckId } } }] });
async function history(tx, truckId) {
  const truck = await tx.truck.findUnique({ where: { id: truckId }, select: { plateNumber: true } });
  check(truck, "Mobil tidak ditemukan");
  const trips = (await tx.trip.findMany({ where: { truckId, status: { not: "CANCELLED" } }, select: tripSelect }))
    .map(tripInfo)
    .sort((a, b) => a.date.localeCompare(b.date));
  const costs = await tx.expense.findMany({
    where: { ...truckWhere(truckId), components: { not: Prisma.DbNull } },
    select: { components: true, status: true },
  });
  const map = new Map(trips.map((t) => [t.id, t]));
  for (const x of costs)
    for (const c of x.components) {
      const t = map.get(c.contractId);
      if (t && ["SUBMITTED", "PAID", "APPROVED"].includes(x.status)) {
        const key = x.status === "SUBMITTED" ? "reserved" : "paid";
        t[key] = (t[key] || 0) + c.amount;
      }
    }
  const pairs = pairTrips(trips);
  const balances = {};
  for (const id of new Set(pairs.map(([t]) => t.driverId))) balances[id] = await balance(tx, id);
  return { truck, trips, pairs, balances };
}
async function prepare(tx, truckId, raw, total) {
  check(truckId && Array.isArray(raw) && raw.length && raw.length <= 30, "Pilih mobil dan rincian yang valid");
  const { trips, pairs, balances } = await history(tx, truckId);
  const parts = [];
  for (const input of raw) {
    const { type, amount, cut = 0 } = input || {};
    check(
      Object.hasOwn(labels, type) && Number.isSafeInteger(amount) && amount > 0 && amount <= 2147483647,
      "Nominal rincian tidak valid",
    );
    const part = { type, amount, label: labels[type] };
    if (type === "salary") {
      const pair = pairs.find(([a, b]) => a.id === input.out && b.id === input.back);
      check(pair && !parts.some((p) => p.type === "salary"), "Pilih satu pasangan trip lengkap yang belum digaji");
      check(
        Number.isInteger(cut) && cut >= 0 && cut <= amount && cut <= balances[pair[0].driverId],
        "Potongan melebihi gaji atau saldo piutang",
      );
      Object.assign(part, { pair, cut });
    }
    if (contractTypes.includes(type)) {
      const trip = trips.find((t) => t.id === input.contractId && t.kind === "CONTRACT");
      check(trip, "Pilih perjalanan borongan");
      trip.reserved = (trip.reserved || 0) + amount;
      check(
        !trip.agreement || trip.reserved + (trip.paid || 0) <= trip.agreement,
        "Pembayaran termasuk pengajuan melebihi kesepakatan borongan",
      );
      Object.assign(part, { contractId: trip.id, number: trip.number, route: trip.route });
    }
    parts.push(part);
  }
  check(
    parts.reduce((n, c) => n + c.amount - (c.cut || 0), 0) === total,
    "Total rincian setelah potongan berbeda dari jumlah transfer",
  );
  return parts;
}
async function claim(tx, expense) {
  const salary = expense.components?.find((p) => p.type === "salary");
  if (!salary) return;
  const result = await tx.trip.updateMany({
    where: { id: { in: salary.pair.map((t) => t.id) }, salaryExpenseId: null },
    data: { salaryExpenseId: expense.id },
  });
  check(result.count === 2, "Trip sudah digunakan untuk gaji");
}
async function paymentLines(tx, expense, debitCode, userId) {
  const salary = expense.components?.find((p) => p.type === "salary");
  const cut = salary?.cut || 0;
  if (salary) {
    const current = await tx.trip.findMany({ where: { salaryExpenseId: expense.id }, select: tripSelect });
    check(
      salary.pair.every((t) =>
        current.some(
          (v) =>
            v.id === t.id &&
            v.status === "COMPLETED" &&
            v.driverUserId === t.driverId &&
            v.payKind === t.kind &&
            v.truckId === expense.truckId,
        ),
      ),
      "Data trip gaji telah berubah. Periksa kembali.",
    );
  }
  if (cut) {
    const employeeId = salary.pair[0].driverId;
    check(cut <= (await balance(tx, employeeId)), "Saldo piutang berubah. Periksa kembali potongan.");
    await tx.employeeReceivablePayment.create({
      data: {
        employeeId,
        amount: cut,
        method: "OTHER",
        number: "GAJI-" + expense.id,
        reference: expense.id,
        notes: "Potongan gaji nonkas",
        receivedAt: expense.expenseDate,
        createdById: userId,
      },
    });
  }
  return [
    { code: debitCode, debit: expense.amount + cut },
    ...(expense.amount ? [{ code: cashCode(expense.paymentMethod), credit: expense.amount }] : []),
    ...(cut ? [{ code: SYSTEM_ACCOUNTS.AR, credit: cut }] : []),
  ];
}
module.exports = { check, history, prepare, claim, paymentLines, pairTrips, truckWhere };
