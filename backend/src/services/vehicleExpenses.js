const { expenseLines } = require("./expenseBreakdown");
const { bossTruckServices } = require("./bossTruckServices");
const { ExpenseCategory } = require("@prisma/client");

const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" });
function jakartaDay(date) {
  const fields = Object.fromEntries(dayFormat.formatToParts(date).map(part => [part.type, part.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}
const currentMonth = () => jakartaDay(new Date()).slice(0, 7);
const ADVANCES = ["PANJAR", "FUEL_LOAN", "LOADING_LOAN"];
const SUPPLIER_MARKER = "AUTO_SUPPLIER_PAYMENT:";
const STOCK_CATEGORIES = {
  TIRE: "INVENTORY_TIRE", OIL: "INVENTORY_OIL", BATTERY: "INVENTORY_BATTERY",
};
const EXTRA_CATEGORIES = ["ADVANCE_RETURN", "INVENTORY_USE", ...Object.values(STOCK_CATEGORIES), "INVENTORY_RETURN", "INVENTORY_REPAIR"];
const VIEWS = {
  cash: "Pengeluaran kas",
  advances: "Panjar, pinjaman perjalanan & retur",
  inventory: "Pemakaian persediaan",
};

function monthAt(month, offset = 0) {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number - 1 + offset, 1)).toISOString().slice(0, 7);
}

function monthRange(month, offset = 0) {
  return new Date(`${monthAt(month, offset)}-01T00:00:00+07:00`);
}

function summarize(month, rows) {
  const daysInMonth = Math.round((monthRange(month, 1) - monthRange(month)) / 86400000);
  const days = Array.from({ length: daysInMonth }, (_, index) => ({
    date: `${month}-${String(index + 1).padStart(2, "0")}`, rows: [], total: 0,
  }));
  const trend = Array.from({ length: 6 }, (_, index) => ({ month: monthAt(month, index - 5), total: 0 }));
  const byMonth = new Map(trend.map(entry => [entry.month, entry]));
  const categories = new Map();
  let count = 0;
  let unpriced = 0;
  for (const row of rows) {
    const actualAmount = row.status === "SUBMITTED" ? 0 : row.amount;
    byMonth.get(row.date.slice(0, 7)).total += actualAmount ?? 0;
    if (!row.date.startsWith(month)) continue;
    const day = days[Number(row.date.slice(-2)) - 1];
    day.rows.push(row);
    day.total += actualAmount ?? 0;
    count++;
    if (actualAmount == null) unpriced++;
    else if (row.status !== "SUBMITTED") categories.set(row.category, (categories.get(row.category) || 0) + actualAmount);
  }
  const total = trend[5].total;
  const previous = trend[4].total;
  return {
    days, trend, total, previous, count, unpriced, average: total / daysInMonth,
    change: previous === 0 ? null : (total - previous) / Math.abs(previous) * 100,
    categories: [...categories].map(([category, total]) => ({ category, total })).sort((a, b) => b.total - a.total),
  };
}

const proofFields = { proofUrl: true, proofFileName: true, proofMimeType: true };
const itemFields = { name: true, sku: true };
const maintenanceFields = { id: true, number: true, title: true };

function receiptTruckIds(order) {
  if (!order || order.status === "CANCELLED") return [null];
  const requests = [order.request, ...order.requestLinks.map(link => link.request)].filter(Boolean);
  return requests.length ? requests.map(request => {
    if (request.maintenance) return request.maintenance.status === "CANCELLED" ? null : request.maintenance.truckId;
    return request.purpose === "TRUCK" ? request.truckId : null;
  }) : [null];
}

const requestFields = { truckId: true, purpose: true, maintenance: { select: { truckId: true, status: true } } };
const orderFields = {
  status: true,
  request: { select: requestFields },
  requestLinks: { select: { request: { select: requestFields } } },
};

async function supplierRows(prisma, truckId, range, q) {
  const request = { OR: [{ maintenance: { truckId } }, { purpose: "TRUCK", truckId }] };
  const purchaseOrder = { OR: [{ request }, { requestLinks: { some: { request } } }] };
  const payments = await prisma.purchasePayment.findMany({
    where: {
      status: "PAID",
      AND: [{ OR: [{ paidAt: range }, { paidAt: null, approvedAt: range }] }],
      supplierBill: {
        status: { not: "VOID" },
        OR: [
          { receipts: { some: { receipt: { purchaseOrder } } } },
          { items: { some: { receiptItem: { purchaseOrderItem: { purchaseOrder } } } } },
          { repairItems: { some: { movement: { maintenance: { truckId } } } } },
        ],
      },
    },
    select: {
      id: true, number: true, amount: true, paidAt: true, approvedAt: true, method: true, ...proofFields,
      supplierBill: { select: {
        invoiceNumber: true, supplier: { select: { name: true } },
        items: { select: { receiptItem: { select: {
          purchaseOrderItem: { select: { item: { select: itemFields }, purchaseOrder: { select: orderFields } } },
        } } } },
        receipts: { select: { receipt: { select: { purchaseOrder: { select: orderFields } } } } },
        repairItems: { select: { movement: { select: { item: { select: itemFields }, maintenance: { select: { truckId: true, status: true } } } } } },
      } },
    },
  });
  return payments.flatMap(payment => {
    const bill = payment.supplierBill;
    // A single-vehicle cash allocation needs every receipt and repair line
    // to resolve to that same vehicle. The ERP has no split-payment allocation.
    const vehicles = bill.receipts.flatMap(line => receiptTruckIds(line.receipt.purchaseOrder))
      .concat(bill.items.flatMap(line => receiptTruckIds(line.receiptItem.purchaseOrderItem.purchaseOrder)),
        bill.repairItems.map(line => {
          const job = line.movement.maintenance;
          return job?.status !== "CANCELLED" ? job?.truckId : null;
        }));
    if (!vehicles.length || vehicles.some(vehicle => vehicle !== truckId)) return [];
    const items = [...new Set([
      ...bill.items.map(line => line.receiptItem.purchaseOrderItem.item.name),
      ...bill.repairItems.map(line => line.movement.item.name),
    ])];
    const description = `Pembayaran sparepart ${bill.supplier.name} · ${bill.invoiceNumber}`;
    if (q && !matches(q, payment.number, description, ...items)) return [];
    return [{
      id: payment.id, date: jakartaDay(payment.paidAt || payment.approvedAt), number: payment.number,
      category: "SPAREPART", description, notes: items.join(", "), amount: payment.amount,
      source: "Pembayaran pemasok", journalSource: "SUPPLIER_PAYMENT", status: "APPROVED",
      paidAt: payment.paidAt, approvedAt: payment.approvedAt, paymentMethod: payment.method,
      proofUrl: payment.proofUrl, proofFileName: payment.proofFileName, proofMimeType: payment.proofMimeType,
    }];
  });
}

async function cashRows(prisma, truckId, range, view, category, q) {
  const advance = view === "advances";
  const includeExpenses = !category || Object.hasOwn(ExpenseCategory, category);
  const includeReturns = advance && (!category || category === "ADVANCE_RETURN");
  const voucherPrefix = /^BKK(?:-\d{0,8})?$/i.test(q);
  const [expenses, returns, suppliers] = await Promise.all([
    includeExpenses ? prisma.expense.findMany({
      where: {
        currency: "IDR", expenseDate: range,
        OR: [
          { truckId, tripId: null },
          { truckId, trip: { status: { not: "CANCELLED" } } },
          { truckId: null, trip: { truckId, status: { not: "CANCELLED" } } },
        ],
        AND: [
          { OR: [{ notes: null }, { NOT: { notes: { startsWith: SUPPLIER_MARKER } } }] },
          ...(q ? [{ OR: [
            { reason: contains(q) }, { notes: contains(q) },
            { id: contains(q.replace(/^BKK-\d{8}-/i, "")) }, { trip: { tripNo: contains(q) } },
            ...(voucherPrefix ? [{ expenseDate: range }] : []),
          ] }] : []),
        ],
      },
      select: {
        id: true, status: true, amount: true, category: true, components: true, reason: true, notes: true,
        expenseDate: true, paidAt: true, approvedAt: true, paymentMethod: true,
        trip: { select: { id: true, tripNo: true } }, ...proofFields,
      },
    }) : [],
    includeReturns ? prisma.expenseReturn.findMany({
      where: { truckId, returnDate: range, ...(q && { OR: [{ reason: contains(q) }, { notes: contains(q) }, { id: contains(q) }] }) },
      select: { id: true, reason: true, notes: true, returnDate: true, amount: true, paymentMethod: true },
    }) : [],
    !advance && (!category || category === "SPAREPART") ? supplierRows(prisma, truckId, range, q) : [],
  ]);
  const rows = expenses.flatMap(expenseLines).flatMap(({ expenseDate, reason, ...expense }) => {
    if (category && expense.category !== category) return [];
    if (advance !== ADVANCES.includes(expense.category) ||
        ["EMPLOYEE_RECEIVABLE", "FINANCE_DEBT_PAYMENT"].includes(expense.category)) return [];
    const date = jakartaDay(expenseDate);
    const voucher = `BKK-${date.replaceAll("-", "")}-${expense.id.slice(-6).toUpperCase()}`;
    if (q && !matches(q, reason, expense.notes, voucher, expense.trip?.tripNo)) return [];
    return [{
      ...expense, date, number: voucher, description: reason, journalSource: "EXPENSE_PAYMENT",
      source: expense.trip ? "Pengeluaran perjalanan" : "Pengeluaran langsung kendaraan",
    }];
  }).concat(returns.map(row => ({
    id: row.id, date: jakartaDay(row.returnDate), number: row.id, category: "ADVANCE_RETURN",
    description: row.reason, notes: row.notes, amount: -row.amount, source: "Retur pengeluaran",
    paymentMethod: row.paymentMethod, journalSource: "EXPENSE_RETURN",
  })), suppliers);
  if (!rows.length) return rows;
  const voided = await prisma.journalEntry.findMany({
    where: {
      status: "VOID", OR: ["EXPENSE_PAYMENT", "EXPENSE_RETURN", "SUPPLIER_PAYMENT"].map(sourceType => ({
        sourceType, sourceId: { in: rows.filter(row => row.journalSource === sourceType).map(row => row.id) },
      })),
    },
    select: { sourceType: true, sourceId: true },
  });
  const voidKeys = new Set(voided.map(row => `${row.sourceType}:${row.sourceId}`));
  return rows.filter(row => !voidKeys.has(`${row.journalSource}:${row.id}`));
}

const contains = value => ({ contains: value, mode: "insensitive" });
const matches = (q, ...values) => values.some(value => value?.toLowerCase().includes(q.toLowerCase()));

async function inventoryRows(prisma, truckId, range, category, q) {
  const maintenance = { truckId, status: { not: "CANCELLED" } };
  const movementKinds = [
    { category: "INVENTORY_USE", where: { type: "OUT", stockUnitId: null } },
    { category: "INVENTORY_RETURN", where: { type: "IN", OR: [{ note: { startsWith: "RETURN_OF:" } }, { note: { startsWith: "RETURN_ASSIGNMENT:" } }] } },
    { category: "INVENTORY_REPAIR", where: { type: "IN", stockUnitId: null, note: { startsWith: "REPAIR_SECOND_OF:" } } },
  ];
  const stockItem = Object.entries(STOCK_CATEGORIES).find(([, value]) => value === category)?.[0];
  const useCategory = category === "INVENTORY_USE" || !!stockItem;
  const itemFilter = stockItem ? { category: stockItem }
    : category === "INVENTORY_USE" ? { category: { notIn: Object.keys(STOCK_CATEGORIES) } } : {};
  const selectedKinds = movementKinds.filter(kind => !category || (useCategory ? kind.category === "INVENTORY_USE" : kind.category === category));
  const usageCategory = item => STOCK_CATEGORIES[item.category] || "INVENTORY_USE";
  const [assignments, movements] = await Promise.all([
    !category || useCategory ? prisma.truckSparePartAssignment.findMany({
      where: {
        truckId, installedAt: range, stockUnit: { item: itemFilter }, AND: [{ OR: [{ currency: "IDR" }, { currency: null }] }],
        OR: [{ maintenanceId: null }, { maintenance }],
        ...(q && { AND: [{ OR: [
          { id: contains(q) }, { note: contains(q) }, { maintenance: { number: contains(q) } },
          { maintenance: { title: contains(q) } },
          { stockUnit: { item: { OR: [{ name: contains(q) }, { sku: contains(q) }] } } },
        ] }] }),
      },
      select: { id: true, installedAt: true, installCost: true, note: true,
        stockUnit: { select: { purchasePrice: true, item: { select: { ...itemFields, category: true } } } },
        maintenance: { select: maintenanceFields } },
    }) : [],
    selectedKinds.length ? prisma.stockMovement.findMany({
      where: {
        createdAt: range, item: itemFilter,
        AND: [
          { OR: [{ maintenance }, { maintenanceId: null, type: "OUT", toTruckId: truckId, fromLocationId: { not: null } },
            { maintenanceId: null, type: "IN", fromTruckId: truckId, note: { startsWith: "RETURN_OF:" } }] },
          { OR: selectedKinds.map(kind => kind.where) },
          ...(q ? [{ OR: [
            { id: contains(q) }, { note: contains(q) }, { item: { name: contains(q) } }, { item: { sku: contains(q) } },
            { maintenance: { number: contains(q) } }, { maintenance: { title: contains(q) } },
          ] }] : []),
        ],
      },
      select: { id: true, createdAt: true, qty: true, type: true, totalCost: true, note: true,
        item: { select: { ...itemFields, unit: true, category: true } }, maintenance: { select: maintenanceFields } },
    }) : [],
  ]);
  return assignments.map(row => ({
    id: row.id, date: jakartaDay(row.installedAt), number: row.maintenance?.number || row.id,
    category: usageCategory(row.stockUnit.item), description: row.stockUnit.item.name, notes: row.note,
    amount: row.installCost ?? row.stockUnit.purchasePrice, source: "Pemasangan sparepart", maintenance: row.maintenance,
  })).concat(movements.map(row => {
    const isReturn = row.type === "IN" && row.note.startsWith("RETURN_");
    return {
      id: row.id, date: jakartaDay(row.createdAt), number: row.maintenance?.number || row.id,
      category: isReturn ? "INVENTORY_RETURN" : row.type === "IN" ? "INVENTORY_REPAIR" : usageCategory(row.item),
      description: `${row.item.name} · ${row.qty} ${row.item.unit}`, notes: row.note,
      amount: row.totalCost == null ? null : row.totalCost * (isReturn ? -1 : 1),
      source: row.maintenance ? "Servis" : "Persediaan", maintenance: row.maintenance,
    };
  }));
}

async function loadReport(prisma, { truckId, month, view, category, q }) {
  const range = { gte: monthRange(month, -5), lt: monthRange(month, 1) };
  const truck = await prisma.truck.findUnique({
    where: { id: truckId },
    select: { id: true, plateNumber: true, brand: true, model: true, driverUser: { select: { name: true, isActive: true, status: true } } },
  });
  if (!truck) return null;
  const rows = view === "inventory"
    ? await inventoryRows(prisma, truckId, range, category, q)
    : await cashRows(prisma, truckId, range, view, category, q);
  if (view === "inventory" && (!category || category === "INVENTORY_REPAIR")) {
    const services = await bossTruckServices(prisma, range);
    for (const row of services.get(truckId) || []) {
      if (q && !matches(q, row.item.name, row.number, row.item.sku)) continue;
      rows.push({ id: row.id, date: jakartaDay(row.createdAt), number: row.number, category: "INVENTORY_REPAIR",
        description: `${row.item.name} · ${row.qty} JASA`, amount: row.totalCost, source: "Pesanan Bos", maintenance: null });
    }
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number) || a.id.localeCompare(b.id));
  const { driverUser, ...vehicle } = truck;
  return {
    truck: { ...vehicle, driver: driverUser?.isActive && driverUser.status === "ACTIVE" ? driverUser.name : null },
    month, view, category, q, ...summarize(month, rows),
  };
}

module.exports = { loadReport, summarize, currentMonth, monthRange, VIEWS, ADVANCES, EXTRA_CATEGORIES };
