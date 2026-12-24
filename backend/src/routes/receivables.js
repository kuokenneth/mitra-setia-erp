const printOptions = require("../utils/invoicePrintOptions");
const { invoiceHandoverHtml } = require("../utils/invoiceHandover");
const { renderPdf } = require("../utils/renderPdf");
const { allocationActual } = require("../utils/orderProgress");
const { summarizeEmployeeReceivables } = require("../utils/employeeReceivables");
const { invoiceDate, receiptDate } = require("../utils/invoiceDate");
const express = require("express");
const ExcelJS = require("exceljs");
const { prisma } = require("../prisma");
const { authRequired } = require("../middleware/authRequired");
const { requireRole } = require("../middleware/requireRole");
const { SYSTEM_ACCOUNTS, cashCode, postJournal } = require("../services/accounting");
const { esc, num, money, date, documentHtml, sendPrintable } = require("../utils/printDocument");
const { nextDailyNumber } = require("../utils/documentNumber");
const { cashVoucherHtml, cashVoucherBatchHtml } = require("../utils/cashVoucher");
const { fitReceiptCopies, detailHeading, invoiceReceiptHtml, invoiceDetailSheet, invoiceReceiptStyles } = require("../utils/invoiceReceipt");

const router = express.Router();
// Keep the running server aligned with the generated Prisma relations.
const requireFinanceRole = requireRole("OWNER", "ADMIN", "STAFF");
router.use(authRequired, (req, res, next) =>
  req.user.receivablesDraftOnly ? next() : requireFinanceRole(req, res, next));

// A shared truck may still be delivering another DO after this allocation is confirmed.
const completedAllocationWhere = {
  OR: [
    { trip: { status: "COMPLETED" } },
    {
      trip: { status: { not: "CANCELLED" } },
      destinationCompletedAt: { not: null },
      actualWeightKg: { not: null },
    },
  ],
};

const invoiceInclude = {
  order: { select: { id: true, customerId: true, orderNo: true, deliveryOrderNo: true, spkNo: true, cargoName: true, customerName: true, customer: { select: { name: true, cargoLossTolerancePercent: true } }, qty: true, unit: true, fromText: true, toText: true, trips: { where: { status: "COMPLETED" }, include: { truck: true, dispatchLetter: true, arrivalProofs: { orderBy: { createdAt: "asc" } } } }, tripAllocations: { where: completedAllocationWhere, include: { trip: { include: { _count: { select: { orderAllocations: true } }, truck: true, dispatchLetter: true, arrivalProofs: { orderBy: { createdAt: "asc" } } } } } }, materialInvoices: { select: { billingCustomerName: true, lines: { select: { totalAmount: true } } } } } },
  customer: true,
  singleTrip: { include: { truck: true, dispatchLetter: true, arrivalProofs: { orderBy: { createdAt: "asc" } } } },
  singleTripLines: {
    include: {
      trip: {
        include: {
          truck: true,
          dispatchLetter: true,
          arrivalProofs: { orderBy: { createdAt: "asc" } },
        },
      },
    },
    orderBy: { trip: { completedAt: "asc" } },
  },
  materialInvoices: { include: { trip: { include: { truck: true, dispatchLetter: true } }, destinationLocation: true, lines: { include: { stockAllocations: { include: { receipt: { include: { customer: true, location: true } } } } } } } },
  manualLines: { include: { truck: { select: { id: true, plateNumber: true, brand: true, model: true } } }, orderBy: { position: "asc" } },
  createdBy: { select: { name: true } },
  payments: { include: { createdBy: { select: { name: true } } }, orderBy: { receivedAt: "desc" } },
};

router.post("/manual-invoices", saveManualInvoice);
router.patch("/manual-invoices/:id/draft", saveManualInvoice);
async function saveManualInvoice(req, res) {
  const draftId = req.params?.id;
  if (draftId && !req.user.receivablesDraftOnly) return res.status(403).json({ error: "Akses dibatasi" });
  try {
    const { customerId, dueAt, type, title, fromText, toText, reference, deliveryOrderNo, spkNo, receipt, notes, lines = [] } = req.body;
    if (!["FERTILIZER", "CANGKANG", "MATERIAL"].includes(type)) throw new Error("Jenis tagihan manual tidak valid");
    const customer = await prisma.customer.findUnique({ where: { id: String(customerId || "") } });
    if (!customer) throw new Error("Pilih customer dari Master Customer");
    const issuedAt = invoiceDate(req.body.issuedAt);
    const dueDate = new Date(dueAt);
    if (Number.isNaN(dueDate.getTime())) throw new Error("Tanggal jatuh tempo tidak valid");
    if (!Array.isArray(lines) || !lines.length) throw new Error("Tambahkan minimal satu baris tagihan");
    const selectedTruckIds = lines.map(row => String(row.truckId || "")).filter(Boolean);
    if (selectedTruckIds.length !== lines.length) throw new Error("Pilih armada untuk setiap baris tagihan");
    const truckIds = [...new Set(selectedTruckIds)];
    const trucks = await prisma.truck.findMany({ where: { id: { in: truckIds } }, select: { id: true, plateNumber: true } });
    const truckById = new Map(trucks.map(truck => [truck.id, truck]));
    if (trucks.length !== truckIds.length) throw new Error("Ada armada yang tidak ditemukan di Master Armada");
    const prepared = lines.map((row, position) => {
      const quantity = Number(type === "MATERIAL" ? row.qty : row.billableKg ?? row.receivedKg ?? row.sentKg);
      const rate = Math.round(Number(row.rate || 0));
      const lineAmount = Math.round(Number(row.amount ?? quantity * rate));
      if (!Number.isFinite(quantity) || quantity < 0 || !Number.isFinite(rate) || rate < 0 || !Number.isFinite(lineAmount) || lineAmount < 0) throw new Error(`Baris ${position + 1} memiliki jumlah atau harga tidak valid`);
      if (!String(row.cargoName || "").trim()) throw new Error(`Nama barang baris ${position + 1} wajib diisi`);
      const truck = truckById.get(String(row.truckId));
      return { position, truckId: truck.id, data: { ...row, plateNumber: truck.plateNumber }, quantity, unit: type === "MATERIAL" ? String(row.unit || "").trim() || null : "KG", rate, amount: lineAmount };
    });
    const subtotal = prepared.reduce((sum, row) => sum + row.amount, 0);
    const taxRate = req.body.taxRate === "" || req.body.taxRate === null || req.body.taxRate === undefined ? 0 : Number(req.body.taxRate);
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) throw new Error("Pajak harus antara 0 sampai 100 persen");
    const tax = Math.round(subtotal * taxRate / 100);
    const pph23Rate = Number(req.body.pph23Rate ?? 2);
    if (!Number.isFinite(pph23Rate) || pph23Rate < 0 || pph23Rate > 100) throw new Error("PPH23 harus antara 0 sampai 100 persen");
    const discount = Math.round(subtotal * pph23Rate / 100);
    const claim = 0;
    // PPh 23 is withholding settled by the customer, not a reduction of the
    // customer's gross obligation. Keep it in `discount` for the net-transfer
    // breakdown, while `total` and the receivable balance stay gross.
    const total = subtotal - tax;
    if (total <= 0) throw new Error("Total tagihan harus lebih dari nol");
    const invoiceId = await prisma.$transaction(async tx => {
      const values = { customerId: customer.id, customerName: customer.name, customerPhone: customer.phone || null, billingAddress: customer.address || null, issuedAt, dueAt: dueDate, subtotal, contractSubtotal: subtotal, materialSubtotal: type === "MATERIAL" ? subtotal : 0, tax, discount, total, notes: String(notes || "").trim() || null, manualData: { title: String(title || "").trim(), fromText: String(fromText || "").trim(), toText: String(toText || "").trim(), reference: String(reference || "").trim(), deliveryOrderNo: String(deliveryOrderNo || "").trim(), spkNo: String(spkNo || "").trim(), receipt: String(receipt || "").trim(), receiptDate: receiptDate(req.body.receiptDate), taxRate, pph23Rate, claim, type } };
      if (draftId) {
        const updated = await tx.invoice.update({
          where: { id: draftId, status: "DRAFT", sourceType: `MANUAL_${type}` },
          data: { ...values, manualLines: { deleteMany: {}, create: prepared } },
          select: { id: true },
        });
        return updated.id;
      }
      const number = await nextInvoiceNumber(tx, "INV-TGL");
      const created = await tx.invoice.create({ data: { ...values, number, billingKey: `MANUAL:${type}:${Date.now()}`, sourceType: `MANUAL_${type}`, createdById: req.user.id, manualLines: { create: prepared } }, select: { id: true } });
      return created.id;
    });
    const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId }, include: invoiceInclude });
    if (!invoice) throw new Error("Invoice berhasil dibuat tetapi gagal dimuat kembali");
    res.status(draftId ? 200 : 201).json({ ok: true, invoice: summarize(invoice) });
  } catch (error) {
    if (error.code === "P2025") return res.status(409).json({ error: "Draft sudah berubah. Muat ulang daftar invoice." });
    res.status(400).json({ error: error.message || "Gagal menyimpan tagihan tunggal" });
  }
}

function amount(value, name) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw new Error(`${name} harus berupa nominal rupiah yang valid`);
  return parsed;
}

async function nextNumber(tx, model, prefix) {
  return nextDailyNumber(tx, model, prefix);
}

async function nextInvoiceNumber(tx, prefix) {
  return nextDailyNumber(tx, "invoice", prefix);
}

function proportionalPph23(invoice, paid) {
  return Math.min(invoice.discount, Math.round(invoice.discount * paid / Math.max(1, invoice.total)));
}

function settledPph23(invoice) {
  const legacyPayments = invoice.payments.filter(payment => !payment.pph23Confirmed);
  const legacyPaid = legacyPayments.reduce((sum, payment) => sum + payment.amount, 0);
  const legacyPph23 = legacyPayments.reduce((sum, payment) => sum + payment.pph23Amount, 0);
  const confirmedPph23 = invoice.payments.reduce((sum, payment) => sum + (payment.pph23Confirmed ? payment.pph23Amount : 0), 0);
  // Older records may omit withholding, so retain their proportional fallback.
  return confirmedPph23 + Math.max(legacyPph23, proportionalPph23(invoice, legacyPaid));
}

function paymentPph23(invoice, payment) {
  return payment.pph23Confirmed ? payment.pph23Amount : Math.max(payment.pph23Amount, proportionalPph23(invoice, payment.amount));
}

function suggestedPph23(invoice, paymentAmount, balance) {
  const remaining = Math.max(0, invoice.discount - settledPph23(invoice));
  return paymentAmount === balance ? remaining : Math.min(remaining, proportionalPph23(invoice, paymentAmount));
}

function summarize(invoice) {
  const paid = invoice.payments.reduce((sum, payment) => sum + payment.amount, 0);
  const pph23Paid = settledPph23(invoice);
  const claimPaid = invoice.payments.reduce((sum, payment) => sum + Number(payment.claimAmount || 0), 0);
  const adminFeePaid = invoice.payments.reduce((sum, payment) => sum + Number(payment.adminFee || 0), 0);
  const cashReceived = Math.max(0, paid - pph23Paid - claimPaid - adminFeePaid);
  const balance = Math.max(0, invoice.total - paid);
  const overdue = ["SENT", "PARTIALLY_PAID"].includes(invoice.status) && new Date(invoice.dueAt) < new Date();
  return { ...invoice, order: invoice.order ? { ...invoice.order, shipment: shipmentSummary(invoice.order) } : null, paid, pph23Paid, claimPaid, adminFeePaid, cashReceived, balance, displayStatus: overdue ? "OVERDUE" : invoice.status };
}

function shipmentSummary(order) {
  const trips = order?.tripAllocations?.length ? order.tripAllocations : (order?.trips || []);
  const planned = trips.reduce((sum, trip) => sum + Number(trip.qtyPlanned || 0), 0);
  const delivered = trips.reduce((sum, trip) => sum + Number(allocationActual(trip, order.unit) ?? trip.qtyPlanned ?? 0), 0);
  return { planned, delivered, loss: Math.max(0, planned - delivered), unit: order?.unit || null };
}

function orderCompletedLoads(order) {
  const rows = order?.tripAllocations?.length
    ? order.tripAllocations.map(row => ({
        id: row.trip?.id,
        tripNo: row.trip?.tripNo,
        plateNumber: row.trip?.truck?.plateNumber || row.trip?.plateNumberSnap,
        completedAt: row.destinationCompletedAt ?? row.trip?.completedAt,
        plannedKg: quantityKg(row.qtyPlanned ?? row.qtyActual, row.unitSnap || order.unit),
        actualKg: quantityKg(allocationActual(row, order.unit) ?? row.qtyPlanned, row.unitSnap || order.unit),
      }))
    : (order?.trips || []).map(trip => ({
        id: trip.id,
        tripNo: trip.tripNo,
        plateNumber: trip.truck?.plateNumber || trip.plateNumberSnap,
        completedAt: trip.completedAt,
        plannedKg: quantityKg(trip.qtyPlanned ?? trip.qtyActual, trip.unitSnap || order.unit),
        actualKg: quantityKg(trip.qtyActual ?? trip.qtyPlanned, trip.unitSnap || order.unit),
      }));
  const loads = rows.filter(row => row.id && row.plannedKg > 0);
  const basis = {
    plannedKg: loads.reduce((sum, row) => sum + row.plannedKg, 0),
    lossKg: loads.reduce((sum, row) => sum + Math.max(0, row.plannedKg - row.actualKg), 0),
  };
  return priceOrderLoads(loads, basis, order.customer?.cargoLossTolerancePercent || 0);
}

// Pool tolerance across completed allocations before filtering billed/selected trucks.
// Share only the excess among trucks with losses, keeping overweight capped at plan.
function priceOrderLoads(loads, basis, tolerance) {
  const excess = Math.max(0, basis.lossKg - basis.plannedKg * tolerance / 100);
  const fraction = basis.lossKg ? excess / basis.lossKg : 0;
  return loads.map(load => ({
    ...load, basis,
    quantityKg: load.plannedKg - Math.max(0, load.plannedKg - load.actualKg) * fraction,
  }));
}

function selectedOrderTripIds(invoice) {
  const ids = invoice?.manualData?.orderTripIds;
  return Array.isArray(ids) ? ids.map(String) : [];
}

function availableOrderLoads(order) {
  const explicitlyBilled = new Set((order.invoices || []).flatMap(selectedOrderTripIds));
  let legacyBilledKg = (order.invoices || [])
    .filter(invoice => !selectedOrderTripIds(invoice).length)
    .reduce((sum, invoice) => sum + Number(invoice.billableQuantity ?? invoice.deliveredQuantity ?? 0), 0);
  return orderCompletedLoads(order).filter(load => {
    if (explicitlyBilled.has(load.id)) return false;
    if (legacyBilledKg > 0.000001) {
      legacyBilledKg = Math.max(0, legacyBilledKg - load.quantityKg);
      return false;
    }
    return true;
  });
}

function eligibleOrderMaterials(order) {
  const owner = String(order?.customer?.name || order?.customerName || "").trim().toLocaleLowerCase("id-ID");
  return (order?.materialInvoices || []).filter((invoice) =>
    !invoice.billedInvoiceId && invoice.destinationCompletedAt &&
    (!invoice.billingCustomerName || String(invoice.billingCustomerName).trim().toLocaleLowerCase("id-ID") === owner)
  );
}

function materialSubtotal(order) {
  return eligibleOrderMaterials(order)
    .flatMap((invoice) => invoice.lines || [])
    .reduce((sum, line) => sum + Number(line.totalAmount || 0), 0);
}

function quantityKg(qty, unit) {
  const value = Number(qty);
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (String(unit || "").toUpperCase() === "TON") return value * 1000;
  if (String(unit || "").toUpperCase() === "KG") return value;
  return 0;
}

function weightKg(trip, field = "qtyActual") {
  const qty = Number(trip?.[field]);
  const unit = String(trip?.unitSnap || "").toUpperCase();
  return quantityKg(qty, unit);
}

// Cangkang uses one weighing column for the entire invoice, including overweight trips.
function priceTripGroup(lines, tolerancePercent, isCangkang, ratePerKg = 0, freightBasis) {
  const weights = lines.map(line => billingWeight(line.plannedWeightKg ?? line.actualWeightKg, line.actualWeightKg, tolerancePercent));
  const planned = weights.reduce((sum, w) => sum + w.planned, 0);
  const actual = weights.reduce((sum, w) => sum + w.actual, 0);
  let billableQuantity = 0;
  let subtotal = 0;
  const prices = weights.map(w => {
    const billableWeightKg = freightBasis === "initial" ? w.planned
      : freightBasis === "final" ? w.actual : isCangkang ? (planned <= actual ? w.planned : w.actual) : w.billable;
    billableQuantity += billableWeightKg;
    // Round once on the invoice and allocate any rounding difference to the lines.
    const amount = freightBasis || isCangkang ? Math.round(billableQuantity * ratePerKg) - subtotal : Math.round(billableWeightKg * ratePerKg);
    subtotal += amount;
    return { ratePerKg, amount, billableWeightKg, cargoLossWeightKg: w.loss, tolerancePercent };
  });
  const cargoLossQuantity = freightBasis ? 0 : isCangkang ? billingWeight(planned, actual, tolerancePercent).claimableLoss
    : weights.reduce((sum, w) => sum + w.claimableLoss, 0);
  return { prices, billableQuantity, cargoLossQuantity, subtotal };
}

function billingWeight(plannedKg, actualKg, tolerancePercent) {
  const planned = Math.max(0, Number(plannedKg || 0));
  const actual = Math.max(0, Number(actualKg || 0));
  const loss = Math.max(0, planned - actual);
  const tolerance = Math.max(0, Number(tolerancePercent || 0));
  const toleranceWeight = planned * tolerance / 100;
  const claimableLoss = Math.max(0, loss - toleranceWeight);
  const withinTolerance = claimableLoss <= 1e-9;
  return { planned, actual, loss, tolerance, toleranceWeight, claimableLoss, withinTolerance, billable: Math.max(0, planned - claimableLoss) };
}

function employeeReceivableQueries(debtor) {
  const where = debtor ?? { OR: [{ employeeId: { not: null } }, { employeePartyId: { not: null } }] };
  const people = {
    employee: { select: { id: true, name: true, email: true } },
    employeeParty: { select: { id: true, name: true, phone: true } },
  };
  return [
    prisma.expense.findMany({ where: { category: "EMPLOYEE_RECEIVABLE", ...where }, include: people, orderBy: { expenseDate: "desc" } }),
    prisma.employeeReceivablePayment.findMany({ where, include: { ...people, createdBy: { select: { name: true } } }, orderBy: { receivedAt: "desc" } }),
  ];
}

router.get("/employee-debtors/print", async (req, res) => {
  const [expenses, payments] = await Promise.all(employeeReceivableQueries());
  const query = String(req.query.q || "").trim().toLocaleLowerCase("id-ID");
  const groups = summarizeEmployeeReceivables(expenses, payments).filter(({ employee, expenses }) =>
    [employee.name, employee.email, employee.phone, ...expenses.map(expense => expense.reason)]
      .filter(Boolean).join(" ").toLocaleLowerCase("id-ID").includes(query));
  const totals = { total: 0, paid: 0, balance: 0 };
  const rows = groups.map(({ employee, expenses, total, paid, balance }, index) => {
    totals.total += total;
    totals.paid += paid;
    totals.balance += balance;
    return `<tr><td>${index + 1}</td><td>${esc(employee.name || employee.email || "Tanpa nama")}</td><td class="right">${expenses.length}</td><td class="right">${money(total)}</td><td class="right">${money(paid)}</td><td class="right">${money(balance)}</td></tr>`;
  }).join("");
  sendPrintable(res, documentHtml({
    title: "LAPORAN PIUTANG KARYAWAN",
    subtitle: query ? `Pencarian: ${String(req.query.q).trim()}` : "Saldo piutang per karyawan",
    meta: `${groups.length} karyawan`,
    body: `<table><thead><tr><th>No</th><th>Karyawan / Orang</th><th class="right">Transaksi</th><th class="right">Total Piutang</th><th class="right">Sudah Dibayar</th><th class="right">Sisa Piutang</th></tr></thead><tbody>${rows || '<tr><td colspan="6">Tidak ada piutang karyawan yang sesuai.</td></tr>'}</tbody><tfoot><tr><th colspan="3">Total</th>${Object.values(totals).map(value => `<td class="right"><strong>${money(value)}</strong></td>`).join("")}</tr></tfoot></table>`,
  }));
});

router.get("/employee-debtors/:kind/:id/print", async (req, res) => {
  const { id } = req.params;
  const kind = req.params.kind.toUpperCase();
  if (!["USER", "PARTY"].includes(kind)) return res.status(400).json({ error: "Jenis karyawan tidak valid" });
  const debtor = kind === "PARTY" ? { employeePartyId: id } : { employeeId: id };
  const [expenses, payments] = await Promise.all(employeeReceivableQueries(debtor));
  const group = summarizeEmployeeReceivables(expenses, payments)
    .find(row => row.employee.kind === kind && row.employee.id === id);
  if (!group) return res.status(404).json({ error: "Piutang karyawan tidak ditemukan" });

  const expenseRows = group.expenses.map(expense => `<tr><td>${date(expense.expenseDate)}</td><td>${esc(expense.reason || "-")}${expense.notes ? `<br><span class="muted">${esc(expense.notes)}</span>` : ""}</td><td class="right">${money(expense.amount)}</td></tr>`).join("");
  const paymentRows = group.payments.map(payment => `<tr><td>${date(payment.receivedAt)}</td><td>${esc([payment.number, payment.reference, payment.notes].filter(Boolean).join(" · ") || "-")}</td><td class="right">${money(payment.amount)}</td></tr>`).join("");
  sendPrintable(res, documentHtml({
    title: "RINCIAN PIUTANG KARYAWAN",
    subtitle: group.employee.name || group.employee.email || "Tanpa nama",
    body: `<div class="summary"><div class="box">Total Piutang<b>${money(group.total)}</b></div><div class="box">Sudah Dibayar<b>${money(group.paid)}</b></div><div class="box">Sisa Piutang<b>${money(group.balance)}</b></div></div>
      <h3>Riwayat piutang</h3><table><thead><tr><th>Tanggal</th><th>Keterangan</th><th class="right">Nominal</th></tr></thead><tbody>${expenseRows}</tbody></table>
      <h3>Riwayat pembayaran</h3><table><thead><tr><th>Tanggal</th><th>Nomor / Referensi</th><th class="right">Nominal</th></tr></thead><tbody>${paymentRows || '<tr><td colspan="3">Belum ada pembayaran.</td></tr>'}</tbody></table>`,
  }));
});

router.get("/overview", async (_req, res) => {
  try {
    const [customers, trucks, invoices, eligibleOrders, materialRows, singleTrips, employeeExpenses, employeePayments] = await Promise.all([
      prisma.customer.findMany({ orderBy: { name: "asc" } }),
      prisma.truck.findMany({ select: { id: true, plateNumber: true, brand: true, model: true }, orderBy: { plateNumber: "asc" } }),
      prisma.invoice.findMany({ include: invoiceInclude, orderBy: [{ issuedAt: "desc" }, { createdAt: "desc" }] }),
      prisma.order.findMany({
        where: { status: { in: ["CONFIRMED", "IN_PROGRESS", "COMPLETED"] } },
        include: { customer: true, invoices: { where: { sourceType: "ORDER", status: { not: "VOID" } }, select: { id: true, billableQuantity: true, deliveredQuantity: true, status: true } }, trips: { where: { status: "COMPLETED" }, select: { qtyPlanned: true, qtyActual: true, plateNumberSnap: true, truck: { select: { plateNumber: true } } } }, tripAllocations: { where: completedAllocationWhere, select: { qtyPlanned: true, qtyActual: true, unitSnap: true, trip: { select: { plateNumberSnap: true, truck: { select: { plateNumber: true } } } } } }, materialInvoices: { select: { id: true, billingCustomerName: true, billedInvoiceId: true, destinationCompletedAt: true, lines: { select: { id: true, itemName: true, qty: true, unit: true, totalAmount: true } } } } },
        orderBy: { updatedAt: "desc" },
      }),
      prisma.materialInvoice.findMany({ where: { billedInvoiceId: null, destinationCompletedAt: { not: null } }, include: { lines: { include: { stockAllocations: { include: { receipt: { include: { customer: true, location: true } } } } } }, trip: { include: { truck: true } }, destinationLocation: true }, orderBy: { issuedAt: "asc" } }),
      prisma.trip.findMany({ where: { purpose: "SINGLE_TRIP", status: "COMPLETED", cargoCategorySnap: { in: ["FERTILIZER", "CANGKANG"] }, billingCustomerName: { not: null }, invoiceLines: { none: {} }, singleInvoice: null }, include: { truck: true, billingCustomer: true }, orderBy: { completedAt: "asc" } }),
      ...employeeReceivableQueries(),
    ]);
    const rows = invoices.map(summarize);
    const stats = rows.reduce((acc, invoice) => {
      if (invoice.status !== "VOID") acc.invoiced += invoice.total;
      acc.received += invoice.cashReceived;
      if (!['PAID', 'VOID'].includes(invoice.status)) acc.outstanding += invoice.balance;
      if (invoice.displayStatus === "OVERDUE") acc.overdue += invoice.balance;
      return acc;
    }, { invoiced: 0, received: 0, outstanding: 0, overdue: 0 });
    const groups = new Map();
    for (const item of materialRows) {
      const customerName = item.billingCustomerName || "Tanpa customer";
      const matchedCustomer = customers.find(customer => customer.name.trim().toLocaleLowerCase("id-ID") === String(customerName).trim().toLocaleLowerCase("id-ID"));
      const key = matchedCustomer ? `id:${matchedCustomer.id}` : `name:${String(customerName).trim().toLocaleLowerCase("id-ID")}`;
      const group = groups.get(key) || { key, customerId: matchedCustomer?.id || null, customerName: matchedCustomer?.name || customerName, customerPhone: matchedCustomer?.phone || "", billingAddress: matchedCustomer?.address || "", total: 0, invoiceIds: [], invoices: [] };
      group.total += item.lines.reduce((sum, line) => sum + Number(line.totalAmount || 0), 0);
      group.invoiceIds.push(item.id); group.invoices.push(item); groups.set(key, group);
    }
    const orderSources = await Promise.all(eligibleOrders.map(async summaryOrder => {
      const order = await prisma.order.findUnique({
        where: { id: summaryOrder.id },
        include: {
          customer: true,
          invoices: { where: { sourceType: "ORDER", status: { not: "VOID" } }, select: { billableQuantity: true, deliveredQuantity: true, manualData: true } },
          trips: { where: { status: "COMPLETED" }, include: { truck: true } },
          tripAllocations: { where: completedAllocationWhere, include: { trip: { include: { _count: { select: { orderAllocations: true } }, truck: true } } } },
          materialInvoices: { include: { lines: true } },
        },
      });
      const shipment = shipmentSummary(order);
      const deliveredKg = quantityKg(shipment.delivered, order.unit);
      const orderedKg = quantityKg(Number(order.qty || 0), order.unit);
      const billedKg = order.invoices.reduce((sum, invoice) => sum + Number(invoice.billableQuantity ?? invoice.deliveredQuantity ?? 0), 0);
      const availableLoads = availableOrderLoads(order);
      const selectableKg = availableLoads.reduce((sum, load) => sum + load.quantityKg, 0);
      return { type: "ORDER", id: order.id, customerId: order.customerId || null, label: `${order.deliveryOrderNo || order.spkNo || order.orderNo} — ${order.customer?.name || order.customerName || "Tanpa nama"}`, customerName: order.customer?.name || order.customerName || "", customerPhone: order.customer?.phone || "", billingAddress: order.customer?.address || "", order: { ...order, availableLoads, shipment: { ...shipment, deliveredKg, orderedKg, billedKg, readyToBillKg: selectableKg, remainingOrderKg: Math.max(0, orderedKg - billedKg) }, materialSubtotal: materialSubtotal(order) } };
    }));
    const billableOrderSources = orderSources.filter(source => source.order.shipment.readyToBillKg > 0.000001);
    const materialSources = [...groups.values()].map(group => ({ type: "MATERIAL", id: group.key, customerId: group.customerId, label: `Faktur Muatan — ${group.customerName} (${group.invoiceIds.length} faktur)`, customerName: group.customerName, customerPhone: group.customerPhone, billingAddress: group.billingAddress, materialInvoiceIds: group.invoiceIds, materialSubtotal: group.total, invoices: group.invoices }));
    const singleGroups = new Map();
    for (const trip of singleTrips) {
      const customerName = String(trip.billingCustomerName || "").trim();
      const category = String(trip.cargoCategorySnap || "").toUpperCase();
      const key = `${trip.billingCustomerId || customerName.toLocaleLowerCase("id-ID")}:${category}`;
      const group = singleGroups.get(key) || { key, customerId: trip.billingCustomerId || null, customerName, customerPhone: trip.billingCustomer?.phone || "", billingAddress: trip.billingCustomer?.address || "", cargoCategory: category, trips: [], totalWeightKg: 0 };
      group.trips.push(trip); group.totalWeightKg += weightKg(trip); singleGroups.set(key, group);
    }
    const cargoLabel = value => value === "FERTILIZER" ? "Pupuk" : value === "CANGKANG" ? "Cangkang" : value;
    const singleSources = [...singleGroups.values()].map(group => ({ type: "SINGLE_TRIP_GROUP", id: group.key, customerId: group.customerId, label: `Trip Tunggal — ${group.customerName} · ${cargoLabel(group.cargoCategory)} (${group.trips.length} trip)`, customerName: group.customerName, customerPhone: group.customerPhone, billingAddress: group.billingAddress, cargoCategory: group.cargoCategory, singleTripIds: group.trips.map(trip => trip.id), totalWeightKg: group.totalWeightKg, trips: group.trips }));
    const employeeReceivables = summarizeEmployeeReceivables(employeeExpenses, employeePayments);
    res.json({ ok: true, customers, trucks, invoices: rows, employeeReceivables, eligibleOrders: billableOrderSources.map(source => source.order), eligibleMaterialGroups: [...groups.values()], eligibleSingleTrips: singleTrips, eligibleSources: [...billableOrderSources, ...materialSources, ...singleSources], stats });
  } catch (error) {
    res.status(400).json({ error: error.message || "Gagal memuat piutang" });
  }
});

async function saveEmployeeReceivablePayment(req, res, kind, debtorId) {
  try {
    const paymentAmount = amount(req.body.amount, "Pembayaran");
    if (paymentAmount <= 0) throw new Error("Pembayaran harus lebih dari nol");
    const method = req.body.method || "BANK_TRANSFER";
    if (!["BANK_TRANSFER", "CASH", "OTHER"].includes(method)) throw new Error("Metode pembayaran tidak valid");
    const receivedAt = req.body.receivedAt ? new Date(req.body.receivedAt) : new Date();
    if (Number.isNaN(receivedAt.getTime())) throw new Error("Tanggal pembayaran tidak valid");
    const result = await prisma.$transaction(async tx => {
      const employee = kind === "PARTY"
        ? await tx.employeeReceivableParty.findFirst({ where: { id: debtorId, isActive: true }, select: { id: true, name: true, phone: true } })
        : await tx.user.findUnique({ where: { id: debtorId }, select: { id: true, name: true, email: true } });
      if (!employee) throw new Error("Karyawan tidak ditemukan");
      const debtWhere = kind === "PARTY" ? { employeePartyId: employee.id } : { employeeId: employee.id };
      const [debt, paid] = await Promise.all([
        tx.expense.aggregate({ where: { ...debtWhere, category: "EMPLOYEE_RECEIVABLE" }, _sum: { amount: true } }),
        tx.employeeReceivablePayment.aggregate({ where: debtWhere, _sum: { amount: true } }),
      ]);
      const balance = Number(debt._sum.amount || 0) - Number(paid._sum.amount || 0);
      if (balance <= 0) throw new Error("Karyawan ini tidak memiliki sisa piutang");
      if (paymentAmount > balance) throw new Error("Pembayaran melebihi sisa piutang karyawan");
      const number = await nextNumber(tx, "employeeReceivablePayment", "RCV-KRY");
      const payment = await tx.employeeReceivablePayment.create({ data: { number, employeeId: kind === "USER" ? employee.id : null, employeePartyId: kind === "PARTY" ? employee.id : null, amount: paymentAmount, method, reference: req.body.reference?.trim() || null, notes: req.body.notes?.trim() || null, receivedAt, createdById: req.user.id } });
      await postJournal(tx, { date: payment.receivedAt, description: `Pembayaran piutang karyawan ${employee.name || employee.email}`, sourceType: "EMPLOYEE_RECEIVABLE_PAYMENT", sourceId: payment.id, createdById: req.user.id, lines: [{ code: cashCode(payment.method), debit: payment.amount }, { code: SYSTEM_ACCOUNTS.AR, credit: payment.amount }] });
      return payment;
    }, { isolationLevel: "Serializable" });
    res.status(201).json({ ok: true, payment: result });
  } catch (error) { res.status(400).json({ error: error.message || "Gagal mencatat pembayaran piutang karyawan" }); }
}

router.post("/employee-debtors/:kind/:id/payments", async (req, res) => {
  const kind = String(req.params.kind || "").toUpperCase();
  if (!['USER', 'PARTY'].includes(kind)) return res.status(400).json({ error: "Jenis penanggung piutang tidak valid" });
  return saveEmployeeReceivablePayment(req, res, kind, req.params.id);
});

router.post("/employees/:employeeId/payments", async (req, res) => {
  return saveEmployeeReceivablePayment(req, res, "USER", req.params.employeeId);
});

router.get("/payments/:id/voucher-print", async (req, res) => {
  const payment = await prisma.receivablePayment.findUnique({
    where: { id: req.params.id },
    include: { invoice: { select: { number: true, customerName: true, total: true, discount: true } }, createdBy: { select: { name: true } } },
  });
  if (!payment) return res.status(404).send("Penerimaan kas tidak ditemukan");
  const method = payment.method === "CASH" ? "Tunai" : payment.method === "BANK_TRANSFER" ? "Transfer bank" : "Lainnya";
  const pph23Amount = paymentPph23(payment.invoice, payment);
  const netReceived = Math.max(0, payment.amount - pph23Amount - payment.claimAmount - payment.adminFee);
  const deductions = [`Dibayar: ${money(payment.amount)}`, pph23Amount && `PPh 23: -${money(pph23Amount)}`, payment.claimAmount && `Klaim: -${money(payment.claimAmount)}`, payment.adminFee && `Biaya admin: -${money(payment.adminFee)}`].filter(Boolean).join(" · ");
  sendPrintable(res, cashVoucherHtml({ type: "IN", number: payment.number, date: payment.receivedAt, party: payment.invoice.customerName, amount: netReceived, purpose: `Pembayaran invoice ${payment.invoice.number}`, method, notes: [deductions, payment.reference && `Referensi: ${payment.reference}`, payment.notes].filter(Boolean).join(" · "), signatures: [payment.invoice.customerName, payment.createdBy?.name, payment.createdBy?.name, ""] }));
});

router.get("/employee-payments/:id/voucher-print", async (req, res) => {
  const payment = await prisma.employeeReceivablePayment.findUnique({
    where: { id: req.params.id },
    include: { employee: { select: { name: true, email: true } }, employeeParty: { select: { name: true, phone: true } }, createdBy: { select: { name: true } } },
  });
  if (!payment) return res.status(404).send("Penerimaan kas tidak ditemukan");
  if (payment.number.startsWith("GAJI-")) return res.status(400).send("Potongan gaji nonkas tidak memiliki bukti penerimaan kas");
  const employeeName = payment.employee?.name || payment.employee?.email || payment.employeeParty?.name || "-";
  const method = payment.method === "CASH" ? "Tunai" : payment.method === "BANK_TRANSFER" ? "Transfer bank" : "Lainnya";
  sendPrintable(res, cashVoucherHtml({ type: "IN", number: payment.number, date: payment.receivedAt, party: employeeName, amount: payment.amount, purpose: "Pembayaran piutang karyawan", method, notes: [payment.reference && `Referensi: ${payment.reference}`, payment.notes].filter(Boolean).join(" · "), signatures: [employeeName, payment.createdBy?.name, payment.createdBy?.name, ""] }));
});

router.get("/cash-receipts/vouchers-print", async (req, res) => {
  try {
    const month = String(req.query.month || "").trim();
    const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
    if (!match) return res.status(400).send("Periode harus dalam format YYYY-MM");
    const year = Number(match[1]);
    const monthNumber = Number(match[2]);
    const start = new Date(`${month}-01T00:00:00+07:00`);
    const nextYear = monthNumber === 12 ? year + 1 : year;
    const nextMonth = monthNumber === 12 ? 1 : monthNumber + 1;
    const end = new Date(`${nextYear}-${String(nextMonth).padStart(2, "0")}-01T00:00:00+07:00`);
    const [customerPayments, employeePayments] = await Promise.all([
      prisma.receivablePayment.findMany({ where: { receivedAt: { gte: start, lt: end } }, include: { invoice: { select: { number: true, customerName: true, total: true, discount: true } }, createdBy: { select: { name: true } } } }),
      prisma.employeeReceivablePayment.findMany({ where: { receivedAt: { gte: start, lt: end } }, include: { employee: { select: { name: true, email: true } }, employeeParty: { select: { name: true, phone: true } }, createdBy: { select: { name: true } } } }),
    ]);
    const methodLabel = method => method === "CASH" ? "Tunai" : method === "BANK_TRANSFER" ? "Transfer bank" : "Lainnya";
    const vouchers = [
      ...customerPayments.map(payment => { const pph = paymentPph23(payment.invoice, payment); const net = Math.max(0, payment.amount - pph - payment.claimAmount - payment.adminFee); const detail = [`Dibayar: ${money(payment.amount)}`, pph && `PPh 23: -${money(pph)}`, payment.claimAmount && `Klaim: -${money(payment.claimAmount)}`, payment.adminFee && `Biaya admin: -${money(payment.adminFee)}`].filter(Boolean).join(" · "); return { type: "IN", number: payment.number, date: payment.receivedAt, party: payment.invoice.customerName, amount: net, purpose: `Pembayaran invoice ${payment.invoice.number}`, method: methodLabel(payment.method), notes: [detail, payment.reference && `Referensi: ${payment.reference}`, payment.notes].filter(Boolean).join(" · "), signatures: [payment.invoice.customerName, payment.createdBy?.name, payment.createdBy?.name, ""] }; }),
      ...employeePayments.filter(payment => !payment.number.startsWith("GAJI-")).map(payment => { const name = payment.employee?.name || payment.employee?.email || payment.employeeParty?.name || "-"; return { type: "IN", number: payment.number, date: payment.receivedAt, party: name, amount: payment.amount, purpose: "Pembayaran piutang karyawan", method: methodLabel(payment.method), notes: [payment.reference && `Referensi: ${payment.reference}`, payment.notes].filter(Boolean).join(" · "), signatures: [name, payment.createdBy?.name, payment.createdBy?.name, ""] }; }),
    ].sort((a, b) => new Date(a.date) - new Date(b.date));
    const period = new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", month: "long", year: "numeric" }).format(start);
    sendPrintable(res, cashVoucherBatchHtml(vouchers, `Bukti Penerimaan Kas ${period}`));
  } catch (error) {
    res.status(400).send(error.message || "Gagal membuat bukti penerimaan kas");
  }
});

router.get("/report", async (req, res) => {
  try {
    const outstandingOnly = req.query.scope === "outstanding";
    const month = String(req.query.month || "").trim();
    const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
    if (!outstandingOnly && !match) return res.status(400).send("Periode harus dalam format YYYY-MM");
    const year = match ? Number(match[1]) : 0;
    const monthNumber = match ? Number(match[2]) : 0;
    const nextYear = monthNumber === 12 ? year + 1 : year;
    const nextMonth = monthNumber === 12 ? 1 : monthNumber + 1;
    const start = match ? new Date(`${month}-01T00:00:00+07:00`) : null;
    const end = match ? new Date(`${nextYear}-${String(nextMonth).padStart(2, "0")}-01T00:00:00+07:00`) : null;
    const invoices = await prisma.invoice.findMany({
      where: outstandingOnly ? { status: { notIn: ["PAID", "VOID"] } } : { issuedAt: { gte: start, lt: end } },
      include: invoiceInclude,
      orderBy: [{ issuedAt: "asc" }, { number: "asc" }],
    });
    const items = invoices.map(summarize).filter(item => !outstandingOnly || Number(item.balance || 0) > 0);
    const active = items.filter(item => item.status !== "VOID");
    const invoiced = active.reduce((sum, item) => sum + Number(item.total || 0), 0);
    const received = active.reduce((sum, item) => sum + Number(item.paid || 0), 0);
    const outstanding = active.reduce((sum, item) => sum + Number(item.balance || 0), 0);
    const labels = { DRAFT: "Draft", SENT: "Belum lunas", PARTIALLY_PAID: "Dibayar sebagian", PAID: "Lunas", VOID: "Dibatalkan" };
    const sourceText = item => String(item.manualData?.receipt || "").trim() || item.order?.orderNo || (item.singleTripLines?.length ? `${item.singleTripLines.length} trip tunggal` : "") || item.singleTrip?.tripNo || (item.materialInvoices?.length ? `${item.materialInvoices.length} faktur muatan` : "") || (item.sourceType?.startsWith("MANUAL_") ? "Kwitansi belum dicatat" : "-");
    const billingRoute = (item, from, to) => [
      item.manualData?.fromText || from,
      item.manualData?.toText || to,
    ].filter(Boolean).join(" → ");
    const tripDetails = item => {
      if (item.manualLines?.length) return item.manualLines.map(line => {
        const data = line.data || {};
        return { date: data.date || data.unloadingDate, document: data.documentNo || data.reference || "Tagihan tunggal", plate: data.plateNumber || line.truck?.plateNumber, route: [data.fromText || item.manualData?.fromText, data.toText || item.manualData?.toText].filter(Boolean).join(" → "), cargo: data.cargoName, qty: line.quantity, unit: line.unit, amount: line.amount };
      });
      if (item.singleTripLines?.length) return item.singleTripLines.map(line => ({ date: line.trip?.completedAt, document: line.trip?.dispatchLetter?.number || line.trip?.tripNo, plate: line.trip?.truck?.plateNumber || line.trip?.plateNumberSnap, route: billingRoute(item, line.trip?.fromText, line.trip?.toText), cargo: line.trip?.cargoNameSnap, qty: line.billableWeightKg ?? line.actualWeightKg, unit: "KG", amount: line.amount }));
      if (item.order) {
        const entries = item.order.tripAllocations?.length
          ? item.order.tripAllocations.map(allocation => ({ completedAt: allocation.destinationCompletedAt, trip: allocation.trip, qty: allocationActual(allocation, item.order.unit) ?? allocation.qtyPlanned, unit: allocation.unitSnap || item.order.unit }))
          : (item.order.trips || []).map(trip => ({ trip, qty: trip.qtyActual ?? trip.qtyPlanned, unit: trip.unitSnap || item.order.unit }));
        const selectedIds = new Set(selectedOrderTripIds(item));
        const billingFromKg = Number(item.manualData?.billingFromKg || 0);
        const billingToKg = Number(item.manualData?.billingToKg || Infinity);
        let cursorKg = 0;
        return entries.filter(entry => {
          if (selectedIds.size) return selectedIds.has(String(entry.trip?.id));
          const rowKg = quantityKg(entry.qty, entry.unit);
          const rowStart = cursorKg;
          cursorKg += rowKg;
          return cursorKg > billingFromKg + 0.000001 && rowStart < billingToKg - 0.000001;
        }).map(entry => ({ date: entry.completedAt ?? entry.trip?.completedAt, document: entry.trip?.dispatchLetter?.number || entry.trip?.tripNo || item.order.deliveryOrderNo, plate: entry.trip?.truck?.plateNumber || entry.trip?.plateNumberSnap, route: billingRoute(item, entry.trip?.fromText || item.order.fromText, entry.trip?.toText || item.order.toText), cargo: entry.trip?.cargoNameSnap || item.order.cargoName, qty: entry.qty, unit: entry.unit }));
      }
      if (item.singleTrip) return [{ date: item.singleTrip.completedAt, document: item.singleTrip.dispatchLetter?.number || item.singleTrip.tripNo, plate: item.singleTrip.truck?.plateNumber || item.singleTrip.plateNumberSnap, route: billingRoute(item, item.singleTrip.fromText, item.singleTrip.toText), cargo: item.singleTrip.cargoNameSnap, qty: item.billableQuantity || item.deliveredQuantity, unit: "KG", amount: item.contractSubtotal }];
      return (item.materialInvoices || []).flatMap(materialInvoice => (materialInvoice.lines || []).map(line => ({ date: materialInvoice.issuedAt, document: materialInvoice.number, plate: materialInvoice.trip?.truck?.plateNumber, route: billingRoute(item, item.manualData?.toText && materialInvoice.trip?.fromText, materialInvoice.destinationLocation?.name || materialInvoice.destinationText), cargo: line.itemName, qty: line.qty, unit: line.unit, amount: line.totalAmount })));
    };
    const rows = items.map((item, index) => {
      const details = tripDetails(item);
      const showAmount = details.some(row => row.amount != null);
      const detailRows = details.map((detail, detailIndex) => `<tr><td class="center">${detailIndex + 1}</td><td>${esc(date(detail.date))}</td><td>${esc(detail.plate || "-")}</td><td>${esc(detail.route || "-")}</td><td>${esc(detail.cargo || "-")}</td><td class="right">${esc(num(detail.qty))} ${esc(detail.unit || "")}</td>${showAmount ? `<td class="right">${detail.amount == null ? "-" : money(detail.amount)}</td>` : ""}</tr>`).join("");
      const detail = details.length ? `<tr style="break-inside:avoid"><td colspan="10" style="padding:7px 12px 11px;background:#f7faf8"><b style="color:#176b40">Rincian trip (${details.length})</b><table style="margin-top:5px;font-size:9px"><thead><tr><th class="center">No</th><th>Tanggal</th><th>Armada</th><th>Rute / Tujuan</th><th>Muatan</th><th class="right">Jumlah</th>${showAmount ? `<th class="right">Nilai</th>` : ""}</tr></thead><tbody>${detailRows}</tbody></table></td></tr>` : "";
      return `<tr style="break-after:avoid"><td class="center">${index + 1}</td><td>${esc(date(item.issuedAt))}</td><td><b>${esc(item.number)}</b></td><td>${esc(item.customerName)}</td><td>${esc(sourceText(item))}</td><td>${esc(date(item.dueAt))}</td><td>${esc(labels[item.status] || item.status)}</td><td class="right">${money(item.total)}</td><td class="right">${money(item.paid)}</td><td class="right"><b>${money(item.balance)}</b></td></tr>${detail}`;
    }).join("");
    const periodLabel = outstandingOnly ? "Semua periode · Belum bayar" : new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "Asia/Jakarta" }).format(start);
    sendPrintable(res, documentHtml({
      title: "LAPORAN PIUTANG PELANGGAN", subtitle: periodLabel, landscape: true,
      meta: `${outstandingOnly ? "Cakupan" : "Periode invoice"}: ${esc(periodLabel)}<br>Jumlah tagihan: ${items.length}`,
      body: `<div class="summary"><div class="box">Total ditagih<b>${money(invoiced)}</b><span>${active.length} invoice aktif</span></div><div class="box">Sudah diterima<b>${money(received)}</b><span>Pembayaran tercatat</span></div><div class="box">Sisa piutang<b>${money(outstanding)}</b></div></div><table><thead><tr><th class="center">No</th><th>Tanggal</th><th>Invoice</th><th>Pelanggan</th><th>Kwitansi / Sumber</th><th>Jatuh Tempo</th><th>Status</th><th class="right">Total</th><th class="right">Dibayar</th><th class="right">Sisa</th></tr></thead><tbody>${rows || `<tr><td colspan="10" class="center">Belum ada tagihan pada periode ini.</td></tr>`}</tbody><tfoot><tr><td colspan="7" class="right"><b>TOTAL</b></td><td class="right"><b>${money(invoiced)}</b></td><td class="right"><b>${money(received)}</b></td><td class="right"><b>${money(outstanding)}</b></td></tr></tfoot></table><div class="signatures"><div>Dibuat oleh</div><div>Diperiksa oleh</div><div>Disetujui oleh</div></div>`,
    }));
  } catch (error) { res.status(400).send(error.message || "Gagal membuat laporan piutang"); }
});

function excelDate(value) {
  if (!value) return null;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(value)
    .reduce((result, part) => ({ ...result, [part.type]: part.value }), {});
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
}

const excelHistoryDate = value => value ? new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(value)) : "";

router.get("/export", async (req, res) => {
  try {
    const month = String(req.query.month || "").trim();
    const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
    if (!match) return res.status(400).send("Periode harus dalam format YYYY-MM");
    const year = Number(match[1]);
    const monthNumber = Number(match[2]);
    const nextYear = monthNumber === 12 ? year + 1 : year;
    const nextMonth = monthNumber === 12 ? 1 : monthNumber + 1;
    const start = new Date(`${month}-01T00:00:00+07:00`);
    const end = new Date(`${nextYear}-${String(nextMonth).padStart(2, "0")}-01T00:00:00+07:00`);
    const [invoices, employeeExpenses, employeePayments] = await Promise.all([
      prisma.invoice.findMany({ where: { issuedAt: { gte: start, lt: end }, status: { not: "VOID" } }, include: invoiceInclude, orderBy: [{ issuedAt: "asc" }, { number: "asc" }] }),
      prisma.expense.findMany({ where: { category: "EMPLOYEE_RECEIVABLE", OR: [{ employeeId: { not: null } }, { employeePartyId: { not: null } }] }, include: { employee: { select: { id: true, name: true, email: true } }, employeeParty: { select: { id: true, name: true, phone: true } } }, orderBy: { expenseDate: "desc" } }),
      prisma.employeeReceivablePayment.findMany({ orderBy: { receivedAt: "desc" } }),
    ]);
    const items = invoices.map(summarize);
    const employeeRows = summarizeEmployeeReceivables(employeeExpenses, employeePayments).map(group => ({
      employee: group.employee.name || group.employee.email || "Tanpa nama",
      contact: group.employee.email || group.employee.phone || "",
      transactionCount: group.expenses.length,
      total: Number(group.total || 0),
      paid: Number(group.paid || 0),
      paymentDates: group.payments.map(payment => excelHistoryDate(payment.receivedAt)).join("\n"),
      paymentAmounts: group.payments.map(payment => Number(payment.amount || 0).toLocaleString("id-ID")).join("\n"),
      paymentCount: group.payments.length,
      balance: Number(group.balance || 0),
    }));
    const labels = { DRAFT: "Belum lunas - Draft", SENT: "Belum lunas", PARTIALLY_PAID: "Belum lunas - Sebagian", PAID: "Lunas" };
    const normalizeCustomerName = name => String(name || "").trim().replace(/\s+/g, " ").toLocaleLowerCase("id-ID");
    const customerIdsByName = new Map();
    for (const item of items) {
      const name = normalizeCustomerName(item.customerName);
      if (!name || !item.customerId) continue;
      const ids = customerIdsByName.get(name) || new Set();
      ids.add(item.customerId);
      customerIdsByName.set(name, ids);
    }
    const rows = items.map(item => {
      const name = normalizeCustomerName(item.customerName);
      const matchingIds = customerIdsByName.get(name);
      const customerId = item.customerId || (matchingIds?.size === 1 ? [...matchingIds][0] : null);
      return {
        customerKey: customerId ? `id:${customerId}` : name ? `name:${name}` : `invoice:${item.id}`,
        customerHeading: item.customer?.name || item.customerName?.trim() || "Pelanggan tanpa nama",
        receipt: item.manualData?.receipt || "",
        invoice: item.number,
        issuedAt: excelDate(item.issuedAt),
        dueAt: excelDate(item.dueAt),
        customer: item.customerName,
        status: labels[item.status] || item.status,
        isPaid: item.status === "PAID",
        total: Number(item.total || 0),
        paid: Number(item.paid || 0),
        pph23: Number(item.pph23Paid || 0),
        claim: Number(item.claimPaid || 0),
        adminFee: Number(item.adminFeePaid || 0),
        cashReceived: Number(item.cashReceived || 0),
        balance: Number(item.balance || 0),
      };
    });
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "Mitra Setia ERP";
    workbook.created = new Date();
    const addSheet = (name, sheetRows) => {
      const sheet = workbook.addWorksheet(name, { pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
      const columns = [
        { header: "No", key: "no", width: 7 }, { header: "No. Kwitansi", key: "receipt", width: 28 }, { header: "No. Invoice", key: "invoice", width: 25 },
        { header: "Tanggal Invoice", key: "issuedAt", width: 16 }, { header: "Jatuh Tempo", key: "dueAt", width: 16 }, { header: "Pelanggan", key: "customer", width: 30 },
        { header: "Status", key: "status", width: 25 }, { header: "Total Tagihan", key: "total", width: 18 }, { header: "Dibayar", key: "paid", width: 18 },
        { header: "PPh 23", key: "pph23", width: 16 }, { header: "Klaim", key: "claim", width: 16 }, { header: "Biaya Administrasi", key: "adminFee", width: 19 },
        { header: "Kas Masuk", key: "cashReceived", width: 18 }, { header: "Sisa Piutang", key: "balance", width: 18 },
      ];
      sheet.columns = columns.map(({ key, width }) => ({ key, width }));
      const moneyKeys = ["total", "paid", "pph23", "claim", "adminFee", "cashReceived", "balance"];
      const fill = argb => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
      for (const key of ["issuedAt", "dueAt"]) sheet.getColumn(key).numFmt = "dd/mm/yyyy";
      for (const key of moneyKeys) sheet.getColumn(key).numFmt = "#,##0";

      const addHeader = () => {
        const row = sheet.addRow(columns.map(column => column.header));
        row.height = 28;
        row.font = { bold: true, color: { argb: "FFFFFFFF" } };
        row.fill = fill("FF176B40");
        row.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
      };
      const addTotal = (label, detailRows, formulaFor) => {
        const row = sheet.addRow({ status: label });
        for (const key of moneyKeys) {
          const column = sheet.getColumn(key).letter;
          const result = detailRows.reduce((sum, item) => sum + item[key], 0);
          row.getCell(key).value = { formula: formulaFor(column, row.number), result };
        }
        row.font = { bold: true };
        row.fill = fill("FFDDEDE3");
      };
      if (!sheetRows.length) {
        addHeader();
        return;
      }

      const groups = new Map();
      for (const row of sheetRows) {
        if (!groups.has(row.customerKey)) groups.set(row.customerKey, []);
        groups.get(row.customerKey).push(row);
      }
      const sortedGroups = [...groups.values()].sort((a, b) =>
        a[0].customerHeading.localeCompare(b[0].customerHeading, "id-ID")
      );

      for (const group of sortedGroups) {
        const title = sheet.addRow([group[0].customerHeading]);
        sheet.mergeCells(title.number, 1, title.number, columns.length);
        title.height = 23;
        title.font = { bold: true, color: { argb: "FF176B40" } };
        title.fill = fill("FFEAF3ED");
        title.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
        addHeader();

        const firstDetail = sheet.lastRow.number + 1;
        group.forEach((item, index) => {
          const row = sheet.addRow({ ...item, no: index + 1 });
          row.alignment = { vertical: "top", wrapText: true };
          if (index % 2 === 1) row.fill = fill("FFF2F7F4");
        });
        const lastDetail = sheet.lastRow.number;
        addTotal("TOTAL PELANGGAN", group, column => `SUM(${column}${firstDetail}:${column}${lastDetail})`);
        sheet.addRow([]);
      }

      const statusColumn = sheet.getColumn("status").letter;
      addTotal("TOTAL KESELURUHAN", sheetRows, (column, rowNumber) =>
        `SUMIF(${statusColumn}1:${statusColumn}${rowNumber - 1},"TOTAL PELANGGAN",${column}1:${column}${rowNumber - 1})`
      );
    };
    addSheet("Semua Piutang", rows);
    addSheet("Lunas", rows.filter(row => row.isPaid));
    addSheet("Belum Lunas", rows.filter(row => !row.isPaid));
    const employeeSheet = workbook.addWorksheet("Piutang Karyawan", { views: [{ state: "frozen", ySplit: 1 }], pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    employeeSheet.columns = [
      { header: "No", key: "no", width: 7 },
      { header: "Karyawan / Orang", key: "employee", width: 30 },
      { header: "Kontak", key: "contact", width: 30 },
      { header: "Jumlah Transaksi", key: "transactionCount", width: 18 },
      { header: "Total Piutang", key: "total", width: 20 },
      { header: "Sudah Dibayar", key: "paid", width: 20 },
      { header: "Tanggal Pembayaran", key: "paymentDates", width: 22 },
      { header: "Jumlah Pembayaran", key: "paymentAmounts", width: 22 },
      { header: "Sisa Piutang", key: "balance", width: 20 },
    ];
    employeeRows.forEach((row, index) => { const sheetRow = employeeSheet.addRow({ ...row, no: index + 1 }); sheetRow.height = Math.max(18, row.paymentCount * 15); });
    const employeeHeader = employeeSheet.getRow(1);
    employeeHeader.height = 28;
    employeeHeader.font = { bold: true, color: { argb: "FFFFFFFF" } };
    employeeHeader.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF176B40" } };
    employeeHeader.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    employeeSheet.autoFilter = { from: "A1", to: "I1" };
    ["total", "paid", "balance"].forEach(key => { employeeSheet.getColumn(key).numFmt = "#,##0"; employeeSheet.getColumn(key).alignment = { horizontal: "right" }; });
    employeeSheet.eachRow((row, rowNumber) => { if (rowNumber === 1) return; row.alignment = { vertical: "top", wrapText: true }; if (rowNumber % 2 === 0) row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF2F7F4" } }; });
    if (employeeRows.length) {
      const employeeTotalRow = employeeSheet.addRow({ employee: "TOTAL", transactionCount: employeeRows.reduce((sum, row) => sum + row.transactionCount, 0), total: employeeRows.reduce((sum, row) => sum + row.total, 0), paid: employeeRows.reduce((sum, row) => sum + row.paid, 0), balance: employeeRows.reduce((sum, row) => sum + row.balance, 0) });
      employeeTotalRow.font = { bold: true };
      employeeTotalRow.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDDEDE3" } };
    }
    const output = await workbook.xlsx.writeBuffer();
    const filename = `piutang-${month}.xlsx`;
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Length", output.length);
    res.end(output);
  } catch (error) { res.status(400).send(error.message || "Gagal mengekspor piutang"); }
});

router.post("/invoices", async (req, res) => {
  try {
    const { orderId, customerId, customerName, customerPhone, billingAddress, receipt, dueAt, notes, sourceType = "ORDER", materialInvoiceIds = [], materialLineAmounts = {}, singleTripId, singleTripIds = [], orderTripIds = [] } = req.body;
    const contractSubtotal = amount(req.body.contractSubtotal ?? req.body.subtotal, "Harga kontrak");
    const taxRate = req.body.taxRate === "" || req.body.taxRate === null || req.body.taxRate === undefined ? 0 : Number(req.body.taxRate);
    const pph23Rate = Number(req.body.pph23Rate ?? 2);
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) throw new Error("Pajak harus antara 0 sampai 100 persen");
    if (!Number.isFinite(pph23Rate) || pph23Rate < 0 || pph23Rate > 100) throw new Error("PPH23 harus antara 0 sampai 100 persen");
    const claim = 0;
    const adjustmentMeta = {
      fromText: String(req.body.fromText || "").trim(),
      toText: String(req.body.toText || "").trim(),
      receipt: String(receipt || "").trim(), receiptDate: receiptDate(req.body.receiptDate), taxRate, pph23Rate, claim,
    };
    const adjustments = subtotal => ({ tax: Math.round(subtotal * taxRate / 100), discount: Math.round(subtotal * pph23Rate / 100), total: subtotal - Math.round(subtotal * taxRate / 100) });
    const requestedTolerance = req.body.tolerancePercent === undefined || req.body.tolerancePercent === "" ? null : Number(req.body.tolerancePercent);
    const issuedAt = invoiceDate(req.body.issuedAt);
    const dueDate = new Date(dueAt);
    if (!customerName?.trim()) throw new Error("Nama pelanggan wajib diisi");
    if (Number.isNaN(dueDate.getTime())) throw new Error("Tanggal jatuh tempo tidak valid");
    if (requestedTolerance !== null && (!Number.isFinite(requestedTolerance) || requestedTolerance < 0 || requestedTolerance > 100)) throw new Error("Persentase susut harus antara 0 sampai 100 persen");

    const invoiceId = await prisma.$transaction(async (tx) => {
      if (sourceType === "MATERIAL") {
        const items = await tx.materialInvoice.findMany({
          where: { id: { in: materialInvoiceIds }, billedInvoiceId: null, destinationCompletedAt: { not: null } },
          select: { id: true, billingCustomerName: true },
        });
        if (!items.length || items.length !== materialInvoiceIds.length) throw new Error("Faktur Muatan tidak tersedia atau sudah ditagih");
        const resolvedCustomerId = customerId || null;
        const customerKey = customerName.trim().toLocaleLowerCase("id-ID");
        if (items.some((item) => String(item.billingCustomerName || "").trim().toLocaleLowerCase("id-ID") !== customerKey)) throw new Error("Semua Faktur Muatan harus untuk customer yang sama");
        const subtotal = 0;
        const total = 0;
        const number = await nextInvoiceNumber(tx, "INV");
        const sourceKey = [...materialInvoiceIds].sort().join(",");
        const created = await tx.invoice.create({ data: { number, billingKey: `MATERIAL:${sourceKey}`, sourceType, customerId: resolvedCustomerId, customerName: customerName.trim(), customerPhone: customerPhone?.trim() || null, billingAddress: billingAddress?.trim() || null, issuedAt, dueAt: dueDate, subtotal, contractSubtotal: 0, materialSubtotal: subtotal, tax: 0, discount: 0, total, notes: notes?.trim() || null, manualData: adjustmentMeta, createdById: req.user.id }, select: { id: true } });
        await tx.materialInvoice.updateMany({ where: { id: { in: materialInvoiceIds } }, data: { billedInvoiceId: created.id } }); return created.id;
      }
      if (sourceType === "SINGLE_TRIP") {
        const trip = await tx.trip.findFirst({ where: { id: singleTripId, purpose: "SINGLE_TRIP", status: "COMPLETED", singleInvoice: null } });
        if (!trip) throw new Error("Trip Tunggal tidak tersedia atau sudah ditagih");
        if (contractSubtotal <= 0) throw new Error("Nilai tagihan Trip Tunggal harus lebih dari nol");
        const { tax, discount, total } = adjustments(contractSubtotal);
        if (total <= 0) throw new Error("Total invoice harus lebih dari nol");
        const number = await nextInvoiceNumber(tx, "INV");
        const created = await tx.invoice.create({ data: { number, billingKey: `SINGLE_TRIP:${trip.id}`, sourceType, singleTripId: trip.id, customerName: customerName.trim(), customerPhone: customerPhone?.trim() || null, billingAddress: billingAddress?.trim() || null, issuedAt, dueAt: dueDate, subtotal: contractSubtotal, contractSubtotal, tax, discount, total, notes: notes?.trim() || null, manualData: adjustmentMeta, createdById: req.user.id }, select: { id: true } });
        return created.id;
      }
      if (sourceType === "SINGLE_TRIP_GROUP") {
        const ids = [...new Set(singleTripIds)].filter(Boolean);
        if (!ids.length) throw new Error("Pilih minimal satu Trip Tunggal");
        const trips = await tx.trip.findMany({
          where: { id: { in: ids }, purpose: "SINGLE_TRIP", status: "COMPLETED", cargoCategorySnap: { in: ["FERTILIZER", "CANGKANG"] }, invoiceLines: { none: {} }, singleInvoice: null },
          select: { id: true, tripNo: true, qtyActual: true, qtyPlanned: true, unitSnap: true, cargoCategorySnap: true, billingCustomerId: true, billingCustomerName: true, billingCustomer: { select: { cargoLossTolerancePercent: true } } },
        });
        if (trips.length !== ids.length) throw new Error("Sebagian trip tidak tersedia atau sudah ditagih");
        const customerKey = customerName.trim().toLocaleLowerCase("id-ID");
        const category = String(trips[0].cargoCategorySnap || "");
        if (trips.some(trip => String(trip.billingCustomerName || "").trim().toLocaleLowerCase("id-ID") !== customerKey || trip.cargoCategorySnap !== category)) throw new Error("Semua trip harus memiliki customer dan jenis muatan yang sama");
        const tolerancePercent = requestedTolerance ?? Number(trips[0].billingCustomer?.cargoLossTolerancePercent || 0);
        const weights = trips.map(trip => {
          const actualWeightKg = weightKg(trip);
          if (actualWeightKg <= 0) throw new Error(`${trip.tripNo || "Trip"} belum memiliki berat aktual dalam TON/KG`);
          return { tripId: trip.id, actualWeightKg, plannedWeightKg: weightKg(trip, "qtyPlanned") || actualWeightKg };
        });
        const group = priceTripGroup(weights, tolerancePercent, category === "CANGKANG");
        const lines = weights.map((line, i) => ({ ...line, ...group.prices[i] }));
        const subtotal = 0;
        const total = 0;
        const number = await nextInvoiceNumber(tx, "INV");
        const billingIds = ids.slice().sort();
        const created = await tx.invoice.create({ data: { number, billingKey: `SINGLE_TRIP_GROUP:${billingIds.join(",")}`, sourceType, customerId: trips[0].billingCustomerId || null, customerName: customerName.trim(), customerPhone: customerPhone?.trim() || null, billingAddress: billingAddress?.trim() || null, issuedAt, dueAt: dueDate, subtotal, contractSubtotal: subtotal, plannedQuantity: lines.reduce((sum, line) => sum + Number(line.plannedWeightKg || 0), 0), deliveredQuantity: lines.reduce((sum, line) => sum + line.actualWeightKg, 0), billableQuantity: group.billableQuantity, cargoLossQuantity: group.cargoLossQuantity, tolerancePercent, tax: 0, discount: 0, total, notes: notes?.trim() || null, manualData: adjustmentMeta, createdById: req.user.id, singleTripLines: { create: lines } }, select: { id: true } });
        if (category !== "CANGKANG" && trips[0].billingCustomerId) await tx.customer.update({ where: { id: trips[0].billingCustomerId }, data: { cargoLossTolerancePercent: tolerancePercent } });
        return created.id;
      }
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          id: true, status: true, qty: true, unit: true, customerId: true,
          customer: { select: { cargoLossTolerancePercent: true } },
          invoices: { where: { sourceType: "ORDER", status: { not: "VOID" } }, select: { sourceType: true, status: true, billableQuantity: true, deliveredQuantity: true, manualData: true } },
          trips: { where: { status: "COMPLETED" }, include: { truck: true } },
          tripAllocations: { where: completedAllocationWhere, include: { trip: { include: { _count: { select: { orderAllocations: true } }, truck: true } } } },
        },
      });
      if (!order || !["CONFIRMED", "IN_PROGRESS", "COMPLETED"].includes(order.status)) throw new Error("Pesanan belum siap ditagih");
      const billedKg = order.invoices.reduce((sum, item) => sum + Number(item.billableQuantity ?? item.deliveredQuantity ?? 0), 0);
      const availableLoads = availableOrderLoads(order);
      const requestedIds = [...new Set(orderTripIds.map(String))].filter(Boolean);
      if (!requestedIds.length) throw new Error("Pilih minimal satu armada yang hendak ditagih");
      const selectedLoads = availableLoads.filter(load => requestedIds.includes(load.id));
      if (selectedLoads.length !== requestedIds.length) throw new Error("Sebagian armada tidak tersedia atau sudah pernah ditagih");
      const deliveredKg = selectedLoads.reduce((sum, load) => sum + load.actualKg, 0);
      if (deliveredKg <= 0.000001) throw new Error("Belum ada muatan selesai yang belum ditagih");
      const plannedKg = selectedLoads.reduce((sum, load) => sum + load.plannedKg, 0);
      const tolerancePercent = requestedTolerance ?? Number(order.customer?.cargoLossTolerancePercent || 0);
      const orderLoads = priceOrderLoads(selectedLoads, selectedLoads[0].basis, tolerancePercent);
      const billable = orderLoads.reduce((sum, row) => sum + row.quantityKg, 0);
      const billing = { billable, claimableLoss: Math.max(0, plannedKg - billable) };
      const subtotal = 0;
      const cargoLossAmount = 0;
      const total = 0;
      const number = await nextInvoiceNumber(tx, "INV");
      const created = await tx.invoice.create({
        data: {
          number, orderId, billingKey: `ORDER:${orderId}:${Date.now()}`, sourceType: "ORDER", customerId: order.customerId, customerName: customerName.trim(),
          customerPhone: customerPhone?.trim() || null, billingAddress: billingAddress?.trim() || null,
          issuedAt, dueAt: dueDate, subtotal, contractSubtotal: 0, plannedQuantity: plannedKg || null,
          deliveredQuantity: deliveredKg || null, billableQuantity: billing.billable || null, tolerancePercent,
          cargoLossQuantity: plannedKg > 0 ? billing.claimableLoss : null,
          cargoLossAmount, materialSubtotal: 0, tax: 0, discount: 0, total, notes: notes?.trim() || null,
          manualData: { ...adjustmentMeta, partialBilling: true, billingFromKg: billedKg, billingToKg: billedKg + deliveredKg, orderTripIds: requestedIds, orderLoads }, createdById: req.user.id,
        },
        select: { id: true },
      });
      if (order.customerId) await tx.customer.update({ where: { id: order.customerId }, data: { cargoLossTolerancePercent: tolerancePercent } });
      return created.id;
    });
    const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId }, include: invoiceInclude });
    if (!invoice) throw new Error("Invoice berhasil dibuat tetapi gagal dimuat kembali");
    res.status(201).json({ ok: true, invoice: summarize(invoice) });
  } catch (error) {
    const status = error.code === "P2002" ? 409 : 400;
    res.status(status).json({ error: error.message || "Gagal membuat invoice" });
  }
});

router.patch("/invoices/:id/draft", async (req, res) => {
  try {
    const taxRate = req.body.taxRate === "" || req.body.taxRate === null || req.body.taxRate === undefined ? 0 : Number(req.body.taxRate);
    const pph23Rate = Number(req.body.pph23Rate ?? 2);
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) throw new Error("Pajak harus antara 0 sampai 100 persen");
    if (!Number.isFinite(pph23Rate) || pph23Rate < 0 || pph23Rate > 100) throw new Error("PPH23 harus antara 0 sampai 100 persen");
    const claim = 0;
    const dueAt = new Date(req.body.dueAt);
    if (Number.isNaN(dueAt.getTime())) throw new Error("Tanggal jatuh tempo tidak valid");
    const saved = await prisma.$transaction(async tx => {
      const invoice = await tx.invoice.findUnique({ where: { id: req.params.id }, include: { customer: true, order: { include: { customer: true, trips: { where: { status: "COMPLETED" } }, tripAllocations: { where: completedAllocationWhere } } }, singleTripLines: { include: { trip: { select: { cargoCategorySnap: true } } } }, materialInvoices: { include: { lines: true } } } });
      if (!invoice || invoice.status !== "DRAFT") throw new Error("Hanya invoice Draft yang dapat diubah");
      if (invoice.sourceType?.startsWith("MANUAL_")) throw new Error("Gunakan formulir Tagihan Tunggal");
      let contractSubtotal = 0;
      let materialSubtotal = 0;
      let subtotal = 0;
      let cargoLossAmount = 0;
      let repriced = null;
      const isCangkang = invoice.singleTripLines?.[0]?.trip?.cargoCategorySnap === "CANGKANG";
      const requestedTolerance = Number(req.body.tolerancePercent ?? invoice.tolerancePercent ?? invoice.customer?.cargoLossTolerancePercent ?? 0);
      if (!Number.isFinite(requestedTolerance) || requestedTolerance < 0 || requestedTolerance > 100) throw new Error("Toleransi susut harus antara 0 sampai 100 persen");
      if (invoice.sourceType === "MATERIAL") {
        for (const line of invoice.materialInvoices.flatMap(row => row.lines)) {
          const rate = amount(req.body.materialLineRates?.[line.id], `Harga ${line.itemName}`);
          if (rate <= 0) throw new Error(`Harga ${line.itemName} wajib diisi`);
          const lineTotal = Math.round(Number(line.qty) * rate);
          await tx.materialInvoiceLine.update({ where: { id: line.id }, data: { totalAmount: lineTotal } });
          materialSubtotal += lineTotal;
        }
        subtotal = materialSubtotal;
      } else if (invoice.sourceType === "SINGLE_TRIP_GROUP") {
        const ratePerKg = amount(req.body.ratePerKg, "Harga per kg");
        if (ratePerKg <= 0) throw new Error("Harga per kg wajib diisi");
        const group = priceTripGroup(invoice.singleTripLines, requestedTolerance, isCangkang, ratePerKg, invoice.manualData?.freightWeightBasis);
        for (const [i, line] of invoice.singleTripLines.entries()) {
          await tx.singleTripInvoiceLine.update({ where: { id: line.id }, data: group.prices[i] });
        }
        contractSubtotal = subtotal = group.subtotal;
        await tx.invoice.update({ where: { id: invoice.id }, data: {
          ratePerKg, billableQuantity: group.billableQuantity, cargoLossQuantity: group.cargoLossQuantity, tolerancePercent: requestedTolerance,
        } });
      } else {
        const ratePerKg = amount(req.body.ratePerKg, "Harga per kg");
        if (ratePerKg <= 0) throw new Error("Harga per kg wajib diisi");
        const plannedKg = Number(invoice.plannedQuantity || invoice.billableQuantity || invoice.deliveredQuantity || 0);
        const actualKg = Number(invoice.deliveredQuantity || invoice.billableQuantity || 0);
        const tolerancePercent = requestedTolerance;
        const savedLoads = invoice.manualData?.orderLoads;
        const basis = savedLoads?.[0]?.basis;
        const freightBasis = invoice.manualData?.freightWeightBasis;
        const billAtInitialWeight = !freightBasis && invoice.sourceType === "ORDER" && invoice.manualData?.billAtInitialWeight === true;
        if (freightBasis && savedLoads?.length) {
          repriced = printOptions.orderLoadsForFreightBasis(savedLoads, freightBasis);
        } else if (basis) {
          repriced = billAtInitialWeight
            ? savedLoads.map(load => ({ ...load, quantityKg: load.plannedKg }))
            : priceOrderLoads(savedLoads, basis, tolerancePercent);
        }
        const billable = billAtInitialWeight ? plannedKg
          : repriced ? repriced.reduce((sum, row) => sum + row.quantityKg, 0) : Number(invoice.billableQuantity ?? actualKg);
        const billing = { billable, claimableLoss: freightBasis ? 0 : Math.max(0, plannedKg - billable) };
        subtotal = Math.round(billing.billable * ratePerKg);
        contractSubtotal = Math.round(plannedKg * ratePerKg);
        cargoLossAmount = freightBasis ? 0 : Math.max(0, contractSubtotal - subtotal);
        await tx.invoice.update({ where: { id: invoice.id }, data: { ratePerKg, plannedQuantity: plannedKg, deliveredQuantity: actualKg, billableQuantity: billing.billable, cargoLossQuantity: billing.claimableLoss, tolerancePercent } });
      }
      if (!isCangkang && invoice.customerId && invoice.sourceType !== "MATERIAL") await tx.customer.update({ where: { id: invoice.customerId }, data: { cargoLossTolerancePercent: requestedTolerance } });
      const tax = Math.round(subtotal * taxRate / 100);
      const discount = Math.round(subtotal * pph23Rate / 100);
      const total = subtotal - tax;
      if (total <= 0) throw new Error("Total invoice harus lebih dari nol");
      return tx.invoice.update({ where: { id: invoice.id, status: "DRAFT" }, data: { issuedAt: invoiceDate(req.body.issuedAt, invoice.issuedAt), dueAt, contractSubtotal, materialSubtotal, subtotal, cargoLossAmount, tax, discount, total, notes: req.body.notes?.trim() || null, manualData: { ...(invoice.manualData && typeof invoice.manualData === "object" ? invoice.manualData : {}), ...(repriced && { orderLoads: repriced }), receipt: String(req.body.receipt || "").trim(), receiptDate: receiptDate(req.body.receiptDate, invoice.manualData?.receiptDate || null), taxRate, pph23Rate, claim } }, include: invoiceInclude });
    });
    res.json({ ok: true, invoice: summarize(saved) });
  } catch (error) { res.status(400).json({ error: error.message || "Gagal menyimpan harga invoice" }); }
});

router.post("/invoice-handover/print", async (req, res) => {
  const ids = req.body?.invoiceIds;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 ||
      ids.some(id => typeof id !== "string" || !id.trim() || id.length > 80)) {
    return res.status(400).json({ error: "Pilih 1 sampai 100 invoice untuk dicetak." });
  }
  try {
    const uniqueIds = [...new Set(ids)];
    const invoices = await prisma.invoice.findMany({
      where: { id: { in: uniqueIds }, status: { not: "VOID" }, total: { gt: 0 } },
      select: {
        id: true, number: true, customerName: true, sourceType: true, total: true, manualData: true,
        order: { select: { cargoCategory: true } },
        singleTrip: { select: { cargoCategorySnap: true } },
        singleTripLines: { select: { trip: { select: { cargoCategorySnap: true } } } },
      },
    });
    const byId = new Map(invoices.map(invoice => [invoice.id, invoice]));
    if (byId.size !== uniqueIds.length) {
      return res.status(400).json({ error: "Ada invoice yang dibatalkan, tidak ditemukan, atau nominalnya belum diisi. Periksa pilihan invoice." });
    }
    const pdf = await renderPdf(invoiceHandoverHtml(uniqueIds.map(id => byId.get(id))));
    res.set("Cache-Control", "no-store").type("application/pdf").send(pdf);
  } catch (error) {
    console.error("Gagal membuat tanda terima tagihan", error.message);
    res.status(500).json({ error: "Gagal membuat PDF tanda terima. Silakan coba lagi." });
  }
});

router.get("/invoices/:id/print", printInvoice);
router.post("/invoices/:id/print", printInvoice);
async function printInvoice(req, res) {
  try {
    const invoice = await prisma.invoice.findUnique({ where: { id: req.params.id }, include: invoiceInclude });
    if (!invoice) return res.status(404).send("Invoice tidak ditemukan");

    const materialEvidence = [...new Map((invoice.materialInvoices || []).flatMap(materialInvoice =>
      (materialInvoice.lines || []).flatMap(line => (line.stockAllocations || []).map(allocation => allocation.receipt))
    ).filter(Boolean).map(receipt => [receipt.id, receipt])).values()];
    const proofTrips = invoice.singleTripLines?.length
      ? invoice.singleTripLines.map(line => line.trip)
      : invoice.singleTrip ? [invoice.singleTrip]
        : invoice.order?.tripAllocations?.length ? invoice.order.tripAllocations.map(row => row.trip)
          : invoice.order?.trips || [];
    const deliveryEvidence = proofTrips.flatMap(trip => (trip?.arrivalProofs || []).map(proof => ({ ...proof, trip })));

    const selectedIds = new Set(selectedOrderTripIds(invoice));
    const orderEntries = invoice.order?.tripAllocations?.length
      ? invoice.order.tripAllocations
      : invoice.order?.trips || [];
    const orderLoads = Array.isArray(invoice.manualData?.orderLoads) ? invoice.manualData.orderLoads : [];
    const billingFromKg = Number(invoice.manualData?.billingFromKg || 0);
    const billingToKg = Number(invoice.manualData?.billingToKg ?? Infinity);
    let orderCursorKg = 0;
    const orderRows = orderEntries.flatMap(entry => {
      const trip = entry.trip || entry;
      const unit = entry.unitSnap || invoice.order.unit;
      const plannedKg = quantityKg(entry.qtyPlanned ?? entry.qtyActual, unit);
      const actualKg = quantityKg(entry.qtyActual ?? entry.qtyPlanned, unit);
      const startKg = orderCursorKg;
      orderCursorKg += actualKg;
      const included = selectedIds.size
        ? selectedIds.has(String(trip.id))
        : orderCursorKg > billingFromKg + 0.000001 && startKg < billingToKg - 0.000001;
      if (!included) return [];
      const load = orderLoads.find(row => String(row.id) === String(trip.id));
      return [{
        key: "order:" + entry.id,
        ...tripDetail(trip),
        ...(entry.trip && (entry.destinationCompletedAt || entry.destinationArrivedAt)
          ? { unloadingDate: entry.destinationCompletedAt || entry.destinationArrivedAt } : {}),
        cargo: trip.cargoNameSnap || invoice.order.cargoName,
        initialKg: load?.plannedKg ?? (entry.qtyPlanned == null ? null : plannedKg),
        unloadedKg: load?.actualKg ?? (entry.qtyActual == null ? null : actualKg),
        sentPackages: entry.sackCount,
        receivedPackages: entry.receivedSackCount,
        billableKg: load?.basis ? load.quantityKg : billingWeight(load?.plannedKg ?? plannedKg, load?.actualKg ?? actualKg, invoice.tolerancePercent || 0).billable,
        unit: "kg",
        rate: invoice.ratePerKg,
      }];
    });
    const tripRows = (invoice.singleTripLines || []).map(line => ({
      key: "trip:" + line.id,
      ...tripDetail(line.trip),
      initialKg: line.plannedWeightKg,
      unloadedKg: line.actualWeightKg,
      sentPackages: line.trip?.sackCount,
        receivedPackages: line.trip?.receivedSackCount,
      billableKg: line.billableWeightKg ?? line.actualWeightKg,
      unit: "kg",
      rate: line.ratePerKg,
    }));
    const materialRows = (invoice.materialInvoices || []).flatMap(materialInvoice => {
      const lines = materialInvoice.lines?.length ? materialInvoice.lines : [{ itemName: materialInvoice.materialName, qty: materialInvoice.qty, unit: materialInvoice.unit }];
      return lines.map(line => ({
        key: "material:" + (line.id || materialInvoice.id),
        date: materialInvoice.trip?.dispatchLetter?.issuedAt || materialInvoice.issuedAt,
        loadingDate: materialInvoice.trip?.plannedDepartAt,
        unloadingDate: materialInvoice.destinationCompletedAt || materialInvoice.destinationArrivedAt,
        plate: materialInvoice.trip?.plateNumberSnap || materialInvoice.trip?.truck?.plateNumber,
        cargo: line.itemName,
        unit: line.unit,
        rate: line.qty > 0 && line.totalAmount != null ? line.totalAmount / line.qty : null,
        from: materialInvoice.trip?.fromText,
        to: materialInvoice.destinationLocation?.name || materialInvoice.destinationText,
      }));
    });
    const manualRows = (invoice.manualLines || []).map(line => {
      const row = line.data || {};
      return {
        key: "manual:" + line.id,
        date: row.date,
        loadingDate: row.date,
        dispatchDate: row.date,
        unloadingDate: row.unloadingDate,
        plate: row.plateNumber || line.truck?.plateNumber,
        cargo: row.cargoName,
        initialKg: row.sentKg,
        unloadedKg: row.receivedKg,
        sentPackages: row.sentPackages,
        receivedPackages: row.receivedPackages,
        receivedLetterKg: row.receivedLetterKg,
        receivedLetterPackages: row.receivedLetterPackages,
        weighingSlipNo: row.weighingSlipNo,
        billableKg: line.unit?.toLowerCase() === "kg" ? line.quantity : null,
        unit: line.unit || row.unit,
        rate: line.rate,
      };
    });
    const evidenceHtml = materialEvidence.length ? `<section style="margin-top:16px"><h3>REFERENSI BUKTI MATERIAL</h3><p class="muted">Foto asli tersedia pada Detail Invoice di sistem.</p><table><thead><tr><th>No. Penerimaan</th><th>Tanggal</th><th>Material</th><th>Qty Masuk</th><th>Lokasi</th><th>Nama File</th></tr></thead><tbody>${materialEvidence.map(receipt => `<tr><td>${esc(receipt.number)}</td><td>${esc(date(receipt.receivedAt))}</td><td>${esc(receipt.itemName)}</td><td>${esc(num(receipt.qtyReceived))} ${esc(receipt.unit)}</td><td>${esc(receipt.location?.name || "-")}</td><td>${esc(receipt.proofFileName || "Bukti foto")}</td></tr>`).join("")}</tbody></table></section>` : "";
    const deliveryEvidenceHtml = deliveryEvidence.length ? `<section style="margin-top:16px"><h3>REFERENSI BUKTI PENGIRIMAN</h3><p class="muted">Foto/PDF asli tersedia pada Detail Invoice di sistem.</p><table><thead><tr><th>Trip</th><th>No. Polisi</th><th>Jenis Bukti</th><th>Tanggal</th><th>Nama File</th></tr></thead><tbody>${deliveryEvidence.map(proof => `<tr><td>${esc(proof.trip?.tripNo || "-")}</td><td>${esc(proof.trip?.truck?.plateNumber || proof.trip?.plateNumberSnap || "-")}</td><td>${esc(proof.proofType === "LOADING" ? "Timbang muat" : "Timbang sampai")}</td><td>${esc(date(proof.createdAt, true))}</td><td>${esc(proof.fileName || "Bukti pengiriman")}</td></tr>`).join("")}</tbody></table></section>` : "";
    const status = statusLabelForPrint(invoice.status);
    const trip = invoice.singleTripLines?.[0]?.trip || invoice.singleTrip;
    const material = invoice.materialInvoices.length === 1 ? invoice.materialInvoices[0] : null;
    const routeRows = invoice.manualData?.fromText || invoice.manualData?.toText
      ? [...tripRows, ...materialRows] : [];
    const locations = key => [...new Set(routeRows.map(row => row[key]).filter(Boolean))].join(", ");
    const from = invoice.manualData?.fromText || invoice.order?.fromText || locations("from") || (invoice.singleTripLines?.length > 1 ? null : trip?.fromText) || material?.trip?.fromText;
    const to = invoice.manualData?.toText || invoice.order?.toText || locations("to") || (invoice.singleTripLines?.length > 1 ? null : trip?.toText) || material?.destinationLocation?.name || material?.destinationText;
    const cargo = invoice.order?.cargoName || (invoice.singleTripLines?.length > 1 ? null : trip?.cargoNameSnap) || (material?.lines?.length === 1 ? material.lines[0].itemName : null);
    const detailRows = [...manualRows, ...orderRows, ...tripRows, ...materialRows];
    if (!detailRows.length) {
      detailRows.push({
        key: "fallback:" + invoice.id,
        ...tripDetail(trip),
        cargo: cargo || "Ongkos angkut",
        initialKg: invoice.plannedQuantity ?? trip?.plannedWeightKg,
        unloadedKg: invoice.deliveredQuantity,
        sentPackages: trip?.sackCount,
        receivedPackages: trip?.receivedSackCount,
        billableKg: invoice.billableQuantity,
        unit: "kg",
        rate: invoice.ratePerKg,
      });
    }
    const cargoDescription = detailHeading(invoice, detailRows, cargo);
    const header = {
      deliveryOrderNo: invoice.order?.deliveryOrderNo || invoice.manualData?.deliveryOrderNo || "",
      spkNo: invoice.order?.spkNo || invoice.manualData?.spkNo || "",
      reference: [invoice.manualData?.reference, invoice.order?.spkNo].filter(Boolean).join(" · "),
      purpose: invoice.manualData?.title || (cargoDescription ? `Ongkos angkut ${cargoDescription}` : "Ongkos angkut"),
      from: from || "", to: to || "", extra: "",
    };
    const numberFields = printOptions.documentNumbers(header.deliveryOrderNo, header.spkNo || header.reference);
    let profile, prepared;
    const customerKey = "customer:" + (invoice.customerId || invoice.order?.customerId || "name:" + invoice.customerName.trim().toLowerCase());
    const invoiceKey = "invoice:" + invoice.id;
    if (req.query?.format === "options") {
      const store = await prisma.invoicePrintSetting.findMany({
        where: { OR: [{ key: invoiceKey }, { key: { startsWith: "customer:" } }] },
      });
      const defaults = printOptions.defaults(invoice, detailRows);
      const saved = store.find(x => x.key === invoiceKey)?.data;
      const nameKey = "customer:name:" + invoice.customerName.trim().toLowerCase();
      const current = store.find(x => x.key === customerKey) || store.find(x => x.key === nameKey);
      const others = store.filter(x => x.key.startsWith("customer:") && x.key !== current?.key && x.key !== nameKey);
      const ids = others.filter(x => !x.key.startsWith("customer:name:")).map(x => x.key.slice("customer:".length));
      const customers = ids.length ? await prisma.customer.findMany({
        where: { id: { in: ids } }, select: { id: true, name: true },
      }) : [];
      const names = new Map(customers.map(c => ["customer:" + c.id, c.name]));
      const namedProfiles = others.map(({ key, data }) => ({
        key, profile: printOptions.normalizeProfile(data),
        name: names.get(key) || (key.startsWith("customer:name:") ? key.slice("customer:name:".length).toUpperCase() : null),
      })).filter(t => t.name);
      const matchesName = t => t.name.trim().toLowerCase() === invoice.customerName.trim().toLowerCase();
      const matching = namedProfiles.filter(matchesName);
      const fallback = customerKey === nameKey && matching.length === 1 ? matching[0].profile : null;
      const templates = namedProfiles.filter(t => !fallback || !matchesName(t))
        .sort((a, b) => a.name.localeCompare(b.name, "id"));
      const customerProfile = printOptions.normalizeProfile(current?.data || fallback || defaults);
      return res.json({
        defaults, customerProfile, templates, hasCustomerProfile: Boolean(current || fallback),
        profile: saved?.profile ? printOptions.normalizeProfile(saved.profile) : customerProfile,
        values: saved?.values || { rows: {}, header: {} },
        header, numberFields, fields: printOptions.fields, receiptFields: printOptions.receiptFields,
        standard: printOptions.standard, estate: printOptions.estate, rowSortOptions: printOptions.rowSortOptions, rows: detailRows,
      });
    }
    if (req.method === "POST") {
      prepared = printOptions.prepare(req.body, detailRows, header);
      profile = prepared.settings;
      Object.assign(header, prepared.saved.header);
    }
    const printRows = prepared?.filled || detailRows;
    const freightBasis = profile?.freightWeightBasis;
    const saveFreight = prepared && req.body.saveFreightBasis === true && freightBasis;
    if (saveFreight && (invoice.status !== "DRAFT" || invoice.payments.length ||
        !["ORDER", "SINGLE_TRIP_GROUP"].includes(invoice.sourceType) || invoice.materialInvoices.length)) {
      throw new Error("Nominal timbangan hanya bisa disimpan untuk draft ongkos angkut dari perjalanan.");
    }
    const draftAmounts = saveFreight ? printOptions.draftFreightAmounts(invoice, detailRows, freightBasis) : null;
    const printAmounts = draftAmounts || printOptions.invoicePrintAmounts(invoice, printRows, profile);
    const printInvoiceData = { ...invoice, ...printAmounts };
    if (prepared) {
      printInvoiceData.order = { ...invoice.order, deliveryOrderNo: header.deliveryOrderNo, spkNo: header.spkNo || header.reference };
    }
    const cover = invoiceReceiptHtml({
      number: invoice.manualData?.receipt, invoiceNumber: invoice.number,
      issuedAt: invoice.manualData?.receiptDate || invoice.issuedAt,
      customer: invoice.customerName, ...header, reference: header.spkNo || header.reference, profile,
      route: [header.from, header.to].filter(Boolean).join(" → "),
      amount: printAmounts.total, status: invoice.status === "SENT" ? "Belum dibayar" : status,
    });
    const body = invoiceDetailSheet({
      invoice: printInvoiceData, rows: printRows, profile,
      purpose: header.purpose, partaiOverrideKg: prepared?.saved.partaiKg,
      from: header.from, to: header.to, total: printAmounts.total,
    }) + evidenceHtml + deliveryEvidenceHtml;
    const title = "RINCIAN TAGIHAN ONGKOS ANGKUT";
    const html = documentHtml({ title, subtitle: invoice.number, cover, body, styles: invoiceReceiptStyles });
    if (req.query?.format !== "pdf") return sendPrintable(res, html);
    const pdf = await renderPdf(html, {
      preparePage: async page => {
        await page.emulateMediaType("print");
        await page.evaluate(fitReceiptCopies);
      },
    });
    if (prepared) {
      const save = (key, data) => prisma.invoicePrintSetting.upsert({ where: { key }, create: { key, data }, update: { data } });
      const writes = [save(invoiceKey, { profile, values: prepared.saved })];
      if (req.body.remember === true) writes.push(save(customerKey, profile));
      if (draftAmounts) {
        const orderLoads = invoice.manualData?.orderLoads;
        const manualData = { ...invoice.manualData, freightWeightBasis: freightBasis };
        if (orderLoads?.length) manualData.orderLoads = printOptions.orderLoadsForFreightBasis(orderLoads, freightBasis);
        writes.unshift(prisma.invoice.update({
          where: { id: invoice.id, status: "DRAFT", updatedAt: invoice.updatedAt, payments: { none: {} } },
          data: { ...draftAmounts, manualData },
        }));
        let cumulativeKg = 0;
        let cumulativeAmount = 0;
        const uniformRate = new Set(tripRows.map(row => row.rate)).size === 1;
        for (const [index, line] of invoice.singleTripLines.entries()) {
          const billableWeightKg = Number(freightBasis === "initial" ? tripRows[index].initialKg : tripRows[index].unloadedKg);
          cumulativeKg += billableWeightKg;
          const amount = uniformRate
            ? Math.round(cumulativeKg * line.ratePerKg) - cumulativeAmount : Math.round(billableWeightKg * line.ratePerKg);
          cumulativeAmount += amount;
          writes.push(prisma.singleTripInvoiceLine.update({ where: { id: line.id }, data: { billableWeightKg, amount } }));
        }
      }
      await prisma.$transaction(writes);
    }
    res.locals.printDocument = { title, subtitle: invoice.number, entityId: invoice.id };
    res.type("application/pdf").send(pdf);
  } catch (error) {
    if (error.code === "P2025") return res.status(409).send("Draft sudah berubah. Muat ulang daftar invoice.");
    res.status(400).send(error.message || "Gagal membuat dokumen invoice");
  }
}

function tripDetail(trip) {
  return {
    date: trip?.dispatchLetter?.issuedAt || trip?.dispatchedAt || trip?.completedAt,
    dispatchDate: trip?.dispatchLetter?.issuedAt,
    loadingDate: trip?.plannedDepartAt,
    plate: trip?.plateNumberSnap || trip?.truck?.plateNumber,
    unloadingDate: trip?.arrivedAt || trip?.completedAt,
    cargo: trip?.cargoNameSnap,
    from: trip?.fromText,
    to: trip?.toText,
  };
}

function statusLabelForPrint(status) {
  return ({ DRAFT: "Draft", SENT: "Belum lunas", PARTIALLY_PAID: "Dibayar sebagian", PAID: "Lunas", VOID: "Dibatalkan" })[status] || status;
}

router.patch("/invoices/:id/send", async (req, res) => {
  try {
    const current = await prisma.invoice.findUnique({
      where: { id: req.params.id },
      select: { id: true, number: true, status: true, total: true },
    });
    if (!current || current.status !== "DRAFT") return res.status(400).json({ error: "Hanya invoice draft yang dapat dikirim" });
    if (current.total <= 0) return res.status(400).json({ error: "Lengkapi harga di Detail Invoice sebelum mengirim" });
    const invoiceId = await prisma.$transaction(async tx => {
      const updated = await tx.invoice.update({
        where: { id: current.id, status: "DRAFT" },
        data: { status: "SENT", sentAt: new Date() },
        select: { id: true, number: true, total: true, sentAt: true },
      });
      await postJournal(tx, { date: updated.sentAt, description: `Invoice ${updated.number}`, sourceType: "CUSTOMER_INVOICE", sourceId: updated.id, createdById: req.user.id, lines: [{ code: SYSTEM_ACCOUNTS.AR, debit: updated.total }, { code: SYSTEM_ACCOUNTS.REVENUE, credit: updated.total }] });
      return updated.id;
    });
    const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId }, include: invoiceInclude });
    if (!invoice) throw new Error("Invoice berhasil dikirim tetapi gagal dimuat kembali");
    res.json({ ok: true, invoice: summarize(invoice) });
  } catch (error) { res.status(400).json({ error: error.message || "Gagal mengirim invoice" }); }
});

router.post("/payments/batch", async (req, res) => {
  try {
    const rows = Array.isArray(req.body.invoices) ? req.body.invoices : [];
    if (!rows.length) throw new Error("Pilih minimal satu invoice yang dibayar");
    const ids = [...new Set(rows.map(row => String(row.invoiceId || "")).filter(Boolean))];
    if (ids.length !== rows.length) throw new Error("Daftar invoice pembayaran tidak valid");
    const method = req.body.method || "BANK_TRANSFER";
    if (!["BANK_TRANSFER", "CASH", "OTHER"].includes(method)) throw new Error("Metode pembayaran tidak valid");
    const receivedAt = req.body.receivedAt ? new Date(req.body.receivedAt) : new Date();
    if (Number.isNaN(receivedAt.getTime())) throw new Error("Tanggal diterima tidak valid");
    const payments = await prisma.$transaction(async tx => {
      const invoices = await tx.invoice.findMany({ where: { id: { in: ids } }, include: { payments: true } });
      if (invoices.length !== ids.length) throw new Error("Sebagian invoice tidak ditemukan");
      const customerKeys = new Set(invoices.map(invoice => invoice.customerId || `name:${String(invoice.customerName || "").trim().toLocaleLowerCase("id-ID")}`));
      if (customerKeys.size !== 1) throw new Error("Pembayaran gabungan hanya dapat dibuat untuk satu pelanggan");
      const byId = new Map(invoices.map(invoice => [invoice.id, invoice]));
      const created = [];
      for (const input of rows) {
        const invoice = byId.get(String(input.invoiceId));
        if (!invoice || !["SENT", "PARTIALLY_PAID"].includes(invoice.status)) throw new Error(`${invoice?.number || "Invoice"} belum dikirim atau sudah ditutup`);
        const paid = invoice.payments.reduce((sum, payment) => sum + payment.amount, 0);
        const balance = invoice.total - paid;
        const paymentAmount = amount(input.amount ?? balance, `Pembayaran ${invoice.number}`);
        if (paymentAmount <= 0) throw new Error(`${invoice.number} sudah lunas`);
        if (paymentAmount > balance) throw new Error(`Pembayaran ${invoice.number} melebihi sisa piutang`);
        const claimAmount = amount(input.claimAmount || 0, `Klaim ${invoice.number}`);
        const adminFee = amount(input.adminFee || 0, `Biaya administrasi ${invoice.number}`);
        const pph23Amount = input.pph23Amount == null || input.pph23Amount === ""
          ? suggestedPph23(invoice, paymentAmount, balance)
          : amount(input.pph23Amount, "PPh 23");
        const netReceived = paymentAmount - pph23Amount - claimAmount - adminFee;
        if (netReceived < 0) throw new Error(`Total potongan ${invoice.number} melebihi nilai pembayaran`);
        const number = await nextNumber(tx, "receivablePayment", "RCV");
        const payment = await tx.receivablePayment.create({ data: { number, invoiceId: invoice.id, amount: paymentAmount, pph23Amount, pph23Confirmed: true, claimAmount, adminFee, method, reference: req.body.reference?.trim() || null, notes: req.body.notes?.trim() || null, receivedAt, createdById: req.user.id } });
        const deductions = claimAmount + adminFee;
        await postJournal(tx, { date: payment.receivedAt, description: `Penerimaan gabungan ${payment.number}`, sourceType: "CUSTOMER_PAYMENT", sourceId: payment.id, createdById: req.user.id, lines: [
          { code: cashCode(payment.method), debit: netReceived },
          ...(pph23Amount ? [{ code: SYSTEM_ACCOUNTS.WITHHOLDING_TAX, debit: pph23Amount, description: "PPh 23 dipotong customer" }] : []),
          ...(deductions ? [{ code: SYSTEM_ACCOUNTS.EXPENSE, debit: deductions, description: "Klaim dan biaya administrasi customer" }] : []),
          { code: SYSTEM_ACCOUNTS.AR, credit: payment.amount },
        ] });
        const fullyPaid = paymentAmount === balance;
        await tx.invoice.update({ where: { id: invoice.id }, data: { status: fullyPaid ? "PAID" : "PARTIALLY_PAID", paidAt: fullyPaid ? new Date() : null } });
        created.push(payment);
      }
      return created;
    });
    res.status(201).json({ ok: true, payments });
  } catch (error) { res.status(400).json({ error: error.message || "Gagal mencatat pembayaran gabungan" }); }
});

router.post("/invoices/:id/payments", async (req, res) => {
  try {
    const paymentAmount = amount(req.body.amount, "Pembayaran");
    const claimAmount = amount(req.body.claimAmount || 0, "Klaim");
    const adminFee = amount(req.body.adminFee || 0, "Biaya administrasi");
    if (paymentAmount <= 0) throw new Error("Pembayaran harus lebih dari nol");
    const result = await prisma.$transaction(async (tx) => {
      const invoice = await tx.invoice.findUnique({ where: { id: req.params.id }, include: { payments: true } });
      if (!invoice || !["SENT", "PARTIALLY_PAID"].includes(invoice.status)) throw new Error("Invoice belum dikirim atau sudah ditutup");
      const paid = invoice.payments.reduce((sum, payment) => sum + payment.amount, 0);
      const balance = invoice.total - paid;
      if (paymentAmount > balance) throw new Error("Pembayaran melebihi sisa piutang");
      const pph23Amount = req.body.pph23Amount == null || req.body.pph23Amount === ""
        ? suggestedPph23(invoice, paymentAmount, balance)
        : amount(req.body.pph23Amount, "PPh 23");
      const netReceived = paymentAmount - pph23Amount - claimAmount - adminFee;
      if (netReceived < 0) throw new Error("Total PPh 23, klaim, dan biaya administrasi tidak boleh melebihi pembayaran");
      const number = await nextNumber(tx, "receivablePayment", "RCV");
      const payment = await tx.receivablePayment.create({ data: {
        number, invoiceId: invoice.id, amount: paymentAmount, pph23Amount, pph23Confirmed: true, claimAmount, adminFee, method: req.body.method || "BANK_TRANSFER",
        reference: req.body.reference?.trim() || null, notes: req.body.notes?.trim() || null,
        receivedAt: req.body.receivedAt ? new Date(req.body.receivedAt) : new Date(), createdById: req.user.id,
      } });
      const deductions = claimAmount + adminFee;
      await postJournal(tx, { date: payment.receivedAt, description: `Penerimaan ${payment.number}`, sourceType: "CUSTOMER_PAYMENT", sourceId: payment.id, createdById: req.user.id, lines: [
        { code: cashCode(payment.method), debit: netReceived },
        ...(pph23Amount ? [{ code: SYSTEM_ACCOUNTS.WITHHOLDING_TAX, debit: pph23Amount, description: "PPh 23 dipotong customer" }] : []),
        ...(deductions ? [{ code: SYSTEM_ACCOUNTS.EXPENSE, debit: deductions, description: "Klaim dan biaya administrasi customer" }] : []),
        { code: SYSTEM_ACCOUNTS.AR, credit: payment.amount },
      ] });
      const fullyPaid = paymentAmount === balance;
      await tx.invoice.update({ where: { id: invoice.id }, data: { status: fullyPaid ? "PAID" : "PARTIALLY_PAID", paidAt: fullyPaid ? new Date() : null } });
      return payment;
    });
    res.status(201).json({ ok: true, payment: result });
  } catch (error) { res.status(400).json({ error: error.message || "Gagal mencatat pembayaran" }); }
});

router.patch("/invoices/:id/void", requireRole("OWNER", "ADMIN", "STAFF"), async (req, res) => {
  try {
    const invoice = await prisma.invoice.findUnique({ where: { id: req.params.id }, include: { payments: true } });
    if (!invoice) return res.status(404).json({ error: "Invoice tidak ditemukan" });
    if (invoice.status === "VOID") return res.status(400).json({ error: "Invoice sudah dibatalkan" });
    if (invoice.payments.length || !["DRAFT", "SENT"].includes(invoice.status)) return res.status(400).json({ error: "Invoice dengan pembayaran tidak dapat dibatalkan" });
    const updated = await prisma.$transaction(async tx => {
      const result = await tx.invoice.update({ where: { id: invoice.id, status: invoice.status, payments: { none: {} } }, data: { status: "VOID", billingKey: `VOID:${invoice.id}:${invoice.billingKey}`, singleTripId: null } });
      await tx.materialInvoice.updateMany({ where: { billedInvoiceId: invoice.id }, data: { billedInvoiceId: null } });
      if (invoice.status !== "DRAFT") await postJournal(tx, { date: new Date(), description: `Pembatalan invoice ${invoice.number}`, sourceType: "CUSTOMER_INVOICE_VOID", sourceId: invoice.id, createdById: req.user.id, lines: [{ code: SYSTEM_ACCOUNTS.REVENUE, debit: invoice.total }, { code: SYSTEM_ACCOUNTS.AR, credit: invoice.total }] });
      return result;
    });
    res.json({ ok: true, invoice: updated });
  } catch (error) { res.status(400).json({ error: error.message || "Gagal membatalkan invoice" }); }
});

module.exports = router;
