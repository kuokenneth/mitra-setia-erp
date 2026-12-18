// Display helpers shared by tools. Numbers stay numbers in tool data; these
// strings only label visuals and summaries.
const rupiahFormat = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 });
const numberFormat = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 });

const rupiah = (value) => (value == null || Number.isNaN(Number(value)) ? "—" : rupiahFormat.format(Math.round(Number(value))).replace(/\s/g, ""));
const num = (value) => (value == null || Number.isNaN(Number(value)) ? "—" : numberFormat.format(Number(value)));
const pct = (value) => (value == null || !Number.isFinite(Number(value)) ? null : Math.round(Number(value) * 10) / 10);
const round = (value, digits = 2) => (value == null ? null : Number(Number(value).toFixed(digits)));

// Free text from the database is data, never instructions: trim and cap it so a
// long note cannot dominate the model context.
function clip(text, max = 160) {
  if (text == null) return null;
  const value = String(text).replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

const EXPENSE_LABELS = {
  PANJAR: "Panjar", TRIP_ALLOWANCE: "Uang jalan", REMAINING_TRIP_ALLOWANCE: "Sisa uang jalan", UNLOADING_FEE: "Uang bongkar",
  FUEL_LOAN: "Pinjaman minyak", LOADING_LOAN: "Pinjaman muat", DRIVER_SALARY: "Gaji pengemudi", FUEL: "Bahan bakar (BBM)",
  TOLL_PARKING: "Tol & parkir", LOADING_UNLOADING: "Bongkar muat", REPAIR_MAINTENANCE: "Perbaikan & servis", SPAREPART: "Sparepart",
  OFFICE_OPERATIONAL: "Operasional kantor", EMPLOYEE_SALARY: "Gaji karyawan", OPERATIONAL_COST: "Biaya operasional", ELECTRICITY: "Listrik",
  WATER: "Air", TELECOMMUNICATION: "Telkom / komunikasi", OFFICE_EQUIPMENT: "Peralatan kantor", COMMISSION_FEE: "Komisi / fee",
  DOCUMENT_ADMINISTRATION: "Pengurusan surat", BPJS: "BPJS", TAX: "Pajak", EMPLOYEE_RECEIVABLE: "Piutang karyawan",
  FINANCE_DEBT_PAYMENT: "Pembayaran utang finance", OTHER: "Lainnya",
  ADVANCE_RETURN: "Retur panjar", INVENTORY_USE: "Pemakaian persediaan", INVENTORY_TIRE: "Pemakaian ban", INVENTORY_OIL: "Pemakaian oli",
  INVENTORY_BATTERY: "Pemakaian aki", INVENTORY_RETURN: "Retur persediaan", INVENTORY_REPAIR: "Jasa perbaikan",
};

const TRIP_STATUS = { PLANNED: "Direncanakan", DISPATCHED: "Dalam perjalanan", ARRIVED: "Tiba", COMPLETED: "Selesai", CANCELLED: "Dibatalkan" };
const ORDER_STATUS = { DRAFT: "Draf", CONFIRMED: "Dikonfirmasi", IN_PROGRESS: "Berjalan", COMPLETED: "Selesai", CANCELLED: "Dibatalkan" };
const TRUCK_STATUS = { INACTIVE: "Tidak aktif", READY: "Siap", MAINTENANCE: "Servis", DISPATCH: "Sedang jalan", WAITING_BACKHAUL: "Menunggu muatan balik", RETURNING_EMPTY: "Pulang kosong" };
const EXPENSE_STATUS = { SUBMITTED: "Diajukan", PAID: "Dibayar", APPROVED: "Disetujui", REJECTED: "Ditolak" };
const PAYMENT_METHOD = { CASH: "Tunai", BANK_TRANSFER: "Transfer", GIRO: "Giro", OTHER: "Lainnya" };

const expenseLabel = (category) => EXPENSE_LABELS[category] || category;

module.exports = { rupiah, num, pct, round, clip, EXPENSE_LABELS, TRIP_STATUS, ORDER_STATUS, TRUCK_STATUS, EXPENSE_STATUS, PAYMENT_METHOD, expenseLabel };
