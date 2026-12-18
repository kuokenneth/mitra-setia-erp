// Expense rules shared by every Mitra AI finance tool. They mirror the ERP:
// - expenseLines() splits a multi-category expense into its components so the
//   parent and its parts are never both counted (services/expenseBreakdown.js).
// - Cash totals use PAID/APPROVED only; SUBMITTED is "diajukan", not yet spent
//   (services/vehicleExpenses.js).
// - PANJAR, FUEL_LOAN and LOADING_LOAN are advances, reported apart from final
//   costs (services/vehicleExpenses.js ADVANCES).
// - EMPLOYEE_RECEIVABLE and FINANCE_DEBT_PAYMENT are not operating costs.
// - AUTO_SUPPLIER_PAYMENT expenses mirror supplier payments that are already
//   counted on the supplier side; they are excluded to avoid double counting.
// - Expenses whose journal entry is VOID are excluded.
const { expenseLines } = require("../services/expenseBreakdown");
const { ADVANCES } = require("../services/vehicleExpenses");
const { expenseLabel } = require("./format");

const SEPARATE = new Set(["EMPLOYEE_RECEIVABLE", "FINANCE_DEBT_PAYMENT"]);
const SUPPLIER_MARKER = "AUTO_SUPPLIER_PAYMENT:";
const SETTLED = new Set(["PAID", "APPROVED"]);

const expenseSelect = {
  id: true, status: true, amount: true, category: true, components: true, reason: true, notes: true, currency: true,
  expenseDate: true, paymentMethod: true, tripId: true, truckId: true,
};

const notSupplierMirror = { OR: [{ notes: null }, { NOT: { notes: { startsWith: SUPPLIER_MARKER } } }] };

async function voidedExpenseIds(db, ids) {
  if (!ids.length) return new Set();
  const rows = await db.journalEntry.findMany({ where: { status: "VOID", sourceType: "EXPENSE_PAYMENT", sourceId: { in: ids } }, select: { sourceId: true } });
  return new Set(rows.map((r) => r.sourceId));
}

/** Load expenses matching `where` (IDR only) and drop voided ones. */
async function loadExpenses(db, where, { take = 5000 } = {}) {
  const rows = await db.expense.findMany({ where: { AND: [where, { currency: "IDR" }, notSupplierMirror] }, select: { ...expenseSelect, trip: { select: { id: true, tripNo: true } }, truck: { select: { id: true, plateNumber: true } } }, orderBy: { expenseDate: "asc" }, take });
  const voided = await voidedExpenseIds(db, rows.map((r) => r.id));
  return { rows: rows.filter((r) => !voided.has(r.id)), truncated: rows.length >= take, voidedCount: voided.size };
}

/**
 * Split expense rows into buckets. Every amount lands in exactly one bucket.
 * @returns {{ costs, advances, submitted, excluded }} arrays of component lines
 */
function classify(rows) {
  const out = { costs: [], advances: [], submitted: [], excluded: [] };
  for (const line of rows.flatMap(expenseLines)) {
    if (SEPARATE.has(line.category)) out.excluded.push(line);
    else if (!SETTLED.has(line.status)) out.submitted.push(line);
    else if (ADVANCES.includes(line.category)) out.advances.push(line);
    else out.costs.push(line);
  }
  return out;
}

const sum = (lines) => lines.reduce((s, l) => s + Number(l.amount || 0), 0);

function byCategory(lines) {
  const map = new Map();
  for (const l of lines) map.set(l.category, (map.get(l.category) || 0) + Number(l.amount || 0));
  return [...map].map(([category, total]) => ({ category, label: expenseLabel(category), total })).sort((a, b) => b.total - a.total);
}

function txn(line) {
  return {
    id: line.id, date: line.expenseDate, category: expenseLabel(line.category), amount: line.amount, status: line.status,
    reason: line.reason ? String(line.reason).slice(0, 120) : null, trip: line.trip?.tripNo || null, plate: line.truck?.plateNumber || null,
  };
}

module.exports = { loadExpenses, classify, sum, byCategory, txn, SEPARATE, ADVANCES, SUPPLIER_MARKER, notSupplierMirror, expenseSelect, voidedExpenseIds };
