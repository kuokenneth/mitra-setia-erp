const { test } = require("node:test");
const assert = require("node:assert/strict");
const { pairTrips, prepare, paymentLines } = require("../src/services/expenseComponents");
const { reviewHtml } = require("../src/services/expenseReview");
const trips = ["OUT", "CONTRACT", "BACK"].map((payKind, i) => ({
  id: String(i),
  payKind,
  truckId: "truck",
  driverUserId: "driver",
  status: "COMPLETED",
  createdAt: new Date(Date.UTC(2026, 10, 30 + i)),
  contractAmount: i === 1 ? 6000000 : null,
  tripNo: "TR-" + i,
  fromText: i ? "Natal" : "Medan",
  toText: i ? "Dumai" : "Natal",
}));
const db = {
  truck: { findUnique: async () => ({ plateNumber: "BK" }) },
  trip: { findMany: async () => trips },
  expense: { findMany: async () => [], aggregate: async () => ({ _sum: { amount: 1000000 } }) },
  employeeReceivablePayment: { aggregate: async () => ({ _sum: { amount: 0 } }) },
};
test("Pasangan melewati borongan dan pergantian bulan, tanpa sopir lain atau trip terpakai", () => {
  const [a, c, b] = trips.map((t) => ({
    kind: t.payKind,
    status: t.status,
    date: t.createdAt.toISOString(),
    driverId: "A",
  }));
  assert.deepEqual(pairTrips([b, c, a]), [[a, b]]);
  assert.deepEqual(pairTrips([a, { ...b, driverId: "B" }]), []);
  assert.deepEqual(pairTrips([{ ...a, claimed: true }, b]), []);
  assert.deepEqual(pairTrips([a, { ...b, status: "ARRIVED" }]), []);
});
test("Satu transfer gabungan, satu pengurangan piutang nonkas, jurnal seimbang", async () => {
  const input = [
    { type: "advance", amount: 2000000 },
    { type: "salary", amount: 2000000, out: "0", back: "2", cut: 500000 },
  ];
  const components = await prepare(db, "truck", input, 3500000);
  const payments = [];
  const tx = {
    ...db,
    employeeReceivablePayment: {
      ...db.employeeReceivablePayment,
      create: async ({ data }) => payments.push(data),
    },
  };
  const lines = await paymentLines(
    tx,
    { components, id: "e", truckId: "truck", amount: 3500000, paymentMethod: "BANK_TRANSFER" },
    "5001",
    "owner",
  );
  assert.deepEqual(lines, [
    { code: "5001", debit: 4000000 },
    { code: "1002", credit: 3500000 },
    { code: "1101", credit: 500000 },
  ]);
  assert.equal(payments[0].employeeId, "driver");
  assert.equal(payments[0].amount, 500000);
  await assert.rejects(prepare(db, "truck", input, 4000000), /berbeda/);
  await assert.rejects(prepare(db, "truck", [{ ...input[1], cut: 1500000 }], 500000), /saldo/);
  await assert.rejects(prepare(db, "truck", [{ ...input[1], back: "1" }], 1500000), /pasangan/);
});
test("Cegah pelunasan melebihi borongan termasuk pengajuan", async () => {
  const input = [
    { type: "deposit", amount: 4000000, contractId: "1" },
    { type: "settlement", amount: 2000001, contractId: "1" },
  ];
  await assert.rejects(prepare(db, "truck", input, 6000001), /melebihi/);
});
test("Laporan memisahkan pengajuan dan mengamankan keterangan", () => {
  const items = ["APPROVED", "PAID", "SUBMITTED"].map((status, i) => ({
    status,
    amount: [1000, 2000, 4000][i],
    reason: "<test>",
    expenseDate: new Date(),
  }));
  const html = reviewHtml(items, { gte: new Date() }, null, { category: {}, status: {}, method: {} });
  assert.match(html, /3\.000/);
  assert.match(html, /4\.000/);
  assert.doesNotMatch(html, /7\.000|<test>/);
});
test("Potongan penuh tidak membuat mutasi kas dan saldo diperiksa ulang saat bukti masuk", async () => {
  const components = await prepare(
    db,
    "truck",
    [{ type: "salary", amount: 1000000, out: "0", back: "2", cut: 1000000 }],
    0,
  );
  const expense = { id: "e", truckId: "truck", components, amount: 0, paymentMethod: "CASH" };
  const tx = { ...db, employeeReceivablePayment: { ...db.employeeReceivablePayment, create: async () => {} } };
  assert.deepEqual(await paymentLines(tx, expense, "5001", "owner"), [
    { code: "5001", debit: 1000000 },
    { code: "1101", credit: 1000000 },
  ]);
  tx.employeeReceivablePayment.aggregate = async () => ({ _sum: { amount: 500000 } });
  await assert.rejects(paymentLines(tx, expense, "5001", "owner"), /Saldo piutang berubah/);
});
