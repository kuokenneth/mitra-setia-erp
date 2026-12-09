const express = require("express");
const ExcelJS = require("exceljs");
const { ExpenseCategory } = require("@prisma/client");
const { prisma } = require("../prisma");
const { authRequired } = require("../middleware/authRequired");
const { esc, money, documentHtml, sendPrintable } = require("../utils/printDocument");
const { loadReport, currentMonth, VIEWS, ADVANCES, EXTRA_CATEGORIES } = require("../services/vehicleExpenses");

const router = express.Router();
const categories = {
  PANJAR: "Panjar", TRIP_ALLOWANCE: "Uang Jalan", REMAINING_TRIP_ALLOWANCE: "Sisa Uang Jalan",
  UNLOADING_FEE: "Uang Bongkar", FUEL_LOAN: "Pinjaman Minyak", LOADING_LOAN: "Pinjaman Muat",
  DRIVER_SALARY: "Gaji / Borongan Sopir", FUEL: "BBM", TOLL_PARKING: "Tol & Parkir", LOADING_UNLOADING: "Bongkar Muat",
  REPAIR_MAINTENANCE: "Perbaikan & Perawatan", SPAREPART: "Sparepart", OFFICE_OPERATIONAL: "Operasional Kantor",
  EMPLOYEE_SALARY: "Gaji Karyawan", OPERATIONAL_COST: "Biaya Operasional", ELECTRICITY: "Listrik", WATER: "Air",
  TELECOMMUNICATION: "Telkom / Komunikasi", OFFICE_EQUIPMENT: "Peralatan Kantor", COMMISSION_FEE: "Komisi / Fee",
  DOCUMENT_ADMINISTRATION: "Pengurusan Surat", BPJS: "BPJS", TAX: "Pajak", OTHER: "Lainnya",
  ADVANCE_RETURN: "Retur Pengeluaran", INVENTORY_USE: "Pemakaian Sparepart",
  INVENTORY_TIRE: "Ban", INVENTORY_OIL: "Oli & Pelumas", INVENTORY_BATTERY: "Aki",
  INVENTORY_RETURN: "Retur Sparepart", INVENTORY_REPAIR: "Perbaikan Sparepart",
};
const categoryOptions = {
  cash: Object.keys(ExpenseCategory).filter(value => categories[value] && !ADVANCES.includes(value)),
  advances: [...ADVANCES, "ADVANCE_RETURN"],
  inventory: EXTRA_CATEGORIES.filter(value => value !== "ADVANCE_RETURN"),
};
const viewNotes = {
  cash: "Transaksi IDR berdasarkan tanggal pengeluaran. Total hanya mencakup transaksi yang sudah dibayar atau disetujui. Pembayaran pemasok masuk jika seluruh tagihan terhubung ke kendaraan ini.",
  advances: "Panjar, pinjaman, dan retur ditampilkan berdasarkan tanggal transaksi. Pengajuan yang belum dibayar tidak masuk total.",
  inventory: "Nilai pemasangan, pemakaian, perbaikan, dan retur stok mengikuti catatan persediaan. Pemakaian tanpa harga ditampilkan tanpa nominal.",
};

router.use(authRequired, (req, res, next) => {
  if (!["OWNER", "ADMIN", "STAFF"].includes(req.user?.role)) return res.status(403).json({ error: "Forbidden" });
  res.set("Cache-Control", "private, no-store");
  next();
});

router.get("/options", async (_req, res) => {
  const [trucks, dates] = await Promise.all([
    prisma.truck.findMany({ select: { id: true, plateNumber: true, brand: true, model: true }, orderBy: { plateNumber: "asc" } }),
    prisma.$queryRaw`
      SELECT DISTINCT EXTRACT(YEAR FROM (date + INTERVAL '7 hours'))::int AS year
      FROM (
        SELECT "expenseDate" AS date FROM "Expense" WHERE "truckId" IS NOT NULL OR "tripId" IS NOT NULL
        UNION ALL SELECT COALESCE("paidAt", "approvedAt") FROM "PurchasePayment"
          WHERE status = 'PAID' AND "supplierBillId" IS NOT NULL AND COALESCE("paidAt", "approvedAt") IS NOT NULL
        UNION ALL SELECT "returnDate" FROM "ExpenseReturn"
        UNION ALL SELECT "installedAt" FROM "TruckSparePartAssignment"
        UNION ALL SELECT "createdAt" FROM "StockMovement" WHERE "toTruckId" IS NOT NULL OR "maintenanceId" IS NOT NULL
      ) vehicle_dates ORDER BY year DESC
    `,
  ]);
  const month = currentMonth();
  res.json({
    trucks, month, years: [...new Set([Number(month.slice(0, 4)), ...dates.map(row => row.year)])].sort((a, b) => b - a),
    views: Object.entries(VIEWS).map(([id, label]) => ({
      id, label, note: viewNotes[id], categories: categoryOptions[id].map(value => ({ value, label: categories[value] })),
    })),
  });
});

async function report(req, res, next) {
  const { truckId, month = currentMonth(), view = "cash", category = "", q = "" } = req.query;
  if (typeof truckId !== "string" || !truckId || truckId.length > 100
    || typeof month !== "string" || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)
    || month > "9999-11"
    || typeof view !== "string" || !Object.hasOwn(VIEWS, view)
    || (category !== "" && !categoryOptions[view].includes(category))
    || typeof q !== "string" || q.length > 160) {
    return res.status(400).json({ error: "Filter laporan tidak valid" });
  }
  const data = await loadReport(prisma, { truckId, month, view, category, q: q.trim() });
  if (!data) return res.status(404).json({ error: "Kendaraan tidak ditemukan" });
  res.locals.report = data;
  next();
}

router.get("/", report, (_req, res) => res.json(res.locals.report));

const headings = ["No.", "Tanggal", "Nomor transaksi", "Kategori", "Keterangan", "Jumlah (Rp)", "Sumber", "Status", "Bukti"];
const statusLabels = { SUBMITTED: "Diajukan", PAID: "Dibayar", APPROVED: "Disetujui" };

function exportRows(data, hideEmpty) {
  let number = 0;
  return data.days.flatMap(day => {
    if (!day.rows.length) return hideEmpty ? [] : [{ values: ["", day.date, "", "", "Tidak ada pengeluaran", 0, "", "", ""] }];
    return [
      ...day.rows.map(row => ({
        values: [++number, day.date, row.number, categories[row.category], row.description,
          row.amount ?? "Harga belum tersedia", row.source, statusLabels[row.status] || "", row.proofFileName || (row.proofUrl ? "Tersedia di ERP" : "")],
      })),
      { subtotal: true, values: ["", day.date, "", "", "Subtotal harian", day.total, "", "", ""] },
    ];
  }).concat({ subtotal: true, values: ["", "", "", "", "Grand total bulanan", data.total, "", "", ""] });
}

function reportLabels(data) {
  return [
    `${data.truck.plateNumber} · ${[data.truck.brand, data.truck.model].filter(Boolean).join(" ") || "Tipe belum tersedia"}`,
    `Periode ${new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${data.month}-01`))}`,
    VIEWS[data.view],
    data.category && `Kategori ${categories[data.category]}`,
    data.q && `Pencarian “${data.q}”`,
  ].filter(Boolean);
}

function printable(data, hideEmpty) {
  const labels = reportLabels(data);
  const rows = exportRows(data, hideEmpty).map(({ subtotal, values }) =>
    `<tr${subtotal ? ' class="subtotal"' : ""}>${values.map((value, index) =>
      `<td${index === 5 ? ' class="right"' : ""}>${esc(index === 5 && typeof value === "number" ? money(value) : value)}</td>`).join("")}</tr>`
  ).join("");
  return documentHtml({
    title: "Pengeluaran per Mobil", subtitle: "CV. Mitra Setia",
    meta: labels.map(esc).join("<br>"), landscape: true,
    styles: "thead{display:table-header-group}tr{break-inside:avoid}td{overflow-wrap:anywhere}.subtotal{background:#eaf4ee;font-weight:bold}",
    body: `<p>${esc(viewNotes[data.view])}</p><table><thead><tr>${headings.map(value => `<th>${esc(value)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>`,
  });
}

router.get("/print", report, (req, res) => sendPrintable(res, printable(res.locals.report, req.query.hideEmpty === "1")));

router.get("/pdf", report, async (req, res) => {
  const puppeteer = require("puppeteer");
  const data = res.locals.report;
  const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox"] });
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setContent(printable(data, req.query.hideEmpty === "1"));
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    res.attachment(`pengeluaran-per-mobil-${data.month}.pdf`).send(Buffer.from(pdf));
  } finally {
    await browser.close();
  }
});

router.get("/excel", report, async (req, res) => {
  const data = res.locals.report;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Pengeluaran per Mobil", {
    pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  sheet.columns = [7, 14, 28, 25, 48, 22, 24, 16, 27].map(width => ({ width }));
  for (const line of ["CV. Mitra Setia · Pengeluaran per Mobil", ...reportLabels(data), viewNotes[data.view]]) {
    const row = sheet.addRow([line]);
    sheet.mergeCells(row.number, 1, row.number, headings.length);
  }
  sheet.getRow(1).font = { bold: true, size: 16, color: { argb: "FF107948" } };
  const header = sheet.addRow(headings);
  sheet.views = [{ state: "frozen", ySplit: header.number }];
  sheet.pageSetup.printTitlesRow = `${header.number}:${header.number}`;
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF107948" } };
  for (const { subtotal, values } of exportRows(data, req.query.hideEmpty === "1")) {
    const row = sheet.addRow(values);
    row.alignment = { vertical: "middle", wrapText: true };
    row.getCell(6).numFmt = '"Rp" #,##0.##';
    if (subtotal) {
      row.font = { bold: true };
      row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF4EE" } };
    }
  }
  const buffer = await workbook.xlsx.writeBuffer();
  res.attachment(`pengeluaran-per-mobil-${data.month}.xlsx`).send(Buffer.from(buffer));
});

module.exports = router;
