const claims = require("../services/orderClaims");
const { splitBossServices, bossLine } = require("../utils/bossServiceShare");
const { refreshAllocatedMovementCosts } = require("../utils/refreshAllocatedMovementCosts");
const { parseJakartaDate, supplierPaymentDate, statementDateKey } = require("../utils/supplierPaymentDate");
const { roundUnitPrice } = require("../utils/unitPrice");
const { addedPpnFor } = require("../utils/supplierBillPpn");
const { randomUUID } = require("node:crypto");
const express = require("express");
const ExcelJS = require("exceljs");
const { prisma } = require("../prisma");
const { authRequired } = require("../middleware/authRequired");
const { requireRole } = require("../middleware/requireRole");
const { SYSTEM_ACCOUNTS, cashCode, postJournal } = require("../services/accounting");
const { esc, num: fmtNum, money, date: fmtDate, documentHtml, sendPrintable } = require("../utils/printDocument");
const { notifyOwnerSafely } = require("../services/ownerNotifications");
const { nextDailyNumber } = require("../utils/documentNumber");
const router = express.Router();
const { isRepairService, allocateServices } = require("../utils/serviceAllocation");
const PERSAUDARAAN_RETREAD_PRICE = 900000;
const isPersaudaraan = supplier => String(supplier?.name || "").trim().toLocaleUpperCase("id-ID") === "PERSAUDARAAN";
const billPricePermissionError = "Hanya Kenneth, Wenny, dan Erwin yang dapat mengubah harga satuan tagihan.";
const supplierBillPriceEditors = new Set(["kenneth@mitrasetia.com", "wenny@mitrasetia.com", "mitra.setiaa40@gmail.com"]);
const canEditSupplierBillPrices = user => supplierBillPriceEditors.has(user.email?.trim().toLowerCase());

async function backfillLegacyConsumptionAllocations(tx, batch) {
  const consumedQty = Math.max(0, Number(batch.receivedQty || 0) - Number(batch.remainingQty || 0));
  const existing = await tx.stockMovementBatchAllocation.aggregate({
    where: { batchId: batch.id },
    _sum: { qty: true },
  });
  let qtyToLink = consumedQty - Number(existing._sum.qty || 0);
  if (qtyToLink <= 0.000001 || batch.unitPrice == null) return;

  const candidates = await tx.stockMovement.findMany({
    where: {
      type: "OUT",
      itemId: batch.itemId,
      fromLocationId: batch.locationId,
      stockUnitId: null,
      maintenanceId: { not: null },
      createdAt: { gte: batch.receivedAt },
      unitPrice: batch.unitPrice,
    },
    include: { batchAllocations: { select: { batchId: true, qty: true } } },
    orderBy: { createdAt: "asc" },
  });
  for (const movement of candidates) {
    if (qtyToLink <= 0.000001) break;
    if (movement.batchAllocations.some(allocation => allocation.batchId === batch.id)) continue;
    const alreadyLinked = movement.batchAllocations.reduce((sum, allocation) => sum + Number(allocation.qty), 0);
    const availableQty = Math.max(0, Number(movement.qty) - alreadyLinked);
    const linkedQty = Math.min(availableQty, qtyToLink);
    if (linkedQty <= 0.000001) continue;
    await tx.stockMovementBatchAllocation.create({ data: { movementId: movement.id, batchId: batch.id, qty: linkedQty } });
    qtyToLink -= linkedQty;
  }
}

const includePO = { supplier: true, request: { include: { maintenance: { include: { truck: true } } } }, requestLinks: { include: { request: { include: { maintenance: { include: { truck: true } } } } } }, cancelledBy: { select: { id: true, name: true, email: true } }, items: { include: { item: true, tireRetread: { include: { stockUnit: true, fromItem: true, toItem: true } }, partRepair: { include: { stockUnit: true } } } }, receipts: { include: { bossPurchaseReceipt: { select: { payload: true } }, items: { include: { purchaseOrderItem: { include: { item: true, purchaseRequestItem: { select: { notes: true } } } }, purchaseReturnItems: { include: { purchaseReturn: true } }, supplierBillItems: { include: { bill: true } } } }, location: true, createdBy: { select: { name: true } }, supplierBillLines: { include: { bill: true } } } }, payments: { include: { createdBy: { select: { name: true } }, approvedBy: { select: { name: true } } } } };

async function syncSupplierPaymentExpense(tx, paymentId, approvedById) {
  const marker = `AUTO_SUPPLIER_PAYMENT:${paymentId}`;
  const existing = await tx.expense.findFirst({ where: { notes: marker } });
  if (existing) return existing;
  const payment = await tx.purchasePayment.findUnique({
    where: { id: paymentId },
    include: {
      supplierBill: {
        include: {
          supplier: true,
          receipts: { include: { receipt: { include: { purchaseOrder: { include: { request: { include: { maintenance: true } } } } } } } },
          repairItems: { include: { movement: { select: { maintenance: { select: { truckId: true } } } } } },
        },
      },
    },
  });
  if (!payment || payment.status !== "PAID" || !payment.supplierBill) return null;
  const truckIds = [...new Set(payment.supplierBill.receipts.map(row => {
    const request = row.receipt?.purchaseOrder?.request;
    return request?.maintenance?.truckId || (request?.purpose === "TRUCK" ? request.truckId : null);
  }).concat(payment.supplierBill.repairItems.map(row => row.movement?.maintenance?.truckId)).filter(Boolean))];
  const bill = payment.supplierBill;
  return tx.expense.create({
    data: {
      status: "APPROVED",
      paymentMethod: ["BANK_TRANSFER", "CASH", "GIRO", "OTHER"].includes(payment.method) ? payment.method : "OTHER",
      accountNumber: payment.method === "GIRO" ? payment.reference : null,
      giroDueAt: payment.method === "GIRO" ? payment.giroDueAt : null,
      amount: payment.amount,
      currency: "IDR",
      category: "SPAREPART",
      reason: `Pembayaran sparepart ${bill.supplier?.name || "supplier"} · ${bill.invoiceNumber}`,
      clientName: bill.supplier?.name || null,
      notes: marker,
      truckId: truckIds.length === 1 ? truckIds[0] : null,
      proofUrl: payment.proofUrl,
      proofFileName: payment.proofFileName,
      proofMimeType: payment.proofMimeType,
      proofSize: payment.proofSize,
      paidAt: payment.paidAt || payment.approvedAt || new Date(),
      proofUploadedById: payment.proofUrl ? payment.createdById : null,
      createdById: payment.createdById,
      approvedById: approvedById || payment.approvedById,
      approvedAt: payment.approvedAt || new Date(),
      expenseDate: payment.paidAt || payment.approvedAt || new Date(),
    },
  });
}

router.use(authRequired, requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"));
router.use(require("./purchaseReturns"));

router.patch("/receipts/:id/correction", requireRole("OWNER"), async (req, res) => {
  const { correctReceipt, CorrectionError } = require("../services/receiptCorrection");
  try {
    const result = await prisma.$transaction(tx => correctReceipt(tx, req.params.id, req.body || {}, req.user.id),
      { isolationLevel: "Serializable", timeout: 30000 });
    res.json(result);
  } catch (error) {
    if (error instanceof CorrectionError) return res.status(400).json({ error: error.message });
    if (error.code === "P2034") return res.status(409).json({ error: "Data berubah. Muat ulang penerimaan." });
    console.error("Koreksi penerimaan gagal", error.code || error.name);
    res.status(500).json({ error: "Koreksi gagal. Tidak ada perubahan yang disimpan." });
  }
});
router.get("/receipts/proof-search", async (req, res) => {
  const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const offset = Number(req.query.offset ?? 0);
  if (!query || query.length > 255 || !Number.isSafeInteger(offset) || offset < 0) {
    return res.status(400).json({ error: "Masukkan nama file bukti yang valid (maksimal 255 karakter)." });
  }

  const pageSize = 12;
  // Treat SQL LIKE wildcards in filenames as literal characters.
  const fileName = query.replace(/[\\%_]/g, "\\$&");
  const rows = await prisma.goodsReceipt.findMany({
    where: {
      deliveryNoteFileName: { contains: fileName, mode: "insensitive" },
      deliveryNoteProofUrl: { not: null },
    },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    skip: offset,
    take: pageSize + 1,
    select: {
      id: true,
      number: true,
      receivedAt: true,
      deliveryNoteFileName: true,
      deliveryNoteProofUrl: true,
      purchaseOrder: { select: { number: true, supplier: { select: { name: true } } } },
    },
  });
  res.json({ items: rows.slice(0, pageSize), hasMore: rows.length > pageSize });
});

router.get("/overview", async (req, res) => {
  const [requests, orders, suppliers, locations, items, retreadingUnits, repairingUnits, bills, trucks, nonSerializedRepairs, nonSerializedRepairReceipts, directRetreadReceipts] = await Promise.all([
    prisma.purchaseRequest.findMany({ include: { maintenance: { include: { truck: true } }, damageProofs: true, items: { include: { item: true, tireRetread: { include: { stockUnit: true, fromItem: true, toItem: true } }, partRepair: { include: { stockUnit: true } } } }, createdBy: { select: { name: true } }, approvedBy: { select: { name: true } } }, orderBy: { createdAt: "desc" } }),
    prisma.purchaseOrder.findMany({ include: includePO, orderBy: { createdAt: "desc" } }),
    prisma.supplier.findMany({ orderBy: { name: "asc" } }), prisma.inventoryLocation.findMany({ orderBy: { name: "asc" } }), prisma.item.findMany({ orderBy: { name: "asc" } }),
    prisma.stockUnit.findMany({
      where: { status: "RETREADING", tireRetreads: { some: { status: "SENT" } } },
      include: {
        item: true,
        tireRetreads: {
          where: { status: "SENT" },
          include: { toItem: true, supplier: true },
          orderBy: { sentAt: "desc" },
          take: 1,
        },
      },
      orderBy: { updatedAt: "asc" },
    }),
    prisma.stockUnit.findMany({
      where: { status: "REPAIRING", partRepairs: { some: { status: "SENT", purchaseRequestItems: { none: { request: { status: { notIn: ["REJECTED", "CANCELLED"] } } } } } } },
      include: { item: true, partRepairs: { where: { status: "SENT", purchaseRequestItems: { none: { request: { status: { notIn: ["REJECTED", "CANCELLED"] } } } } }, include: { supplier: true, maintenance: { include: { truck: true } } }, orderBy: { sentAt: "desc" }, take: 1 } },
      orderBy: { updatedAt: "asc" },
    }),
    prisma.supplierBill.findMany({
      include: {
        supplier: true,
        receipts: { include: { receipt: { include: { purchaseOrder: true } } } },
        items: { include: { receiptItem: { include: { purchaseOrderItem: { include: { item: true } }, receipt: true } } } },
        repairItems: { include: { movement: { include: { item: true, maintenance: { include: { truck: true } } } } } },
        attachments: true,
        payments: { include: { createdBy: { select: { name: true } }, approvedBy: { select: { name: true } } } },
      },
      orderBy: { invoiceDate: "desc" },
    }),
    prisma.truck.findMany({ orderBy: { plateNumber: "asc" }, select: { id: true, plateNumber: true, brand: true, model: true } }),
    prisma.stockMovement.findMany({
      where: { type: "ADJUST", stockUnitId: null, note: { startsWith: "NON_SERIAL_REPAIR_OF:" } },
      include: { item: true, maintenance: { include: { truck: true } }, fromTruck: true, toLocation: true, createdBy: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.stockMovement.findMany({
      where: { type: "IN", stockUnitId: null, note: { startsWith: "REPAIR_SECOND_OF:" } },
      select: { id: true, qty: true, unitPrice: true, totalCost: true, note: true, createdAt: true, item: true, toLocation: true, createdBy: { select: { name: true } }, repairReceiptProof: { select: repairReceiptProofFields }, supplierBillRepairItem: { include: { bill: true } } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.stockMovement.findMany({
      where: { type: "IN", stockUnitId: { not: null }, note: { startsWith: "Ban selesai dimasak" } },
      include: {
        item: true,
        toLocation: true,
        createdBy: { select: { name: true } },
        supplierBillRepairItem: { include: { bill: true } },
        stockUnit: {
          select: {
            serialNumber: true,
            tireRetreads: {
              where: { status: "COMPLETED", purchaseOrderItems: { none: {} } },
              select: { supplierId: true, supplier: true, completedAt: true },
              orderBy: { completedAt: "desc" },
              take: 1,
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  const repairReceiptsByMovement = nonSerializedRepairReceipts.reduce((map, receipt) => {
    const movementId = String(receipt.note || "").match(/^REPAIR_SECOND_OF:([^ ·]+)/)?.[1];
    if (!movementId) return map;
    const rows = map.get(movementId) || [];
    rows.push(receipt);
    map.set(movementId, rows);
    return map;
  }, new Map());
  const suppliersById = new Map(suppliers.map(supplier => [supplier.id, supplier]));
  const nonSerializedRepairQueue = nonSerializedRepairs.map((repair) => {
    const receipts = repairReceiptsByMovement.get(repair.id) || [];
    const receivedQty = receipts.reduce((sum, receipt) => sum + Number(receipt.qty || 0), 0);
    const encodedVendor = String(repair.note || "").match(/REPAIR_VENDOR:([^ ·]+)/)?.[1];
    let repairVendor = "Belum ditentukan";
    try { if (encodedVendor) repairVendor = decodeURIComponent(encodedVendor); } catch { repairVendor = encodedVendor || repairVendor; }
    const repairSupplierId = String(repair.note || "").match(/REPAIR_SUPPLIER_ID:([^ ·]+)/)?.[1] || null;
    const repairSupplier = repairSupplierId ? suppliersById.get(repairSupplierId) || null : null;
    return { ...repair, repairSupplierId, repairSupplier, repairVendor: repairSupplier?.name || repairVendor, receipts, receivedQty, remainingQty: Math.max(0, Number(repair.qty) - receivedQty), status: receivedQty >= Number(repair.qty) ? "COMPLETED" : receivedQty > 0 ? "PARTIALLY_RECEIVED" : "SENT" };
  });
  const repairBillCandidates = nonSerializedRepairQueue.flatMap(repair => repair.receipts.map(receipt => ({
    ...receipt,
    repairSourceId: repair.id,
    repairSupplierId: repair.repairSupplierId,
    repairSupplier: repair.repairSupplier,
    repairVendor: repair.repairVendor,
    maintenance: repair.maintenance,
  }))).filter(receipt => receipt.repairSupplierId);
  const directRetreadReceiptRows = directRetreadReceipts.map(receipt => {
    const retread = receipt.stockUnit?.tireRetreads?.[0];
    return {
      ...receipt,
      repairSupplierId: retread?.supplierId || null,
      repairSupplier: retread?.supplier || null,
      repairVendor: retread?.supplier?.name || "Vendor masak ban",
      retreadSerialNumber: receipt.stockUnit?.serialNumber || null,
      isDirectRetread: true,
    };
  }).filter(receipt => receipt.repairSupplierId);
  for (const order of orders) {
    for (const receipt of order.receipts) {
      if (!receipt.bossPurchaseReceipt) continue;
      for (const item of receipt.items) {
        const line = bossLine(receipt, item);
        item.serviceShare = line?.serviceShare;
        item.sharedService = line?.shared;
      }
      delete receipt.bossPurchaseReceipt;
    }
  }
  res.json({ ok: true, requests, orders, suppliers, locations, items: items.filter(item => !isRepairService(item)), retreadingUnits, repairingUnits, bills, trucks, nonSerializedRepairQueue, directRetreadReceipts: directRetreadReceiptRows, repairBillCandidates, canEditSupplierBillPrices: canEditSupplierBillPrices(req.user) });
});

const repairReceiptProofFields = { id: true, fileName: true, mimeType: true };
const repairPhotoTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

async function findRepairReceiptProof(tx, proofId) {
  if (proofId == null || proofId === "") return null;
  if (typeof proofId !== "string" || proofId.length > 100) throw new Error("Foto bukti penerimaan tidak valid");
  const proof = await tx.storedFile.findUnique({ where: { id: proofId }, select: repairReceiptProofFields });
  if (!proof || !repairPhotoTypes.has(proof.mimeType)) throw new Error("Foto bukti penerimaan tidak ditemukan atau formatnya tidak didukung");
  return proof.id;
}

async function receiveNonSerializedRepair(tx, { movementId, qty, unitPrice, locationId, notes, userId, repairReceiptProofId }) {
  const repair = await tx.stockMovement.findFirst({ where: { id: movementId, type: "ADJUST", stockUnitId: null, note: { startsWith: "NON_SERIAL_REPAIR_OF:" } }, include: { item: true, maintenance: true } });
  if (!repair) throw new Error("Data perbaikan non-serial tidak ditemukan");
  const priorReceipts = await tx.stockMovement.aggregate({ where: { type: "IN", stockUnitId: null, note: { startsWith: `REPAIR_SECOND_OF:${repair.id}` } }, _sum: { qty: true } });
  const remainingQty = Number(repair.qty) - Number(priorReceipts._sum.qty || 0);
  if (qty > remainingQty + 0.000001) throw new Error(`Maksimal penerimaan ${repair.item.name}: ${remainingQty} ${repair.item.unit}`);
  const totalCost = Math.round(qty * unitPrice);
  const isManualRepairItem = String(repair.note || "").includes("MANUAL_REPAIR_ITEM:TRUE");
  if (isManualRepairItem) {
    return tx.stockMovement.create({
      data: {
        type: "IN", itemId: repair.itemId, qty, unitPrice, totalCost,
        note: `REPAIR_SECOND_OF:${repair.id} · MANUAL_REPAIR_COMPLETED · Pekerjaan ${repair.item.name} selesai${notes ? ` · ${notes}` : ""}`,
        createdById: userId, toLocationId: locationId, maintenanceId: repair.maintenanceId, repairReceiptProofId,
      },
    });
  }
  const secondSku = repair.item.sku.endsWith("_SECOND") ? repair.item.sku : `${repair.item.sku}_SECOND`;
  let secondItem = await tx.item.findUnique({ where: { sku: secondSku } });
  if (!secondItem) secondItem = await tx.item.create({ data: { sku: secondSku, name: `${repair.item.name} (SECOND)`, unit: repair.item.unit, isSerialized: false, category: repair.item.category } });
  if (secondItem.isSerialized) throw new Error(`Item ${secondSku} harus berupa barang non-serial`);
  await tx.inventoryStock.upsert({ where: { itemId_locationId: { itemId: secondItem.id, locationId } }, create: { itemId: secondItem.id, locationId, qty }, update: { qty: { increment: qty } } });
  await tx.inventoryBatch.create({ data: { itemId: secondItem.id, locationId, receivedQty: qty, remainingQty: qty, unitPrice, receivedAt: new Date() } });
  return tx.stockMovement.create({ data: { type: "IN", itemId: secondItem.id, qty, unitPrice, totalCost, note: `REPAIR_SECOND_OF:${repair.id} · Hasil perbaikan ${repair.item.sku} menjadi ${secondSku}${notes ? ` · ${notes}` : ""}`, createdById: userId, toLocationId: locationId, maintenanceId: repair.maintenanceId, repairReceiptProofId } });
}

router.post("/repairs/non-serialized/receive-batch", async (req, res) => {
  try {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const locationId = String(req.body?.locationId || "");
    const notes = String(req.body?.notes || "").trim();
    if (!items.length) throw new Error("Pilih minimal satu hasil perbaikan");
    if (!locationId) throw new Error("Lokasi penerimaan wajib dipilih");
    const prepared = items.map((row) => ({ movementId: String(row.movementId || ""), qty: Number(row.qty), unitPrice: roundUnitPrice(row.unitPrice) }));
    if (prepared.some(row => !row.movementId || !Number.isFinite(row.qty) || row.qty <= 0 || !Number.isFinite(row.unitPrice) || row.unitPrice <= 0)) throw new Error("Jumlah dan harga perbaikan setiap barang wajib diisi");
    const receipts = await prisma.$transaction(async tx => {
      const location = await tx.inventoryLocation.findUnique({ where: { id: locationId }, select: { id: true } });
      if (!location) throw new Error("Lokasi Inventory tidak ditemukan");
      const repairs = await tx.stockMovement.findMany({ where: { id: { in: prepared.map(row => row.movementId) } }, select: { id: true, note: true } });
      if (repairs.length !== prepared.length) throw new Error("Sebagian data perbaikan tidak ditemukan");
      const vendors = new Set(repairs.map(repair => String(repair.note || "").match(/REPAIR_SUPPLIER_ID:([^ ·]+)/)?.[1] || String(repair.note || "").match(/REPAIR_VENDOR:([^ ·]+)/)?.[1] || "LEGACY"));
      if (vendors.size !== 1) throw new Error("Checklist hanya boleh berisi barang dari tempat perbaikan yang sama");
      const repairReceiptProofId = await findRepairReceiptProof(tx, req.body?.repairReceiptProofId);
      const created = [];
      for (const row of prepared) created.push(await receiveNonSerializedRepair(tx, { ...row, locationId, notes, userId: req.user.id, repairReceiptProofId }));
      return created;
    }, { timeout: 30000 });
    res.status(201).json({ ok: true, receipts });
  } catch (error) { res.status(400).json({ error: error.message || "Gagal menerima hasil perbaikan gabungan" }); }
});

router.post("/repairs/non-serialized/:movementId/receive", async (req, res) => {
  try {
    const movementId = String(req.params.movementId || "");
    const qty = Number(req.body?.qty);
    const unitPrice = roundUnitPrice(req.body?.unitPrice);
    const locationId = String(req.body?.locationId || "");
    const notes = String(req.body?.notes || "").trim();
    if (!movementId || !Number.isFinite(qty) || qty <= 0) return res.status(400).json({ error: "Jumlah penerimaan wajib lebih dari 0" });
    if (!Number.isFinite(unitPrice) || unitPrice <= 0) return res.status(400).json({ error: "Harga perbaikan per unit wajib lebih dari Rp0" });
    if (!locationId) return res.status(400).json({ error: "Lokasi penerimaan wajib dipilih" });

    const receipt = await prisma.$transaction(async (tx) => {
      const location = await tx.inventoryLocation.findUnique({ where: { id: locationId }, select: { id: true } });
      if (!location) throw new Error("Lokasi Inventory tidak ditemukan");
      const repairReceiptProofId = await findRepairReceiptProof(tx, req.body?.repairReceiptProofId);
      return receiveNonSerializedRepair(tx, { movementId, qty, unitPrice, locationId, notes, userId: req.user.id, repairReceiptProofId });
    });
    res.status(201).json({ ok: true, receipt });
  } catch (error) {
    res.status(400).json({ error: error.message || "Gagal menerima hasil perbaikan" });
  }
});
router.get("/repairs/non-serialized/receipts/:id/print", async (req, res) => {
  const receipt = await prisma.stockMovement.findFirst({
    where: { id: req.params.id, type: "IN", stockUnitId: null, note: { startsWith: "REPAIR_SECOND_OF:" } },
    include: { item: true, toLocation: true, createdBy: { select: { name: true } },
      maintenance: { include: { truck: true } }, repairReceiptProof: { select: repairReceiptProofFields } },
  });
  const sourceId = receipt?.note.match(/^REPAIR_SECOND_OF:([^ ·]+)/)?.[1];
  if (!sourceId) return res.status(404).json({ error: "Penerimaan jasa perbaikan tidak ditemukan" });
  const repair = await prisma.stockMovement.findFirst({
    where: { id: sourceId, type: "ADJUST", note: { startsWith: "NON_SERIAL_REPAIR_OF:" } },
    include: { item: true, fromTruck: true },
  });
  const encodedVendor = repair?.note.match(/REPAIR_VENDOR:([^ ·]+)/)?.[1];
  let vendor = encodedVendor || "—";
  try { vendor = decodeURIComponent(vendor); } catch { /* Legacy notes can contain unescaped percent signs. */ }
  const supplierId = repair?.note.match(/REPAIR_SUPPLIER_ID:([^ ·]+)/)?.[1];
  const supplier = supplierId ? await prisma.supplier.findUnique({ where: { id: supplierId }, select: { name: true } }) : null;
  const unit = repair?.item.unit || receipt.item.unit;
  sendPrintable(res, documentHtml({
    title: "BUKTI PENERIMAAN JASA PERBAIKAN",
    subtitle: receipt.maintenance?.number || "",
    meta: `Tanggal terima: ${fmtDate(receipt.createdAt, true)}`,
    body: `<div class="summary"><div class="box">Tempat perbaikan<b>${esc(supplier?.name || vendor)}</b></div><div class="box">Armada<b>${esc(receipt.maintenance?.truck?.plateNumber || repair?.fromTruck?.plateNumber || "—")}</b></div><div class="box">Lokasi penerimaan<b>${esc(receipt.toLocation?.name || "—")}</b></div></div>
    <table><thead><tr><th>Pekerjaan / Barang</th><th class="right">Diterima</th><th class="right">Harga/Unit</th><th class="right">Total</th></tr></thead><tbody><tr><td>${esc(repair?.item.name || receipt.item.name)}</td><td class="right">${fmtNum(receipt.qty)} ${esc(unit)}</td><td class="right">${receipt.unitPrice == null ? "—" : money(receipt.unitPrice)}</td><td class="right">${receipt.totalCost == null ? "—" : money(receipt.totalCost)}</td></tr></tbody></table>
    ${receipt.repairReceiptProof ? `<p>Bukti foto: ${esc(receipt.repairReceiptProof.fileName)}</p>` : ""}
    <div class="signatures"><div>Tempat perbaikan</div><div>Penerima${receipt.createdBy?.name ? ` · ${esc(receipt.createdBy.name)}` : ""}</div><div>Diperiksa oleh</div></div>`,
  }));
});

router.post("/orders/export", async (req, res) => {
  const { ids } = req.body || {};
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string" || !id.trim())) {
    return res.status(400).json({ error: "Pilih pesanan untuk diekspor" });
  }
  const orderIds = [...new Set(ids)];
  try {
    const orders = await prisma.purchaseOrder.findMany({
      where: { id: { in: orderIds } },
      include: {
        supplier: { select: { name: true } },
        request: { select: { number: true } },
        requestLinks: { include: { request: { select: { number: true } } } },
        items: { include: { item: { select: { sku: true, name: true, unit: true } } } },
      },
    });
    if (orders.length !== orderIds.length) return res.status(404).json({ error: "Sebagian pesanan tidak ditemukan. Muat ulang daftar lalu coba lagi." });

    const workbook = new ExcelJS.Workbook();
    const summary = workbook.addWorksheet("Pesanan");
    const details = workbook.addWorksheet("Rincian Barang");
    summary.columns = [
      { header: "No. PO", width: 25 }, { header: "Tanggal PO", width: 16 },
      { header: "Supplier", width: 35 }, { header: "No. Permintaan", width: 38 },
      { header: "Status", width: 24 }, { header: "Subtotal", width: 18 },
      { header: "Pajak", width: 16 }, { header: "Ongkir", width: 16 },
      { header: "Diskon", width: 16 }, { header: "Total PO", width: 18 },
    ];
    details.columns = [
      { header: "No. PO", width: 25 }, { header: "SKU", width: 25 },
      { header: "Barang", width: 42 }, { header: "Satuan", width: 12 },
      { header: "Dipesan", width: 14 }, { header: "Diterima", width: 14 },
      { header: "Sisa", width: 14 }, { header: "Harga Satuan", width: 18 },
      { header: "Total Baris", width: 18 },
    ];
    const statusLabels = {
      DRAFT: "Draft", APPROVED: "Disetujui", REJECTED: "Ditolak", CANCELLED: "Dibatalkan",
      SENT_TO_SUPPLIER: "Dikirim ke supplier", PARTIALLY_RECEIVED: "Diterima sebagian", FULLY_RECEIVED: "Diterima penuh",
    };
    const orderById = new Map(orders.map(order => [order.id, order]));
    for (const id of orderIds) {
      const order = orderById.get(id);
      const requests = order.requestLinks.length ? order.requestLinks.map(link => link.request.number) : [order.request.number];
      const subtotal = order.items.reduce((sum, item) => sum + item.qty * item.unitPrice, 0);
      const date = new Date(order.createdAt.getTime() + 7 * 60 * 60 * 1000);
      date.setUTCHours(0, 0, 0, 0);
      summary.addRow([order.number, date, order.supplier.name, requests.join(", "), statusLabels[order.status] || order.status,
        subtotal, order.tax, order.shippingCost, order.discount, subtotal + order.tax + order.shippingCost - order.discount]);
      for (const line of order.items) {
        details.addRow([order.number, line.item.sku, line.item.name, line.item.unit, line.qty, line.receivedQty,
          Math.max(0, line.qty - line.receivedQty), line.unitPrice, line.qty * line.unitPrice]);
      }
    }
    summary.getColumn(2).numFmt = "dd/mm/yyyy";
    for (const column of [6, 7, 8, 9, 10]) summary.getColumn(column).numFmt = '"Rp" #,##0.##';
    for (const column of [8, 9]) details.getColumn(column).numFmt = '"Rp" #,##0.##';
    for (const sheet of [summary, details]) {
      sheet.views = [{ state: "frozen", ySplit: 1 }];
      sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: sheet.rowCount, column: sheet.columnCount } };
      sheet.getRow(1).font = { bold: true };
      sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF4EE" } };
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return res.attachment("pesanan-pembelian.xlsx").send(Buffer.from(buffer));
  } catch (error) {
    console.error("Gagal mengekspor pesanan pembelian", error);
    return res.status(500).json({ error: "Gagal mengekspor pesanan pembelian" });
  }
});

router.get("/orders/:id/print", async (req, res) => {
  const po = await prisma.purchaseOrder.findUnique({ where: { id: req.params.id }, include: includePO });
  if (!po) return res.status(404).json({ error: "Purchase Order tidak ditemukan" });
  const subtotal = po.items.reduce((sum, item) => sum + Number(item.qty) * Number(item.unitPrice), 0);
  const total = subtotal + Number(po.tax) + Number(po.shippingCost) - Number(po.discount);
  const rows = po.items.map((item, index) => `<tr><td class="center">${index + 1}</td><td>${esc(item.item.sku)}</td><td>${esc(item.item.name)}</td><td class="right">${fmtNum(item.qty)}</td><td>${esc(item.item.unit)}</td><td class="right">${money(item.unitPrice)}</td><td class="right">${money(Number(item.qty) * Number(item.unitPrice))}</td></tr>`).join("");
  sendPrintable(res, documentHtml({
    title: "PURCHASE ORDER",
    subtitle: po.number,
    meta: `Status: ${esc(po.status)}<br>Tanggal: ${fmtDate(po.createdAt)}${po.status === "CANCELLED" ? `<br>Dibatalkan: ${fmtDate(po.cancelledAt, true)}<br>Alasan: ${esc(po.cancellationReason || "-")}` : ""}`,
    body: `<div class="summary"><div class="box">Supplier<b>${esc(po.supplier.name)}</b><span>${esc(po.supplier.address || "-")}</span></div><div class="box">Pengiriman<b>${esc(po.deliveryAddress || "-")}</b><span>Estimasi: ${fmtDate(po.estimatedArrival)}</span></div><div class="box">Termin<b>${esc(po.paymentTerms || "-")}</b><span>PR: ${esc((po.requestLinks?.length ? po.requestLinks.map(link => link.request.number) : [po.request?.number]).filter(Boolean).join(", ") || "-")}</span></div></div><table><thead><tr><th>No</th><th>SKU</th><th>Barang</th><th class="right">Qty</th><th>Satuan</th><th class="right">Harga</th><th class="right">Jumlah</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td colspan="6" class="right">Subtotal</td><td class="right">${money(subtotal)}</td></tr><tr><td colspan="6" class="right">Ongkir + Pajak - Diskon</td><td class="right">${money(Number(po.shippingCost) + Number(po.tax) - Number(po.discount))}</td></tr><tr><td colspan="6" class="right"><b>TOTAL</b></td><td class="right"><b>${money(total)}</b></td></tr></tfoot></table><div class="signatures"><div>Dibuat oleh</div><div>Supplier</div><div>Disetujui oleh</div></div>`,
  }));
});
router.get("/receipts/monthly/print", async (req, res) => {
  const supplierId = String(req.query.supplierId || "").trim();
  const month = String(req.query.month || "").trim();
  const from = String(req.query.from || "").trim();
  const to = String(req.query.to || "").trim();
  const match = /^([1-9]\d{3})-(0[1-9]|1[0-2])$/.exec(month);
  const parseDay = value => {
    if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)) return null;
    const day = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(+day) && day.toISOString().slice(0, 10) === value
      ? new Date(`${value}T00:00:00+07:00`)
      : null;
  };
  const firstDay = parseDay(from);
  const lastDay = parseDay(to);
  const useRange = Boolean(from || to);
  if (!supplierId || (useRange ? !firstDay || !lastDay || firstDay > lastDay : !match)) {
    return res.status(400).json({ error: "Pilih supplier dan periode penerimaan yang valid." });
  }
  const start = useRange ? firstDay : new Date(`${month}-01T00:00:00+07:00`);
  const end = useRange ? new Date(+lastDay + 86400000) : new Date(Date.UTC(Number(match[1]), Number(match[2]), 1, -7));
  const [supplier, receipts] = await Promise.all([
    prisma.supplier.findUnique({ where: { id: supplierId }, select: { name: true } }),
    prisma.goodsReceipt.findMany({
      where: { receivedAt: { gte: start, lt: end }, purchaseOrder: { supplierId }, items: { some: {} } },
      orderBy: [{ receivedAt: "asc" }, { number: "asc" }],
      include: {
        purchaseOrder: { select: { number: true } },
        location: { select: { name: true } },
        items: { orderBy: { id: "asc" }, include: { purchaseOrderItem: { include: { item: true } } } },
      },
    }),
  ]);
  if (!supplier) return res.status(404).json({ error: "Supplier tidak ditemukan." });
  if (!receipts.length) return res.status(404).json({ error: "Tidak ada barang yang diterima dari supplier ini pada periode tersebut." });

  const period = useRange
    ? `${fmtDate(start)} – ${fmtDate(lastDay)}`
    : new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "Asia/Jakarta" }).format(start);
  const groups = new Map();
  for (const receipt of receipts) {
    const deliveryNote = receipt.deliveryNote?.trim();
    const key = deliveryNote ? `sj:${deliveryNote.toLocaleLowerCase("id-ID")}` : `gr:${receipt.number}`;
    if (!groups.has(key)) groups.set(key, { deliveryNote, receipts: [] });
    groups.get(key).receipts.push(receipt);
  }

  let total = 0;
  const sections = [...groups.values()].map(({ deliveryNote, receipts: groupReceipts }, index) => {
    const title = deliveryNote ? `Surat jalan ${deliveryNote}` : `Tanpa surat jalan · ${groupReceipts[0].number}`;
    const receiptNumbers = groupReceipts.map(receipt => receipt.number).join(", ");
    const dates = [...new Set(groupReceipts.map(receipt => fmtDate(receipt.receivedAt)))].join(", ");
    const orders = [...new Set(groupReceipts.map(receipt => receipt.purchaseOrder.number))].join(", ");
    const locations = [...new Set(groupReceipts.map(receipt => receipt.location?.name).filter(Boolean))].join(", ");
    let subtotal = 0;
    const rows = groupReceipts.flatMap(receipt => receipt.items).map((line, index) => {
      const orderItem = line.purchaseOrderItem;
      const returned = line.condition === "RETURNED_TO_SUPPLIER" ? line.qty : line.returnedQty;
      const quantity = Math.max(0, line.qty - returned);
      const gross = line.originalAmount ?? Math.round(line.qty * (line.originalUnitPrice ?? orderItem.unitPrice));
      const net = gross - Math.round(gross * (line.discountBps || 0) / 10000);
      const price = net / line.qty;
      const amount = Math.round(net * quantity / line.qty);
      subtotal += amount;
      return `<tr><td class="center">${index + 1}</td><td>${esc(orderItem.item.sku)}</td><td>${esc(orderItem.item.name)}</td><td class="right">${fmtNum(line.qty)}</td><td class="right">${fmtNum(returned)}</td><td>${esc(line.purchaseUnit || orderItem.item.unit)}</td><td class="right">${money(price)}</td><td class="right">${money(amount)}</td></tr>`;
    }).join("");
    total += subtotal;
    const periodTotal = index === groups.size - 1
      ? `<tr><th colspan="7" class="right">Total nilai penerimaan periode</th><th class="right">${money(total)}</th></tr>`
      : "";
    return `<section class="receipt-slip"><div class="receipt-slip-heading"><div class="muted">MITRA SETIA ERP · ${esc(supplier.name)} · ${index + 1}/${groups.size}</div><h2 style="font-size:14px;margin:0 0 4px">${esc(title)}</h2><div class="muted">${esc(receiptNumbers)} · ${esc(dates)}<br>PO ${esc(orders)} · ${esc(locations || "-")}</div><div class="muted">Periode ${esc(period)} · Nilai bersih setelah retur, sebelum penyesuaian tagihan</div></div><table><thead><tr><th>No</th><th>SKU</th><th>Barang</th><th class="right">Diterima</th><th class="right">Retur</th><th>Satuan</th><th class="right">Harga satuan</th><th class="right">Nilai bersih</th></tr></thead><tbody>${rows}<tr><th colspan="7" class="right">Subtotal penerimaan</th><th class="right">${money(subtotal)}</th></tr>${periodTotal}</tbody></table></section>`;
  }).join("");
  sendPrintable(res, documentHtml({
    title: "LAPORAN PENERIMAAN SPAREPART",
    subtitle: supplier.name,
    meta: `${esc(period)}<br>${receipts.length} penerimaan`,
    styles: `
      .receipt-slip { margin: 20px 0; }
      .receipt-slip-heading { break-after: avoid; line-height: 1.5; }
      @media print {
        body > header, .receipt-report-note { display: none; }
        .receipt-slip {
          box-sizing: border-box;
          min-height: 131mm;
          margin: 0;
          padding: 4mm 0;
          break-inside: avoid-page;
        }
        .receipt-slip:nth-child(even) { border-top: 1px dashed #85948b; }
        .receipt-slip:nth-child(2n+3) { page-break-before: always; break-before: page; }
        .receipt-slip table { margin-top: 6px; }
        .receipt-slip th, .receipt-slip td { padding: 4px 5px; overflow-wrap: anywhere; }
        .receipt-slip tr { break-inside: avoid; }
      }
    `,
    body: `<p class="muted receipt-report-note">Nilai bersih dihitung dari jumlah diterima dikurangi retur, dengan harga saat penerimaan atau harga PO. Nilai ini sebelum penyesuaian tagihan.</p><div class="receipt-slips">${sections}</div>`,
  }));
});
function exclusivePpnRows(total) {
  const ppn = addedPpnFor(total);
  return [
    ["Jumlah harga", total],
    ["DPP Nilai Lain (11/12 × Jumlah Harga)", total * 11 / 12],
    ["PPN (12% × DPP Nilai Lain)", ppn],
    ["Total akhir", total + ppn],
  ];
}

function receiptTotalRows(rows) {
  return rows.map(([label, value]) => `<tr><th colspan="7" scope="row" class="right">${label}</th><td class="right">${money(value || 0)}</td></tr>`).join("");
}

function receiptPriceTable(receipts, ppnMode) {
  let subtotal = 0;
  let itemDiscounts = 0;
  let taxableTotal = 0;
  let hasPpn = false;
  let legacyDiscount = 0;
  let index = 0;
  const rows = receipts.flatMap(receipt => {
    let receiptTaxable = 0;
    let receiptNet = 0;
    let originalNet = 0;
    const lines = receipt.items.map(row => {
      const item = row.purchaseOrderItem.item;
      const price = row.originalUnitPrice ?? row.purchaseOrderItem.unitPrice;
      const original = row.originalAmount ?? Math.round(row.qty * (price ?? 0));
      const discountBps = row.discountBps ?? 0;
      originalNet += original - Math.round(original * discountBps / 10000);
      const qty = row.condition === "RETURNED_TO_SUPPLIER" ? 0 : row.qty - (row.returnedQty || 0);
      if (qty <= 0) return "";
      const amount = qty === row.qty ? original : Math.round(original * qty / row.qty);
      const net = Math.round((original - Math.round(original * discountBps / 10000)) * qty / row.qty);
      const itemDiscount = amount - net;
      subtotal += amount;
      itemDiscounts += itemDiscount;
      receiptNet += net;
      if (row.includesPpn !== false) {
        hasPpn = true;
        receiptTaxable += net;
      }
      return `<tr><td class="center">${++index}</td><td>${esc(item.sku)}</td><td>${esc(item.name)}</td><td class="right">${fmtNum(qty)}</td><td>${esc(row.purchaseUnit || item.unit)}</td><td class="right">${money(price ?? 0)}</td><td class="right">${fmtNum(discountBps / 100)}%</td><td class="right">${money(net)}</td></tr>`;
    });
    const savedDiscount = originalNet > 0 ? Math.round((receipt.discount ?? 0) * receiptNet / originalNet) : 0;
    legacyDiscount += savedDiscount;
    taxableTotal += receiptTaxable - (receiptNet > 0 ? Math.round(savedDiscount * (receiptTaxable / receiptNet)) : 0);
    return lines;
  }).join("");
  const total = subtotal - itemDiscounts - legacyDiscount;
  const ppn = Math.round(taxableTotal * 11 / 111);
  const summaryRows = ppnMode === "exclusive" ? exclusivePpnRows(total) : [
    ["Subtotal", subtotal],
    [legacyDiscount ? "Diskon" : "Diskon barang", -(itemDiscounts + legacyDiscount)],
    ...(ppnMode !== "hidden" && hasPpn ? [["Harga sebelum PPN", total - ppn], ["PPN", ppn]] : []),
    ["Total akhir", total],
  ];
  const summary = receiptTotalRows(summaryRows);
  return `<table><thead><tr><th>No</th><th>SKU</th><th>Barang</th><th class="right">Diterima</th><th>Satuan</th><th class="right">Harga/Unit</th><th class="right">Diskon</th><th class="right">Total</th></tr></thead><tbody>${rows || '<tr><td colspan="8" class="center">Semua barang sudah diretur ke supplier.</td></tr>'}</tbody><tfoot>${summary}</tfoot></table>`;
}

const receiptHalfPageStyles = `
  header { gap: 12px; padding-bottom: 6px; margin-bottom: 8px; }
  .brand { font-size: 15px; }
  .title { font-size: 16px; margin-top: 2px; }
  .meta { line-height: 1.35; }
  .summary { gap: 6px; margin: 7px 0; }
  .box { padding: 5px 7px; overflow-wrap: anywhere; }
  .box b { font-size: 12px; margin-top: 2px; }
  table { margin-top: 6px; }
  th, td { padding: 3px 5px; overflow-wrap: anywhere; }
  .receipt-handwritten-note td { height: 10mm; }
  .signatures { margin-top: 12px; gap: 18px; break-inside: avoid; }
  .signatures div:after { margin: 27px 8px 0; }
  @media print {
    thead { display: table-header-group; }
    tfoot { display: table-row-group; }
    tr { break-inside: avoid; }
  }
`;

router.get("/receipts/group/print", async (req, res) => {
  const ids = [...new Set(String(req.query.ids || "").split(",").map(id => id.trim()).filter(Boolean))];
  if (!ids.length) return res.status(400).json({ error: "Penerimaan barang wajib dipilih" });
  const receipts = await prisma.goodsReceipt.findMany({
    where: { id: { in: ids } },
    include: { purchaseOrder: { include: { supplier: true } }, items: { include: { purchaseOrderItem: { include: { item: true } } } } },
    orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
  });
  if (receipts.length !== ids.length) return res.status(404).json({ error: "Sebagian penerimaan barang tidak ditemukan" });
  if (new Set(receipts.map(receipt => receipt.purchaseOrder.supplierId)).size !== 1) return res.status(400).json({ error: "Penerimaan gabungan harus berasal dari supplier yang sama" });
  const first = receipts[0];
  sendPrintable(res, documentHtml({
    title: "BUKTI PENERIMAAN BARANG",
    halfPage: true,
    styles: receiptHalfPageStyles,
    subtitle: `Surat jalan ${esc(first.deliveryNote || "-")}`,
    meta: `Tanggal terima: ${fmtDate(first.receivedAt, true)}<br>${receipts.length} penerimaan · ${new Set(receipts.map(receipt => receipt.purchaseOrderId)).size} PO`,
    body: `<div class="summary"><div class="box">Supplier<b>${esc(first.purchaseOrder.supplier.name)}</b></div><div class="box">Surat jalan<b>${esc(first.deliveryNote || "-")}</b></div><div class="box">Bukti penerimaan<b>${esc(first.deliveryNoteFileName || "Foto tersimpan")}</b></div></div>${receiptPriceTable(receipts, req.query.ppn)}<table><tbody><tr class="receipt-handwritten-note"><th style="width:28%">Catatan</th><td></td></tr></tbody></table><div class="signatures"><div>Pengirim / Supplier</div><div>Penerima</div><div>Diperiksa oleh</div></div>`,
  }));
});
router.get("/receipts/:id/print", async (req, res) => {
  const receipt = await prisma.goodsReceipt.findUnique({
    where: { id: req.params.id },
    include: { purchaseOrder: { include: { supplier: true } }, location: true, createdBy: { select: { name: true } }, items: { include: { purchaseOrderItem: { include: { item: true } } } } },
  });
  if (!receipt) return res.status(404).json({ error: "Penerimaan barang tidak ditemukan" });
  sendPrintable(res, documentHtml({
    title: "BUKTI PENERIMAAN BARANG",
    halfPage: true,
    styles: receiptHalfPageStyles,
    subtitle: receipt.number,
    meta: `Tanggal terima: ${fmtDate(receipt.receivedAt, true)}<br>PO: ${esc(receipt.purchaseOrder.number)}`,
    body: `<div class="summary"><div class="box">Supplier<b>${esc(receipt.purchaseOrder.supplier.name)}</b></div><div class="box">Lokasi penerimaan<b>${esc(receipt.location.name)}</b></div><div class="box">Penerima<b>${esc(receipt.createdBy?.name || "-")}</b></div></div>${receiptPriceTable([receipt], req.query.ppn)}<table><tbody><tr><th style="width:28%">Surat jalan supplier</th><td>${esc(receipt.deliveryNote || "-")}</td></tr><tr><th>Bukti surat penerimaan</th><td>${receipt.deliveryNoteProofUrl ? esc(receipt.deliveryNoteFileName || "Foto bukti tersimpan") : "-"}</td></tr><tr class="receipt-handwritten-note"><th>Catatan</th><td></td></tr></tbody></table><div class="signatures"><div>Pengirim / Supplier</div><div>Penerima</div><div>Diperiksa oleh</div></div>`,
  }));
});
router.get("/bills/:id/receipt-print", printSupplierBill);
router.post("/bills/:id/receipt-print", printSupplierBill);

async function printSupplierBill(req, res) {
  const save = req.method === "POST";
  if (save && !["OWNER", "ADMIN"].includes(req.user.role) && !canEditSupplierBillPrices(req.user)) {
    return res.status(403).json({ error: "Anda tidak memiliki akses untuk mengubah nominal tagihan supplier." });
  }
  const requestedMode = save ? req.body?.ppn : req.query?.ppn;
  if ((save || requestedMode !== undefined) && !["shown", "hidden", "exclusive"].includes(requestedMode)) {
    return res.status(400).json({ error: "Pilih format PPN yang tersedia." });
  }
  const bill = await prisma.supplierBill.findUnique({
    where: { id: req.params.id },
    include: {
      supplier: true,
      items: {
        include: {
          receiptItem: {
            include: {
              purchaseOrderItem: { include: { item: true, purchaseOrder: true } },
              receipt: { select: { number: true } },
            },
          },
        },
      },
      repairItems: { include: { movement: { include: { item: true, maintenance: { include: { truck: true } } } } } },
      payments: { select: { amount: true, status: true } },
    },
  });
  if (!bill) return res.status(404).json({ error: "Tagihan supplier tidak ditemukan" });
  const selectedRows = bill.items.map(line => ({ line, receiptItem: line.receiptItem, receipt: line.receiptItem.receipt, poItem: line.receiptItem.purchaseOrderItem }));
  const poNumbers = [...new Set(selectedRows.map(row => row.poItem.purchaseOrder.number))];
  const grNumbers = [...new Set(selectedRows.map(row => row.receipt.number))];
  const goodsRows = selectedRows.map((row, index) => `<tr><td class="center">${index + 1}</td><td>${esc(row.receipt.number)}<br><span class="muted">${esc(row.poItem.purchaseOrder.number)}</span></td><td>${esc(row.poItem.item.sku)}</td><td>${esc(row.poItem.item.name)}</td><td class="right">${fmtNum(row.line.qty)}</td><td>${esc(row.receiptItem.purchaseUnit || row.poItem.item.unit)}</td><td class="right">${money(row.line.unitPrice)}</td><td class="right">${money(row.line.amount)}</td></tr>`);
  const repairRows = bill.repairItems.map((line, index) => `<tr><td class="center">${goodsRows.length + index + 1}</td><td>Jasa perbaikan<br><span class="muted">${esc(line.movement.maintenance?.number || "-")}</span></td><td>${esc(line.movement.item.sku)}</td><td>${esc(line.movement.item.name)}${line.movement.maintenance?.truck?.plateNumber ? `<br><span class="muted">${esc(line.movement.maintenance.truck.plateNumber)}</span>` : ""}</td><td class="right">${fmtNum(line.qty)}</td><td>${esc(line.movement.item.unit)}</td><td class="right">${money(line.unitPrice)}</td><td class="right">${money(line.amount)}</td></tr>`);
  const rows = [...goodsRows, ...repairRows].join("");
  const ppnMode = requestedMode ?? bill.printPpnMode;
  const previousPpn = bill.addedPpn || 0;
  const baseAmount = bill.amount - previousPpn;
  const addedPpn = ppnMode === "exclusive" ? addedPpnFor(baseAmount) : 0;
  const total = baseAmount + addedPpn;
  const taxableTotal = bill.includesPpn === true ? baseAmount : bill.includesPpn === false ? 0 : selectedRows.reduce((sum, { line, receiptItem }) =>
    sum + (receiptItem.includesPpn !== false ? line.amount : 0), 0);
  const includedPpn = Math.round(taxableTotal * 11 / 111);
  const totals = ppnMode === "exclusive" ? exclusivePpnRows(baseAmount) : [
    ...(ppnMode === "shown" && taxableTotal > 0 ? [["Harga sebelum PPN", baseAmount - includedPpn], ["PPN", includedPpn]] : []),
    ["Total faktur", baseAmount],
  ];
  const html = documentHtml({
    title: "FAKTUR PEMBELIAN",
    halfPage: true,
    styles: receiptHalfPageStyles,
    subtitle: `${bill.number} · Invoice ${bill.invoiceNumber}`,
    meta: `${grNumbers.length ? `No. GR: ${esc(grNumbers.join(", "))}<br>` : ""}Tanggal invoice: ${fmtDate(bill.invoiceDate)}<br>PO: ${esc(poNumbers.join(", ") || "-")}<br>${selectedRows.length + bill.repairItems.length} barang/jasa diterima`,
    body: `<div class="box">Supplier<b>${esc(bill.supplier.name)}</b></div>
      <table><thead><tr><th>No</th><th>GR / PO</th><th>SKU</th><th>Barang / Jasa</th><th class="right">Jumlah</th><th>Satuan</th><th class="right">Harga/Unit</th><th class="right">Total</th></tr></thead>
      <tbody>${rows}</tbody><tfoot>${receiptTotalRows(totals)}</tfoot></table>
      <table><tbody><tr class="receipt-handwritten-note"><th scope="row" style="width:28%">Keterangan</th><td></td></tr></tbody></table>
      <div class="signatures"><div>Pengirim / Supplier</div><div>Penerima</div><div>Diperiksa oleh</div></div>`,
  });
  if (save) {
    if (bill.status === "VOID") {
      return res.status(409).json({ error: "Tagihan sudah dibatalkan. Muat ulang untuk mencetak salinannya." });
    }
    const paid = bill.payments.filter(payment => payment.status === "PAID").reduce((sum, payment) => sum + payment.amount, 0);
    const pending = bill.payments.filter(payment => payment.status === "WAITING_PAYMENT_APPROVAL").reduce((sum, payment) => sum + payment.amount, 0);
    if (pending > 0 && total < paid + pending) {
      return res.status(409).json({ error: "Selesaikan pengajuan pembayaran yang masih menunggu sebelum mengurangi nominal tagihan." });
    }
    if (total > 2147483647) return res.status(400).json({ error: "Total tagihan melebihi batas nominal." });
    const status = pending > 0 ? "WAITING_PAYMENT_APPROVAL" : paid >= total ? "PAID" : paid > 0 ? "PARTIALLY_PAID" : "OPEN";
    const difference = addedPpn - previousPpn;
    try {
      const applied = await prisma.$transaction(async tx => {
        const updated = await tx.supplierBill.updateMany({
          where: { id: bill.id, updatedAt: bill.updatedAt },
          data: { printPpnMode: ppnMode, addedPpn, amount: total, status },
        });
        if (!updated.count) return false;
        if (difference) {
          const [debitCode, creditCode] = difference > 0 ? [SYSTEM_ACCOUNTS.EXPENSE, SYSTEM_ACCOUNTS.AP] : [SYSTEM_ACCOUNTS.AP, SYSTEM_ACCOUNTS.EXPENSE];
          await postJournal(tx, {
            description: `Penyesuaian PPN tagihan ${bill.number}`, sourceType: "SUPPLIER_BILL_PPN", sourceId: randomUUID(), createdById: req.user.id,
            lines: [{ code: debitCode, debit: Math.abs(difference) }, { code: creditCode, credit: Math.abs(difference) }],
          });
        }
        return true;
      }, { isolationLevel: "Serializable" });
      if (!applied) return res.status(409).json({ error: "Tagihan sudah berubah. Muat ulang lalu coba cetak kembali." });
    } catch (error) {
      if (["P2034", "P2002"].includes(error.code)) return res.status(409).json({ error: "Tagihan sedang berubah. Muat ulang lalu coba cetak kembali." });
      return res.status(400).json({ error: error.message || "Gagal menyimpan nominal tagihan." });
    }
  }
  res.set("Cache-Control", "no-store");
  sendPrintable(res, html);
}
router.post("/suppliers", async (req, res) => res.json({ ok: true, supplier: await prisma.supplier.create({ data: req.body }) }));
router.post("/retreads/create-order", async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  if (!items.length) return res.status(400).json({ error: "Pilih minimal satu ban masak" });
  const unitIds = items.map(row => String(row?.unitId || "").trim());
  if (unitIds.some(id => !id) || new Set(unitIds).size !== unitIds.length) return res.status(400).json({ error: "Daftar ban masak tidak valid atau duplikat" });
  const outcomes = new Map(items.map(row => [String(row.unitId), {
    outcome: String(row?.outcome || "RECEIVED").toUpperCase(),
    scrapReason: String(row?.scrapReason || "").trim(),
  }]));
  if ([...outcomes.values()].some(row => !["RECEIVED", "SCRAPPED"].includes(row.outcome))) return res.status(400).json({ error: "Hasil ban masak tidak valid" });
  if ([...outcomes.values()].some(row => row.outcome === "SCRAPPED" && !row.scrapReason)) return res.status(400).json({ error: "Alasan scrap wajib diisi" });

  try {
    const result = await prisma.$transaction(async tx => {
      const units = await tx.stockUnit.findMany({
        where: { id: { in: unitIds } },
        include: {
          tireRetreads: {
            where: { status: "SENT" }, orderBy: { sentAt: "desc" }, take: 1,
            include: { supplier: true, toItem: true, purchaseRequestItems: { where: { request: { status: { notIn: ["REJECTED", "CANCELLED"] } } }, select: { id: true } } },
          },
        },
      });
      if (units.length !== unitIds.length) throw new Error("Salah satu ban masak tidak ditemukan");
      const received = [];
      const scrapped = [];
      for (const unit of units) {
        const retread = unit.tireRetreads[0];
        if (unit.status !== "RETREADING" || !retread) throw new Error(`${unit.serialNumber || unit.id} tidak lagi dalam proses masak`);
        if (retread.purchaseRequestItems.length) throw new Error(`${unit.serialNumber || unit.id} sudah memiliki permintaan atau PO aktif`);
        const resultRow = outcomes.get(unit.id);
        if (resultRow.outcome === "SCRAPPED") {
          const note = `Tidak dapat dimasak / SCRAP: ${resultRow.scrapReason}`;
          await tx.stockUnit.update({ where: { id: unit.id }, data: { status: "SCRAPPED", locationId: null, scrappedAt: new Date() } });
          await tx.tireRetread.update({ where: { id: retread.id }, data: { status: "COMPLETED", completedAt: new Date(), cost: 0, notes: [retread.notes, note].filter(Boolean).join(" · ") } });
          await tx.stockMovement.create({ data: { type: "ADJUST", itemId: unit.itemId, qty: 1, note, createdById: req.user.id, stockUnitId: unit.id } });
          scrapped.push(unit.id);
        } else {
          if (!retread.supplierId) throw new Error(`${unit.serialNumber || unit.id} belum memiliki vendor masak ban`);
          received.push({ unit, retread });
        }
      }

      const orders = [];
      const bySupplier = new Map();
      for (const row of received) {
        const group = bySupplier.get(row.retread.supplierId) || [];
        group.push(row);
        bySupplier.set(row.retread.supplierId, group);
      }
      for (const [supplierId, rows] of bySupplier) {
        const request = await tx.purchaseRequest.create({
          data: {
            number: await nextDailyNumber(tx, "purchaseRequest", "PR"), status: "APPROVED", urgency: "NORMAL", purpose: "STOCK",
            reason: `Penerimaan hasil ban masak · ${rows.length} unit`, createdById: req.user.id, approvedById: req.user.id,
            approvedAt: new Date(), approvalNotes: "Dibuat otomatis dari proses hasil ban masak.",
            items: { create: rows.map(({ retread }) => ({ itemId: retread.toItemId, originalQty: 1, approvedQty: 1, tireRetreadId: retread.id })) },
          },
          include: { items: true },
        });
        const requestItemByRetread = new Map(request.items.map(item => [item.tireRetreadId, item]));
        const order = await tx.purchaseOrder.create({
          data: {
            number: await nextDailyNumber(tx, "purchaseOrder", "PO"), requestId: request.id, supplierId, status: "SENT_TO_SUPPLIER",
            paymentTerms: "Ditagihkan kemudian", createdById: req.user.id,
            items: { create: rows.map(({ retread }) => ({ itemId: retread.toItemId, purchaseRequestItemId: requestItemByRetread.get(retread.id).id, qty: 1, unitPrice: isPersaudaraan(retread.supplier) ? PERSAUDARAAN_RETREAD_PRICE : 0, tireRetreadId: retread.id })) },
          },
          include: includePO,
        });
        orders.push(order);
      }
      return { orders, orderedCount: received.length, scrappedCount: scrapped.length };
    }, { timeout: 30000 });
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(400).json({ error: error.message || "Gagal membuat PO ban masak" });
  }
});
const { issueOperationalPurchase } = require("../services/operationalPurchase");

async function destinationError(purpose, truckId, items) {
  if (!["STOCK", "TRUCK", "OPERATIONAL"].includes(purpose)) return "Tujuan pembelian tidak valid";
  if (purpose === "TRUCK") {
    if (!truckId) return "Pilih truk tujuan";
    if (!await prisma.truck.findUnique({ where: { id: String(truckId) }, select: { id: true } })) return "Truk tujuan tidak ditemukan";
  }
  if (purpose === "OPERATIONAL") {
    if (items.some(row => !row.itemId || row.retreadUnitId || row.partRepairId || row.repairService !== undefined))
      return "Operasional umum hanya untuk barang stok biasa";
    const invalid = await prisma.item.findFirst({
      where: { id: { in: items.map(row => String(row.itemId)) }, OR: [{ isSerialized: true }, { unit: "JASA" }] },
      select: { name: true },
    });
    if (invalid) return `${invalid.name}: operasional umum tidak mendukung barang berseri atau jasa`;
  }
  return null;
}

router.post("/requests", async (req, res) => {
  const { urgency, purpose, truckId, reason, notes, items = [], submit = true, acknowledgeAvailableStock = false, damageProofUrl, damageProofFileName, damageProofMimeType, damageProofSize } = req.body;
  if (!reason || !items.length) return res.status(400).json({ error: "Alasan dan minimal satu item wajib diisi" });
  const error = await destinationError(purpose, truckId, items);
  if (error) return res.status(400).json({ error });
  const damageProofs = (Array.isArray(req.body.damageProofs) && req.body.damageProofs.length
    ? req.body.damageProofs
    : damageProofUrl ? [{ url: damageProofUrl, fileName: damageProofFileName, mimeType: damageProofMimeType, size: damageProofSize }] : [])
    .filter(proof => proof?.url && String(proof.mimeType || "").startsWith("image/"));
  const primaryProof = damageProofs[0];
  const regularItemIds = items.filter(row => row.itemId && !row.retreadUnitId && !row.partRepairId).map(row => String(row.itemId));
  if (regularItemIds.length && !acknowledgeAvailableStock) {
    const catalogItems = await prisma.item.findMany({
      where: { id: { in: regularItemIds } },
      include: { stocks: true },
    });
    const serializedCounts = await prisma.stockUnit.groupBy({
      by: ["itemId"],
      where: { itemId: { in: regularItemIds }, status: "IN_STOCK" },
      _count: { _all: true },
    });
    const serializedByItem = new Map(serializedCounts.map(row => [row.itemId, row._count._all]));
    const available = catalogItems
      .map(item => ({
        item,
        qty: item.isSerialized
          ? Number(serializedByItem.get(item.id) || 0)
          : item.stocks.reduce((sum, stock) => sum + Number(stock.qty || 0), 0),
      }))
      .filter(row => row.qty > 0);
    if (available.length) {
      return res.status(409).json({
        error: `Stok masih tersedia: ${available.map(row => `${row.item.name} (${row.qty.toLocaleString("id-ID")} ${row.item.unit})`).join(", ")}. Periksa Inventory atau konfirmasi untuk tetap membuat permintaan.`,
        code: "STOCK_AVAILABLE",
      });
    }
  }
  const preparedItems = [];
  for (const row of items) {
    if (row.repairService !== undefined) {
      const name = typeof row.repairService === "string" ? row.repairService.trim() : "";
      const qty = Number(row.qty);
      if (items.length !== 1 || purpose !== "TRUCK" || !name || name.length > 150 || !Number.isSafeInteger(qty) || qty < 1) {
        return res.status(400).json({ error: "Isi nama jasa, armada, dan jumlah pekerjaan berupa bilangan bulat positif" });
      }
      preparedItems.push({ name, originalQty: qty });
    } else if (row.retreadUnitId) {
      const unit = await prisma.stockUnit.findUnique({
        where: { id: String(row.retreadUnitId) },
        include: { tireRetreads: { where: { status: "SENT" }, orderBy: { sentAt: "desc" }, take: 1 } },
      });
      const retread = unit?.tireRetreads?.[0];
      if (!unit || unit.status !== "RETREADING" || !retread) throw new Error("Ban tidak lagi berstatus retreading");
      const existingRequest = await prisma.purchaseRequestItem.findFirst({
        where: { tireRetreadId: retread.id, request: { status: { not: "REJECTED" } } },
      });
      if (existingRequest) throw new Error(`${unit.serialNumber || unit.id} sudah memiliki Permintaan Pembelian retreading`);
      preparedItems.push({ itemId: retread.toItemId, originalQty: 1, notes: row.notes, tireRetreadId: retread.id });
    } else if (row.partRepairId) {
      const repair = await prisma.partRepair.findFirst({ where: { id: String(row.partRepairId), status: "SENT" }, include: { stockUnit: true } });
      if (!repair || repair.stockUnit.status !== "REPAIRING") throw new Error("Barang tidak lagi berstatus dalam perbaikan");
      const existingRequest = await prisma.purchaseRequestItem.findFirst({ where: { partRepairId: repair.id, request: { status: { notIn: ["REJECTED", "CANCELLED"] } } } });
      if (existingRequest) throw new Error(`${repair.stockUnit.serialNumber || repair.stockUnit.id} sudah memiliki Permintaan Pembelian perbaikan`);
      preparedItems.push({ itemId: repair.stockUnit.itemId, originalQty: 1, notes: row.notes, partRepairId: repair.id });
    } else {
      const requestedQty = purpose === "STOCK" ? 0 : Number(row.qty);
      if (purpose !== "STOCK" && (!Number.isFinite(requestedQty) || requestedQty <= 0)) {
        return res.status(400).json({ error: "Jumlah kebutuhan wajib lebih dari 0" });
      }
      preparedItems.push({ itemId: row.itemId, originalQty: requestedQty, notes: row.notes });
    }
  }
  const request = await prisma.$transaction(async tx => {
    for (const line of preparedItems) {
      if (!line.name) continue;
      const item = await tx.item.upsert({
        where: { name: line.name }, update: {},
        create: { name: line.name, sku: "JASA_REPAIR_" + require("node:crypto").randomUUID(), unit: "JASA", category: "OTHER", isSerialized: false },
      });
      if (!isRepairService(item)) throw new Error("Nama sudah digunakan barang lain. Gunakan nama jasa yang lebih spesifik.");
      line.itemId = item.id;
      delete line.name;
    }
    return tx.purchaseRequest.create({ data: { number: await nextDailyNumber(tx, "purchaseRequest", "PR"), urgency, purpose, truckId: purpose === "TRUCK" ? String(truckId) : null, reason, notes, damageProofUrl: primaryProof?.url || null, damageProofFileName: primaryProof?.fileName || null, damageProofMimeType: primaryProof?.mimeType || null, damageProofSize: Number.isFinite(Number(primaryProof?.size)) ? Number(primaryProof.size) : null, status: submit ? "WAITING_APPROVAL" : "DRAFT", createdById: req.user.id, items: { create: preparedItems }, ...(damageProofs.length ? { damageProofs: { create: damageProofs.map(proof => ({ url: proof.url, fileName: proof.fileName || null, mimeType: proof.mimeType || null, size: Number.isFinite(Number(proof.size)) ? Number(proof.size) : null })) } } : {}) }, include: { items: { include: { item: true } }, damageProofs: true } });
  });
  if (request.status === "WAITING_APPROVAL") {
    await notifyOwnerSafely({
      event: "Permintaan pembelian baru",
      orderConfirmation: { id: request.id, version: request.claimVersion },
      title: request.number,
      details: `${request.items.map(row => `${row.item.name} · ${purpose === "STOCK" && !row.tireRetreadId ? "jumlah ditentukan saat PO" : `${row.originalQty} ${row.item.unit}`}`).join(", ")} · ${reason}`,
      path: `/purchasing?approveRequest=${encodeURIComponent(request.id)}`,
      actionLabel: "Setujui Permintaan",
      proof: request.damageProofUrl ? { url: request.damageProofUrl, fileName: request.damageProofFileName, mimeType: request.damageProofMimeType } : undefined,
    });
  }
  res.json({ ok: true, request });
});
router.post("/orders/direct", requireRole("OWNER"), async (req, res) => {
  try {
    const {
      itemId,
      items,
      supplierId,
      qty,
      reason,
      notes,
      paymentTerms = "Ditagihkan kemudian",
      deliveryAddress,
      estimatedArrival,
    } = req.body || {};
    const { purpose = "STOCK", truckId } = req.body;
    const requestedItems = Array.isArray(items) && items.length ? items : [{ itemId, qty }];
    if (!supplierId || !requestedItems.length || requestedItems.some(row => !row.itemId)) return res.status(400).json({ error: "Barang dan supplier wajib dipilih" });
    const normalizedItems = requestedItems.map(row => ({ itemId: String(row.itemId), qty: Number(row.qty) }));
    if (normalizedItems.some(row => !Number.isFinite(row.qty) || row.qty <= 0)) return res.status(400).json({ error: "Jumlah setiap barang wajib lebih dari 0" });
    if (new Set(normalizedItems.map(row => row.itemId)).size !== normalizedItems.length) return res.status(400).json({ error: "Barang yang sama tidak boleh dimasukkan dua kali" });

    const error = await destinationError(purpose, truckId, normalizedItems);
    if (error) return res.status(400).json({ error });
    const [catalogItems, supplier] = await Promise.all([
      prisma.item.findMany({ where: { id: { in: normalizedItems.map(row => row.itemId) } } }),
      prisma.supplier.findUnique({ where: { id: String(supplierId) } }),
    ]);
    if (catalogItems.length !== normalizedItems.length) return res.status(404).json({ error: "Salah satu barang tidak ditemukan" });
    if (!supplier) return res.status(404).json({ error: "Supplier tidak ditemukan" });
    const itemById = new Map(catalogItems.map(item => [item.id, item]));
    const orderItems = normalizedItems.map(row => ({ ...row, item: itemById.get(row.itemId) }));

    const result = await prisma.$transaction(async tx => {
      const request = await tx.purchaseRequest.create({
        data: {
          number: await nextDailyNumber(tx, "purchaseRequest", "PR"),
          status: "APPROVED",
          urgency: "NORMAL",
          purpose,
          truckId: purpose === "TRUCK" ? String(truckId) : null,
          reason: String(reason || `Pembelian langsung ${orderItems.map(row => row.item.name).join(", ")}`).trim(),
          notes: notes ? String(notes).trim() : null,
          createdById: req.user.id,
          approvedById: req.user.id,
          approvedAt: new Date(),
          approvalNotes: "Pembelian langsung oleh owner; persetujuan dilewati.",
          items: { create: orderItems.map(row => ({ itemId: row.itemId, originalQty: row.qty, approvedQty: row.qty })) },
        },
      });
      const order = await tx.purchaseOrder.create({
        data: {
          number: await nextDailyNumber(tx, "purchaseOrder", "PO"),
          requestId: request.id,
          supplierId: supplier.id,
          status: "SENT_TO_SUPPLIER",
          paymentTerms: String(paymentTerms || "Ditagihkan kemudian").trim(),
          deliveryAddress: deliveryAddress ? String(deliveryAddress).trim() : null,
          estimatedArrival: estimatedArrival ? new Date(estimatedArrival) : null,
          createdById: req.user.id,
          items: { create: orderItems.map(row => ({ itemId: row.itemId, qty: row.qty, unitPrice: 0 })) },
        },
        include: includePO,
      });
      return { request, order };
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(500).json({ error: error.message || "Gagal membuat PO langsung" });
  }
});
router.patch("/requests/:id/approval", requireRole("OWNER", "ADMIN"), async (req, res) => {
  const { approved, notes, quantities = {}, acknowledgeAvailableStock = false } = req.body;
  if (approved && !acknowledgeAvailableStock) {
    const request = await prisma.purchaseRequest.findUnique({
      where: { id: req.params.id },
      include: { items: { include: { item: { include: { stocks: true } } } } },
    });
    if (!request) return res.status(404).json({ error: "Purchase Request tidak ditemukan" });
    const regularRows = request.items.filter(row => !row.tireRetreadId && !row.partRepairId);
    const serializedIds = regularRows.filter(row => row.item.isSerialized).map(row => row.itemId);
    const serializedCounts = serializedIds.length
      ? await prisma.stockUnit.groupBy({
          by: ["itemId"],
          where: { itemId: { in: serializedIds }, status: "IN_STOCK" },
          _count: { _all: true },
        })
      : [];
    const serializedByItem = new Map(serializedCounts.map(row => [row.itemId, row._count._all]));
    const available = regularRows
      .map(row => ({
        item: row.item,
        qty: row.item.isSerialized
          ? Number(serializedByItem.get(row.itemId) || 0)
          : row.item.stocks.reduce((sum, stock) => sum + Number(stock.qty || 0), 0),
      }))
      .filter(row => row.qty > 0);
    if (available.length) {
      return res.status(409).json({
        error: `Stok masih tersedia: ${available.map(row => `${row.item.name} (${row.qty.toLocaleString("id-ID")} ${row.item.unit})`).join(", ")}. Konfirmasi untuk tetap menyetujui permintaan.`,
        code: "STOCK_AVAILABLE",
      });
    }
  }
  const result = await prisma.$transaction(async tx => {
    const pending = await tx.$queryRaw`SELECT status::text AS status FROM "PurchaseRequest" WHERE id = ${req.params.id} FOR UPDATE`;
    if (pending[0]?.status !== "WAITING_APPROVAL") return null;
    for (const [id, qty] of Object.entries(quantities)) {
      const item = await tx.purchaseRequestItem.findUnique({ where: { id } });
      await tx.purchaseRequestItem.update({ where: { id }, data: { approvedQty: item?.tireRetreadId || item?.partRepairId ? 1 : Number(qty) } });
    }
    return tx.purchaseRequest.update({ where: { id: req.params.id }, data: { status: approved ? "APPROVED" : "REJECTED", approvedById: req.user.id, approvedAt: new Date(), approvalNotes: notes } });
  });
  if (!result) return res.status(409).json({ error: "Permintaan sudah diproses atau tidak tersedia" });
  if (approved) claims.background(() => claims.announce(result.id, "Disetujui · tekan Saya yang pesan setelah memesan ke supplier", true));
  res.json({ ok: true, request: result });
});
router.post("/orders", async (req, res) => {
  try {
    const { requestId, supplierId, tax = 0, shippingCost = 0, discount = 0, paymentTerms, deliveryAddress, estimatedArrival, items = [] } = req.body;
    if (!requestId || !supplierId || !items.length) return res.status(400).json({ error: "Request, supplier, dan item wajib diisi" });
    const request = await prisma.purchaseRequest.findUnique({ where: { id: requestId }, include: { items: { include: { tireRetread: true, partRepair: true } } } });
    if (!request || request.status !== "APPROVED") return res.status(400).json({ error: "Purchase Request belum disetujui" });
    const poItems = items.map(i => {
      const requestItem = request.items.find(row => row.id === i.purchaseRequestItemId) || request.items.find(row => row.itemId === i.itemId);
      if (!requestItem) throw new Error("Item PO tidak sesuai dengan Purchase Request");
      const qty = requestItem.tireRetreadId || requestItem.partRepairId
        ? 1
        : request.purpose === "STOCK"
          ? Number(i.qty)
          : Number(requestItem.approvedQty ?? requestItem.originalQty);
      if (!Number.isFinite(qty) || qty <= 0) throw new Error(request.purpose === "STOCK" ? "Jumlah PO persediaan umum wajib lebih dari 0" : "Jumlah item tidak valid");
      return { itemId: requestItem.itemId, purchaseRequestItemId: requestItem.id, qty, unitPrice: 0, tireRetreadId: requestItem.tireRetreadId, partRepairId: requestItem.partRepairId };
    });
    const wrongSupplier = request.items.find(row => row.tireRetread?.supplierId && row.tireRetread.supplierId !== supplierId);
    if (wrongSupplier) throw new Error("Supplier PO harus sama dengan vendor yang dipilih saat Lepas & Masak");
    const po = await prisma.$transaction(async tx => {
      await claims.guardOrders(tx, [requestId], req.user.id);
      return tx.purchaseOrder.create({ data: { number: await nextDailyNumber(tx, "purchaseOrder", "PO"), requestId, supplierId, status: "SENT_TO_SUPPLIER", tax: Number(tax), shippingCost: Number(shippingCost), discount: Number(discount), paymentTerms, deliveryAddress, estimatedArrival: estimatedArrival ? new Date(estimatedArrival) : null, createdById: req.user.id, items: { create: poItems } }, include: includePO });
    });
    claims.background(() => claims.announce(requestId, "PO " + po.number + " dibuat oleh " + (req.user.name || "pengguna ERP") + " · jangan pesan ulang"));
    await prisma.partRepair.updateMany({ where: { id: { in: request.items.map(row => row.partRepairId).filter(Boolean) } }, data: { supplierId } });
    res.json({ ok: true, order: po });
  } catch (e) { res.status(500).json({ error: e.message || "Gagal membuat Purchase Order" }); }
});
router.post("/orders/bulk", async (req, res) => {
  try {
    const { supplierId, orders = [], tax = 0, shippingCost = 0, discount = 0, paymentTerms, deliveryAddress, estimatedArrival } = req.body || {};
    if (!supplierId || !Array.isArray(orders) || !orders.length) return res.status(400).json({ error: "Supplier dan minimal satu permintaan wajib dipilih" });
    const requestIds = orders.map(row => String(row.requestId || ""));
    if (requestIds.some(id => !id) || new Set(requestIds).size !== requestIds.length) return res.status(400).json({ error: "Daftar permintaan tidak valid" });
    const [supplier, requests, existingOrders] = await Promise.all([
      prisma.supplier.findUnique({ where: { id: String(supplierId) } }),
      prisma.purchaseRequest.findMany({ where: { id: { in: requestIds } }, include: { items: { include: { tireRetread: true, partRepair: true } } } }),
      prisma.purchaseOrder.findMany({ where: { status: { not: "CANCELLED" }, OR: [{ requestId: { in: requestIds } }, { requestLinks: { some: { requestId: { in: requestIds } } } }] }, select: { requestId: true } }),
    ]);
    if (!supplier) return res.status(404).json({ error: "Supplier tidak ditemukan" });
    if (requests.length !== requestIds.length) return res.status(404).json({ error: "Salah satu permintaan tidak ditemukan" });
    if (existingOrders.length) return res.status(409).json({ error: "Salah satu permintaan sudah memiliki PO aktif" });
    const requestById = new Map(requests.map(request => [request.id, request]));
    const prepared = orders.map(orderInput => {
      const request = requestById.get(String(orderInput.requestId));
      if (request.status !== "APPROVED") throw new Error(`${request.number} belum disetujui`);
      const suppliedItems = new Map((orderInput.items || []).map(item => [String(item.purchaseRequestItemId || ""), item]));
      const items = request.items.map(requestItem => {
        const input = suppliedItems.get(requestItem.id) || {};
        const qty = requestItem.tireRetreadId || requestItem.partRepairId ? 1 : request.purpose === "STOCK" ? Number(input.qty) : Number(requestItem.approvedQty ?? requestItem.originalQty);
        if (!Number.isFinite(qty) || qty <= 0) throw new Error(`Jumlah item pada ${request.number} wajib lebih dari 0`);
        return { itemId: requestItem.itemId, purchaseRequestItemId: requestItem.id, qty, unitPrice: 0, tireRetreadId: requestItem.tireRetreadId, partRepairId: requestItem.partRepairId };
      });
      return { request, items };
    });
    const routingKeys = new Set(prepared.map(({ request }) => request.directUse || request.purpose === "MAINTENANCE_STOCK_REQUEST" ? `MAINTENANCE:${request.maintenanceId || ""}` : request.purpose === "TRUCK" ? `TRUCK:${request.truckId || ""}` : request.purpose === "OPERATIONAL" ? "OPERATIONAL" : "STOCK"));
    if (routingKeys.size > 1) throw new Error("Permintaan dengan tujuan stok, operasional, mobil, atau pekerjaan bengkel yang berbeda tidak dapat digabung dalam satu PO");
    const created = await prisma.$transaction(async tx => {
      await claims.guardOrders(tx, requestIds, req.user.id);
      const order = await tx.purchaseOrder.create({
        data: {
          number: await nextDailyNumber(tx, "purchaseOrder", "PO"), requestId: prepared[0].request.id,
          supplierId: supplier.id, status: "SENT_TO_SUPPLIER", tax: Number(tax), shippingCost: Number(shippingCost),
          discount: Number(discount), paymentTerms, deliveryAddress,
          estimatedArrival: estimatedArrival ? new Date(estimatedArrival) : null, createdById: req.user.id,
          requestLinks: { create: prepared.map(entry => ({ requestId: entry.request.id })) },
          items: { create: prepared.flatMap(entry => entry.items) },
        },
        include: includePO,
      });
      await tx.partRepair.updateMany({ where: { id: { in: prepared.flatMap(entry => entry.request.items.map(item => item.partRepairId).filter(Boolean)) } }, data: { supplierId: supplier.id } });
      return order;
    });
    for (const id of requestIds) claims.background(() => claims.announce(id, "PO " + created.number + " dibuat oleh " + (req.user.name || "pengguna ERP") + " · jangan pesan ulang"));
    res.json({ ok: true, order: created, orders: [created] });
  } catch (error) {
    res.status(400).json({ error: error.message || "Gagal membuat beberapa Purchase Order" });
  }
});
router.patch("/orders/:id/status", requireRole("OWNER", "ADMIN"), async (req, res) => {
  const allowed = ["APPROVED", "SENT_TO_SUPPLIER"];
  if (!allowed.includes(req.body.status)) return res.status(400).json({ error: "Status PO tidak valid" });
  res.json({ ok: true, order: await prisma.purchaseOrder.update({ where: { id: req.params.id }, data: { status: req.body.status } }) });
});
router.patch("/orders/:id/supplier", requireRole("OWNER", "ADMIN"), async (req, res) => {
  try {
    const supplierId = String(req.body.supplierId || "").trim();
    if (!supplierId) throw new Error("Supplier baru wajib dipilih");
    const [order, supplier] = await Promise.all([
      prisma.purchaseOrder.findUnique({
        where: { id: req.params.id },
        include: { receipts: { select: { id: true } }, payments: { select: { id: true } }, items: { select: { receivedQty: true, tireRetreadId: true, partRepairId: true } } },
      }),
      prisma.supplier.findUnique({ where: { id: supplierId } }),
    ]);
    if (!order) return res.status(404).json({ error: "Purchase Order tidak ditemukan" });
    if (!supplier) throw new Error("Supplier baru tidak ditemukan");
    if (!["DRAFT", "APPROVED", "SENT_TO_SUPPLIER"].includes(order.status)) throw new Error("Supplier PO dengan status ini tidak dapat diganti");
    if (order.receipts.length || order.items.some(item => Number(item.receivedQty || 0) > 0)) throw new Error("Supplier tidak dapat diganti setelah barang diterima");
    if (order.payments.length) throw new Error("Supplier tidak dapat diganti setelah pembayaran dibuat");
    if (order.supplierId === supplierId) throw new Error("Supplier baru masih sama dengan supplier sebelumnya");
    const updated = await prisma.$transaction(async tx => {
      const tireRetreadIds = order.items.map(item => item.tireRetreadId).filter(Boolean);
      const partRepairIds = order.items.map(item => item.partRepairId).filter(Boolean);
      if (tireRetreadIds.length) await tx.tireRetread.updateMany({ where: { id: { in: tireRetreadIds } }, data: { supplierId } });
      if (partRepairIds.length) await tx.partRepair.updateMany({ where: { id: { in: partRepairIds } }, data: { supplierId } });
      return tx.purchaseOrder.update({ where: { id: order.id }, data: { supplierId }, include: includePO });
    });
    res.json({ ok: true, order: updated });
  } catch (error) {
    res.status(400).json({ error: error.message || "Gagal mengganti supplier Purchase Order" });
  }
});
router.patch("/orders/:id/cancel", requireRole("OWNER", "ADMIN"), async (req, res) => {
  try {
    const reason = String(req.body.reason || "").trim();
    if (reason.length < 3) throw new Error("Alasan pembatalan wajib diisi");
    const order = await prisma.purchaseOrder.findUnique({
      where: { id: req.params.id },
      include: { receipts: { select: { id: true } }, payments: { select: { id: true } }, items: { select: { receivedQty: true } } },
    });
    if (!order) return res.status(404).json({ error: "Purchase Order tidak ditemukan" });
    if (order.status === "CANCELLED") throw new Error("Purchase Order sudah dibatalkan");
    if (!["DRAFT", "APPROVED", "SENT_TO_SUPPLIER"].includes(order.status)) throw new Error("PO dengan status ini tidak dapat dibatalkan");
    if (order.receipts.length || order.items.some(item => Number(item.receivedQty || 0) > 0)) throw new Error("PO yang sudah menerima barang tidak dapat dibatalkan");
    if (order.payments.length) throw new Error("PO yang sudah memiliki pembayaran tidak dapat dibatalkan");
    const updated = await prisma.$transaction(async tx => {
      const cancelledAt = new Date();
      const linkedRequests = await tx.purchaseOrderRequest.findMany({ where: { purchaseOrderId: order.id }, select: { requestId: true } });
      await tx.purchaseRequest.updateMany({
        where: { id: { in: [...new Set([order.requestId, ...linkedRequests.map(link => link.requestId)])] } },
        data: { status: "CANCELLED", approvalNotes: reason, approvedById: req.user.id, approvedAt: cancelledAt },
      });
      return tx.purchaseOrder.update({ where: { id: order.id }, data: { status: "CANCELLED", cancelledAt, cancellationReason: reason, cancelledById: req.user.id }, include: includePO });
    });
    res.json({ ok: true, order: updated });
  } catch (error) {
    res.status(400).json({ error: error.message || "Gagal membatalkan Purchase Order" });
  }
});
async function createGoodsReceipt(tx, payload, userId, { receivedAt, bossPurchase = false } = {}) {
    if (!receivedAt && payload.receivedDate !== undefined) {
      const date = parseJakartaDate(payload.receivedDate);
      const now = new Date();
      if (!date || payload.receivedDate > statementDateKey(now)) throw new Error("Tanggal terima harus valid dan tidak boleh melebihi hari ini.");
      receivedAt = payload.receivedDate === statementDateKey(now) ? now : date;
    }
    if (typeof payload.deliveryNoteProofUrl !== "string" || !payload.deliveryNoteProofUrl.trim()) throw new Error("Foto bukti penerimaan barang wajib dilampirkan");
    if (!["image/jpeg", "image/png", "image/webp"].includes(payload.deliveryNoteMimeType)) throw new Error("Bukti penerimaan harus berupa foto JPG, PNG, atau WEBP");
    const { purchaseOrderId, locationId, deliveryNote, deliveryNoteProofUrl, deliveryNoteFileName, deliveryNoteMimeType, deliveryNoteSize, notes, supplierInvoiceNumber, supplierInvoiceDate, supplierInvoiceAmount, supplierInvoiceProofUrl, supplierInvoiceFileName, supplierInvoiceMimeType, supplierInvoiceSize, items = [] } = payload;
    const po = await tx.purchaseOrder.findUnique({ where: { id: purchaseOrderId }, include: { supplier: true, request: { include: { maintenance: true } }, items: { include: { item: true, tireRetread: true, partRepair: true } } } });
    if (!po) throw new Error("Purchase Order tidak ditemukan");
    if (!["SENT_TO_SUPPLIER", "PARTIALLY_RECEIVED"].includes(po.status)) throw new Error(po.status === "CANCELLED" ? "Purchase Order sudah dibatalkan" : "Purchase Order belum siap menerima barang");
    // Service requests marked for direct use still enter the receiving location
    // first, then leave it immediately for the linked truck. This preserves the
    // auditable IN -> OUT stock trail without leaving artificial warehouse stock.
    const operational = po.request?.purpose === "OPERATIONAL";
    const isDirectServiceRequest = Boolean(po.request?.directUse || po.request?.purpose === "MAINTENANCE_STOCK_REQUEST");
    if (isDirectServiceRequest && po.request?.maintenance?.status !== "OPEN") throw new Error("Servis tujuan sudah tidak terbuka; barang tidak dapat langsung dipakai ke mobil");
    const requestMaintenance = isDirectServiceRequest ? po.request.maintenance : null;
    const directTruckId = requestMaintenance?.truckId || (po.request?.purpose === "TRUCK" ? po.request.truckId : null);
    const orderTruck = directTruckId ? await tx.truck.findUnique({ where: { id: directTruckId }, select: { id: true, plateNumber: true } }) : null;
    if (po.request?.purpose === "TRUCK" && !orderTruck) throw new Error("Truk tujuan pembelian tidak ditemukan");
    const truckIds = bossPurchase ? [...new Set(items.map(row => row.truckId).filter(Boolean))] : [];
    const trucks = truckIds.length ? await tx.truck.findMany({
      where: { id: { in: truckIds } },
      select: {
        id: true, plateNumber: true,
        maintenances: { where: { status: "OPEN" }, select: { id: true, title: true }, take: 2 },
      },
    }) : [];
    let expenseSubtotal = 0;
    if (!locationId || !items.length) throw new Error("Lokasi dan item penerimaan wajib diisi");
    const invoiceAmount = supplierInvoiceAmount === "" || supplierInvoiceAmount == null ? null : Number(supplierInvoiceAmount);
    if (invoiceAmount != null && (!Number.isFinite(invoiceAmount) || invoiceAmount < 0)) throw new Error("Nilai invoice supplier tidak valid");
    const invoiceDate = supplierInvoiceDate ? new Date(supplierInvoiceDate) : null;
    if (invoiceDate && Number.isNaN(invoiceDate.getTime())) throw new Error("Tanggal invoice supplier tidak valid");
    const rec = await tx.goodsReceipt.create({ data: { number: await nextDailyNumber(tx, "goodsReceipt", "GR"), receivedAt, purchaseOrderId, locationId, deliveryNote, deliveryNoteProofUrl, deliveryNoteFileName: deliveryNoteFileName || null, deliveryNoteMimeType: deliveryNoteMimeType || null, deliveryNoteSize: Number.isFinite(Number(deliveryNoteSize)) ? Number(deliveryNoteSize) : null, notes, supplierInvoiceNumber: supplierInvoiceNumber ? String(supplierInvoiceNumber).trim() : null, supplierInvoiceDate: invoiceDate, supplierInvoiceAmount: invoiceAmount == null ? null : Math.round(invoiceAmount), supplierInvoiceProofUrl: supplierInvoiceProofUrl || null, supplierInvoiceFileName: supplierInvoiceFileName || null, supplierInvoiceMimeType: supplierInvoiceMimeType || null, supplierInvoiceSize: Number.isFinite(Number(supplierInvoiceSize)) ? Number(supplierInvoiceSize) : null, createdById: userId } });
    let receiptSubtotal = 0;
    for (const row of items) {
      const directTruck = bossPurchase ? trucks.find(t => t.id === row.truckId) : orderTruck;
      if (bossPurchase && row.truckId && directTruck?.plateNumber !== row.plateNumber) throw new Error("Truk tujuan berubah atau tidak ditemukan");
      // One receipt can supply several trucks. Link the existing issue per line.
      const jobs = directTruck?.maintenances || [];
      if (jobs.length > 1) throw new Error(`Ada beberapa servis terbuka untuk ${directTruck.plateNumber}. Periksa servis sebelum menyetujui.`);
      const directMaintenance = bossPurchase ? jobs[0] : requestMaintenance;
      const directToTruck = Boolean(directTruck);
      const poi = po.items.find(i => i.id === row.purchaseOrderItemId);
      const qty = Number(row.qty);
      if (!poi || !Number.isFinite(qty) || qty <= 0 || poi.receivedQty + qty > poi.qty) throw new Error("Jumlah penerimaan melebihi sisa PO");
      if (operational && (poi.item.isSerialized || poi.item.unit === "JASA" || poi.tireRetreadId || poi.partRepairId))
        throw new Error("Operasional umum hanya untuk barang stok tanpa nomor seri");
      const fixedRetreadPrice = poi.tireRetreadId && isPersaudaraan(po.supplier);
      const totalAmount = fixedRetreadPrice || row.totalAmount == null || row.totalAmount === "" ? null : Number(row.totalAmount);
      if (totalAmount != null && (!Number.isInteger(totalAmount) || totalAmount < 1 || totalAmount > 2147483647)) throw new Error(`${poi.item.name}: total penerimaan harus dalam rupiah bulat dan lebih dari Rp0`);
      const unitPrice = fixedRetreadPrice ? PERSAUDARAAN_RETREAD_PRICE : totalAmount == null ? roundUnitPrice(row.unitPrice) : totalAmount / qty;
      if (!Number.isFinite(unitPrice) || unitPrice <= 0) throw new Error(`${poi.item.name}: harga satuan sementara wajib lebih dari Rp0`);
      const lineAmount = totalAmount ?? Math.round(qty * unitPrice);
      const discountBps = row.discountBps ?? 0;
      if (!Number.isInteger(discountBps) || discountBps < 0 || discountBps > 10000) {
        throw new Error(`${poi.item.name}: diskon barang harus antara 0% dan 100%, maksimal dua angka desimal`);
      }
      const includesPpn = row.includesPpn === undefined ? true : row.includesPpn;
      if (typeof includesPpn !== "boolean") throw new Error(`${poi.item.name}: pilihan PPN tidak valid`);
      const netAmount = lineAmount - Math.round(lineAmount * discountBps / 10000);
      // Keep the gross snapshot for printing. Stock and AP use the discounted value.
      const useNetAmount = bossPurchase || discountBps > 0;
      const share = bossPurchase ? row.serviceShare : null;
      const stockCost = netAmount + (share?.amount ?? 0);
      const stockUnitPrice = useNetAmount ? netAmount / qty : unitPrice;
      receiptSubtotal += useNetAmount ? netAmount : (totalAmount ?? qty * unitPrice);
      if (bossPurchase && !row.shared && (directTruck || isRepairService(poi.item))) expenseSubtotal += stockCost;
      poi.unitPrice = stockUnitPrice + (share?.perUnit ?? 0);
      const receiptItem = await tx.goodsReceiptItem.create({ data: { receiptId: rec.id, purchaseOrderItemId: poi.id, qty, condition: row.condition || "GOOD", originalUnitPrice: unitPrice, originalAmount: totalAmount, discountBps, includesPpn, purchaseUnit: poi.item.unit, priceSource: bossPurchase ? (directTruck ? "BOSS_PURCHASE_TRUCK" : "BOSS_PURCHASE") : "RECEIPT_SNAPSHOT" } });
      if (isRepairService(poi.item)) {
        if (!directTruck && !bossPurchase) throw new Error("Jasa perbaikan harus ditujukan ke armada");
        await tx.purchaseOrderItem.update({ where: { id: poi.id }, data: { receivedQty: { increment: qty }, unitPrice: stockUnitPrice } });
        continue;
      }
      const batch = await tx.inventoryBatch.create({ data: { itemId: poi.itemId, locationId, goodsReceiptId: rec.id, goodsReceiptItemId: receiptItem.id, purchaseOrderItemId: poi.id, receivedQty: qty, remainingQty: qty, unitPrice: poi.unitPrice, receivedAt: rec.receivedAt } });
      await tx.inventoryStock.upsert({ where: { itemId_locationId: { itemId: poi.itemId, locationId } }, create: { itemId: poi.itemId, locationId, qty }, update: { qty: { increment: qty } } });
      await tx.stockMovement.create({ data: { type: "IN", itemId: poi.itemId, qty, unitPrice: poi.unitPrice, totalCost: stockCost, toLocationId: locationId, maintenanceId: requestMaintenance?.id || null, createdById: userId, note: `${requestMaintenance ? `Penerimaan untuk servis ${requestMaintenance.title}` : directTruck ? `Penerimaan untuk ${directTruck.plateNumber}` : "Penerimaan"} · ${po.number}` } });
      if (poi.item.isSerialized) {
        const units = poi.tireRetreadId
          ? [{ retreadUnitId: poi.tireRetread.stockUnitId }]
          : poi.partRepairId
            ? [{ repairUnitId: poi.partRepair.stockUnitId }]
          : (Array.isArray(row.units) ? row.units : []);
        if (!Number.isInteger(qty)) throw new Error(`${poi.item.name}: jumlah unit harus berupa angka bulat`);
        if (!poi.tireRetreadId && !poi.partRepairId && units.length === 0) units.push(...Array.from({ length: qty }, () => ({})));
        if (units.length !== qty) throw new Error(`${poi.item.name}: jumlah data unit harus sama dengan qty diterima`);
        for (const unit of units) {
          if (unit.retreadUnitId) {
            if (poi.item.category !== "TIRE") throw new Error(`${poi.item.name}: hasil retreading hanya dapat diterima sebagai item kategori Ban`);
            const existingUnit = await tx.stockUnit.findUnique({
              where: { id: String(unit.retreadUnitId) },
              include: {
                tireRetreads: {
                  where: { status: "SENT" },
                  orderBy: { sentAt: "desc" },
                  take: 1,
                },
              },
            });
            if (!existingUnit || existingUnit.status !== "RETREADING") throw new Error("Unit retreading tidak ditemukan atau sudah diterima");
            const retread = existingUnit.tireRetreads[0];
            if (!retread) throw new Error(`Proses retreading aktif untuk ${existingUnit.serialNumber || existingUnit.id} tidak ditemukan`);
            if (retread.toItemId !== poi.itemId) throw new Error(`${existingUnit.serialNumber || existingUnit.id}: item Ban Masak tidak sesuai dengan item PO`);
            if (retread.supplierId && retread.supplierId !== po.supplierId) throw new Error(`${existingUnit.serialNumber || existingUnit.id}: vendor retreading tidak sama dengan supplier PO`);

            await tx.stockUnit.update({
              where: { id: existingUnit.id },
              data: {
                itemId: poi.itemId,
                locationId,
                inventoryBatchId: batch.id,
                purchasePrice: poi.unitPrice,
                status: "IN_STOCK",
                retreadCount: { increment: 1 },
                lastRetreadAt: rec.receivedAt,
                totalRetreadCost: { increment: Math.round(poi.unitPrice) },
              },
            });
            await tx.tireRetread.update({
              where: { id: retread.id },
              data: {
                status: "COMPLETED",
                completedAt: rec.receivedAt,
                cost: Math.round(poi.unitPrice),
                supplierId: retread.supplierId || po.supplierId,
              },
            });
            continue;
          }
          if (unit.repairUnitId) {
            const existingUnit = await tx.stockUnit.findUnique({ where: { id: String(unit.repairUnitId) }, include: { partRepairs: { where: { status: "SENT" }, orderBy: { sentAt: "desc" }, take: 1 } } });
            if (!existingUnit || existingUnit.status !== "REPAIRING") throw new Error("Unit perbaikan tidak ditemukan atau sudah diterima");
            const repair = existingUnit.partRepairs[0];
            if (!repair || repair.id !== poi.partRepairId) throw new Error("Proses perbaikan unit tidak sesuai dengan PO");
            await tx.stockUnit.update({ where: { id: existingUnit.id }, data: { locationId, inventoryBatchId: batch.id, purchasePrice: poi.unitPrice, status: "IN_STOCK" } });
            await tx.partRepair.update({ where: { id: repair.id }, data: { status: "COMPLETED", completedAt: rec.receivedAt, cost: Math.round(poi.unitPrice), supplierId: repair.supplierId || po.supplierId } });
            continue;
          }
          const serialNumber = String(unit.serialNumber || "").trim();
          if (directToTruck && !serialNumber) throw new Error(`${poi.item.name}: nomor seri wajib diisi karena barang langsung dipasang`);
          const stockUnit = await tx.stockUnit.create({ data: { itemId: poi.itemId, locationId, inventoryBatchId: batch.id, serialNumber: serialNumber || null, barcode: unit.barcode ? String(unit.barcode).trim() : null, purchasePrice: poi.unitPrice, purchasedAt: rec.receivedAt, currency: "IDR", status: "IN_STOCK" } });
          if (directToTruck) {
            await tx.truckSparePartAssignment.create({ data: { truckId: directTruck.id, stockUnitId: stockUnit.id, installedAt: rec.receivedAt, installCost: poi.unitPrice, currency: "IDR", note: `Pembelian langsung ${po.number}`, maintenanceId: directMaintenance?.id || null, createdById: userId } });
            await tx.stockUnit.update({ where: { id: stockUnit.id }, data: { status: "ASSIGNED", locationId: null } });
            await tx.stockMovement.create({ data: { type: "OUT", itemId: poi.itemId, qty: 1, unitPrice: poi.unitPrice, totalCost: poi.unitPrice == null ? null : Math.round(poi.unitPrice), fromLocationId: locationId, toTruckId: directTruck.id, maintenanceId: directMaintenance?.id || null, stockUnitId: stockUnit.id, createdById: userId, note: `${directMaintenance ? `Langsung dipasang pada ${directMaintenance.title}` : `Langsung masuk ke ${directTruck.plateNumber}`} · ${po.number}` } });
          }
        }
      }
      await tx.purchaseOrderItem.update({ where: { id: poi.id }, data: { receivedQty: { increment: qty }, unitPrice: stockUnitPrice } });
      if (operational) {
        await issueOperationalPurchase(tx, { batch, receipt: rec, poNumber: po.number, userId, totalCost: stockCost });
      } else if (directToTruck) {
        await tx.inventoryStock.update({ where: { itemId_locationId: { itemId: poi.itemId, locationId } }, data: { qty: { decrement: qty } } });
        await tx.inventoryBatch.update({ where: { id: batch.id }, data: { remainingQty: { decrement: qty } } });
        if (!poi.item.isSerialized) {
          const existingTruckStock = await tx.truckPartStock.findUnique({ where: { truckId_itemId: { truckId: directTruck.id, itemId: poi.itemId } } });
          const oldQty = Number(existingTruckStock?.qty || 0);
          const oldValue = existingTruckStock?.unitPrice == null ? 0 : oldQty * Number(existingTruckStock.unitPrice);
          const nextUnitPrice = oldQty > 0 && existingTruckStock?.unitPrice == null ? null : roundUnitPrice((oldValue + qty * poi.unitPrice) / (oldQty + qty));
          await tx.truckPartStock.upsert({ where: { truckId_itemId: { truckId: directTruck.id, itemId: poi.itemId } }, create: { truckId: directTruck.id, itemId: poi.itemId, qty, unitPrice: poi.unitPrice }, update: { qty: { increment: qty }, unitPrice: nextUnitPrice } });
          const outMovement = await tx.stockMovement.create({ data: { type: "OUT", itemId: poi.itemId, qty, unitPrice: poi.unitPrice, totalCost: stockCost, fromLocationId: locationId, toTruckId: directTruck.id, maintenanceId: directMaintenance?.id || null, createdById: userId, note: `${directMaintenance ? `Pembelian langsung & dipakai pada ${directMaintenance.title}` : `Pembelian langsung untuk ${directTruck.plateNumber}`} · ${po.number}` } });
          await tx.stockMovementBatchAllocation.create({ data: { movementId: outMovement.id, batchId: batch.id, qty } });
        }
      }
    }
    const all = await tx.purchaseOrderItem.findMany({ where: { purchaseOrderId } });
    const fullyReceived = all.every(i => i.receivedQty >= i.qty);
    const receiptValue = receiptSubtotal + (fullyReceived ? Number(po.tax) + Number(po.shippingCost) - Number(po.discount) : 0);
    if (receiptValue > 0) {
      const expense = orderTruck ? receiptValue : expenseSubtotal;
      const lines = [];
      if (expense) lines.push({ code: SYSTEM_ACCOUNTS.EXPENSE, debit: expense });
      if (receiptValue > expense) lines.push({ code: SYSTEM_ACCOUNTS.INVENTORY, debit: receiptValue - expense });
      lines.push({ code: SYSTEM_ACCOUNTS.AP, credit: receiptValue });
      await postJournal(tx, { date: rec.receivedAt, description: `${orderTruck ? "Pembelian langsung armada" : "Penerimaan barang"} ${rec.number}`, sourceType: "GOODS_RECEIPT", sourceId: rec.id, createdById: userId, lines });
    }
    await tx.purchaseOrder.update({ where: { id: purchaseOrderId }, data: { status: fullyReceived ? "FULLY_RECEIVED" : "PARTIALLY_RECEIVED" } });
    return rec;
}

router.get("/boss-purchases", requireRole("OWNER", "ADMIN", "SPAREPART_ADMIN"), async (req, res) => {
  const owner = req.user.role === "OWNER";
  const entries = await prisma.bossPurchaseReceipt.findMany({
    where: owner ? {} : { createdById: req.user.id },
    include: { receipt: { select: { id: true, number: true } } },
    orderBy: { createdAt: "desc" },
  });
  res.json({ entries });
});

router.post("/boss-purchases", requireRole("OWNER", "ADMIN", "SPAREPART_ADMIN"), async (req, res) => {
  try {
    const { supplierId, locationId, deliveryNote, receivedDate, notes, proof, items } = req.body || {};
    const reference = String(deliveryNote || "").trim();
    const today = statementDateKey();
    if (!reference || !parseJakartaDate(receivedDate) || receivedDate > today) throw new Error("Nomor surat jalan dan tanggal terima yang valid wajib diisi");
    if (typeof proof?.url !== "string" || !proof.url.trim() || !["image/jpeg", "image/png", "image/webp"].includes(proof.mimeType)) throw new Error("Lampirkan foto surat terima JPG, PNG, atau WEBP");
    if (!supplierId || !locationId || !Array.isArray(items) || !items.length) throw new Error("Pilih supplier, gudang, dan barang");
    const ids = [...new Set(items.filter(line => line.kind !== "SERVICE").map(line => line.itemId))];
    const truckIds = [...new Set(items.map(line => line.truckId).filter(Boolean))];
    const [trucks, supplier, location, catalog] = await Promise.all([
      prisma.truck.findMany({ where: { id: { in: truckIds } }, select: { id: true, plateNumber: true } }),
      prisma.supplier.findUnique({ where: { id: supplierId }, select: { name: true } }),
      prisma.inventoryLocation.findUnique({ where: { id: locationId }, select: { name: true } }),
      prisma.item.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, sku: true, unit: true, isSerialized: true } }),
    ]);
    if (!supplier || !location || catalog.length !== ids.length) throw new Error("Supplier, gudang, atau barang tidak ditemukan");
    const serviceNames = items.filter(line => line.kind === "SERVICE").map(line => String(line.serviceName || "").trim());
    if (serviceNames.length) {
      const existing = await prisma.item.findMany({ where: { name: { in: serviceNames } } });
      if (existing.some(item => !isRepairService(item))) throw new Error("Nama jasa sudah dipakai barang lain. Gunakan nama yang lebih spesifik.");
    }
    const byId = new Map(catalog.map(item => [item.id, item]));
    const lines = items.map(row => {
      const truck = row.truckId ? trucks.find(t => t.id === row.truckId) : null;
      if (row.truckId && !truck) throw new Error("Truk tujuan tidak ditemukan");
      const kind = row.kind ?? "GOODS";
      const serviceName = String(row.serviceName || "").trim();
      if (!["GOODS", "SERVICE"].includes(kind)) throw new Error("Jenis baris tidak valid");
      if (kind === "SERVICE" && (!serviceName || serviceName.length > 160)) throw new Error("Isi nama jasa maksimal 160 karakter");
      const item = kind === "SERVICE"
        ? { id: null, name: serviceName, sku: null, unit: "JASA" }
        : byId.get(row.itemId);
      if (!item || (kind === "GOODS" && item.unit === "JASA")) throw new Error("Pilih barang atau gunakan Tambah jasa");
      const qty = Number(row.qty);
      const unitPrice = roundUnitPrice(row.unitPrice);
      const discountBps = Number(row.discountBps ?? 0);
      const gross = Math.round(qty * unitPrice);
      const serials = Array.isArray(row.serials) ? row.serials.map(value => String(value).trim()).filter(Boolean) : [];
      if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(unitPrice) || unitPrice <= 0 || gross < 1 || gross > 2147483647) throw new Error(`${item.name}: jumlah atau harga tidak valid`);
      if (!Number.isInteger(discountBps) || discountBps < 0 || discountBps > 10000) throw new Error(`${item.name}: diskon tidak valid`);
      if (item.isSerialized && (!Number.isInteger(qty) || (serials.length && (serials.length !== qty || new Set(serials).size !== qty)))) throw new Error(`${item.name}: gunakan jumlah bulat dan, jika diisi, satu nomor seri unik per unit`);
      if (truck && item.isSerialized && serials.length !== qty) throw new Error(`${item.name}: isi nomor seri setiap unit untuk truk`);
      const shared = row.shared === true;
      if (shared && (kind !== "SERVICE" || truck || qty !== 1 || discountBps || !Number.isInteger(unitPrice))) throw new Error("Masukkan satu total jasa dalam rupiah tanpa diskon atau tujuan truk.");
      return { kind, shared, truckId: truck?.id ?? null, plateNumber: truck?.plateNumber ?? null,
        itemId: item.id, name: item.name, sku: item.sku, unit: item.unit, qty, unitPrice, discountBps, serials: item.isSerialized ? serials : [] };
    });
    if (lines.some(line => line.shared) && !lines.some(line => line.kind === "GOODS")) throw new Error("Pilih barang untuk pembagian jasa.");
    const serials = lines.flatMap(line => line.serials);
    if (new Set(serials).size !== serials.length) throw new Error("Nomor seri tidak boleh berulang antarbaris");
    const entry = await prisma.bossPurchaseReceipt.create({ data: {
      createdById: req.user.id,
      payload: { supplierId, supplierName: supplier.name, locationId, locationName: location.name, deliveryNote: reference, receivedDate, notes: String(notes || "").trim(), proof: { url: proof.url, mimeType: proof.mimeType, fileName: proof.fileName || null, size: Number(proof.size) || null }, items: lines },
    } });
    await notifyOwnerSafely({
      event: "Pesanan Bos menunggu persetujuan",
      title: `${supplier.name} · ${reference}`,
      details: [`Gudang: ${location.name} · Tanggal terima: ${receivedDate}`, ...lines.map(line => `${line.name} · ${fmtNum(line.qty)} ${line.unit} · ${line.shared ? "Dibagi ke barang" : line.plateNumber || (line.kind === "SERVICE" ? "Biaya umum" : "Persediaan umum")}`)].join("\n"),
      path: `/purchasing?reviewBossPurchase=${encodeURIComponent(entry.id)}`,
      actionLabel: "Tinjau Pesanan Bos",
    });
    res.status(201).json({ entry });
  } catch (error) {
    res.status(400).json({ error: error.message || "Gagal mengajukan Pesanan Bos" });
  }
});

router.patch("/boss-purchases/:id/review", requireRole("OWNER"), async (req, res) => {
  const decision = req.body?.decision;
  if (!["approve", "reject"].includes(decision)) return res.status(400).json({ error: "Keputusan tidak valid" });
  try {
    const receipt = await prisma.$transaction(async tx => {
      const where = { id: req.params.id, receiptId: null, rejectedAt: null, reviewedById: null };
      const review = await tx.bossPurchaseReceipt.updateMany({
        where,
        data: { reviewedById: req.user.id, ...(decision === "reject" ? { rejectedAt: new Date() } : {}) },
      });
      if (!review.count) throw new Error("Pengajuan sudah diproses atau tidak ditemukan");
      if (decision === "reject") return null;

      const entry = await tx.bossPurchaseReceipt.findUniqueOrThrow({ where: { id: req.params.id } });
      const { supplierId, locationId, deliveryNote, receivedDate, notes, proof, items } = entry.payload;
      const operational = items.some(line => line.purpose === "OPERATIONAL");
      if (operational && !items.every(line => line.purpose === "OPERATIONAL" && line.kind === "GOODS" && !line.truckId)) {
        throw new Error("Pesanan operasional umum harus berisi barang operasional umum saja");
      }
      splitBossServices(items, req.body.targetIndexes);
      // Link by line, since one SKU can go to several trucks on the same PO.
      for (const line of items) {
        line.requestItemId = require("node:crypto").randomUUID();
        line.purchaseOrderItemId = require("node:crypto").randomUUID();
        if (line.kind !== "SERVICE") continue;
        const service = await tx.item.upsert({
          where: { name: line.name }, update: {},
          create: { name: line.name, sku: "JASA_REPAIR_" + require("node:crypto").randomUUID(), unit: "JASA", category: "OTHER" },
        });
        if (!isRepairService(service)) throw new Error("Nama jasa sudah dipakai barang lain");
        line.itemId = service.id;
        line.sku = service.sku;
      }
      const request = await tx.purchaseRequest.create({ data: {
        number: await nextDailyNumber(tx, "purchaseRequest", "PR"),
        status: "APPROVED", purpose: operational ? "OPERATIONAL" : "STOCK", reason: `Pesanan Bos · ${deliveryNote}`, notes,
        createdById: entry.createdById, approvedById: req.user.id, approvedAt: new Date(),
        items: { create: items.map(line => ({ id: line.requestItemId, itemId: line.itemId, originalQty: line.qty, approvedQty: line.qty,
          notes: operational ? "Operasional umum" : line.shared ? "Dibagi ke barang" : line.plateNumber || (line.kind === "SERVICE" ? "Biaya umum" : "Persediaan umum") })) },
      } });
      const order = await tx.purchaseOrder.create({ data: {
        number: await nextDailyNumber(tx, "purchaseOrder", "PO"), requestId: request.id, supplierId,
        status: "SENT_TO_SUPPLIER", createdById: entry.createdById, paymentTerms: "Ditagihkan kemudian",
        items: { create: items.map(line => ({ id: line.purchaseOrderItemId, itemId: line.itemId, qty: line.qty, unitPrice: line.unitPrice, purchaseRequestItemId: line.requestItemId })) },
      } });
      const received = await createGoodsReceipt(tx, {
        purchaseOrderId: order.id, locationId, deliveryNote, notes,
        deliveryNoteProofUrl: proof.url, deliveryNoteFileName: proof.fileName,
        deliveryNoteMimeType: proof.mimeType, deliveryNoteSize: proof.size,
        items: items.map(line => ({
          serviceShare: line.serviceShare, shared: line.shared,
          purchaseOrderItemId: line.purchaseOrderItemId, truckId: line.truckId, plateNumber: line.plateNumber, qty: line.qty, unitPrice: line.unitPrice,
          discountBps: line.discountBps, includesPpn: line.includesPpn,
          units: line.serials.map(serialNumber => ({ serialNumber })),
        })),
      }, req.user.id, { receivedAt: parseJakartaDate(receivedDate), bossPurchase: true });
      await tx.bossPurchaseReceipt.update({ where: { id: entry.id }, data: { receiptId: received.id, payload: entry.payload } });
      return received;
    }, { timeout: 30000 });
    res.json({ ok: true, receipt });
  } catch (error) {
    res.status(400).json({ error: error.message || "Gagal memproses Pesanan Bos" });
  }
});

function rejectReceiptDiscount(value) {
  if (value != null && value !== 0) throw new Error("Gunakan diskon per barang saat menyimpan penerimaan");
}

router.post("/receipts", async (req, res) => {
  try {
    rejectReceiptDiscount(req.body.discount);
    const receipt = await prisma.$transaction(tx => createGoodsReceipt(tx, req.body, req.user.id), { timeout: 30000 });
    res.json({ ok: true, receipt });
  } catch (e) {
    res.status(400).json({ error: e.message || "Gagal menerima barang" });
  }
});

router.post("/receipts/batch", async (req, res) => {
  try {
    rejectReceiptDiscount(req.body.discount);
    const entries = Array.isArray(req.body.receipts) ? req.body.receipts : [];
    if (!entries.length) throw new Error("Pilih minimal satu Purchase Order untuk diterima");
    const ids = [...new Set(entries.map(entry => String(entry.purchaseOrderId || "")).filter(Boolean))];
    if (ids.length !== entries.length) throw new Error("Daftar Purchase Order penerimaan tidak valid");
    const receipts = await prisma.$transaction(async tx => {
      const orders = await tx.purchaseOrder.findMany({ where: { id: { in: ids } }, select: { id: true, supplierId: true } });
      if (orders.length !== ids.length) throw new Error("Salah satu Purchase Order tidak ditemukan");
      if (new Set(orders.map(order => order.supplierId)).size !== 1) throw new Error("Penerimaan gabungan hanya dapat dibuat untuk supplier yang sama");
      const created = [];
      for (const entry of entries) {
        created.push(await createGoodsReceipt(tx, { ...req.body, purchaseOrderId: entry.purchaseOrderId, items: entry.items, receipts: undefined }, req.user.id));
      }
      return created;
    }, { timeout: 30000 });
    res.json({ ok: true, receipts });
  } catch (e) {
    res.status(400).json({ error: e.message || "Gagal menerima beberapa Purchase Order" });
  }
});
router.post("/bills", async (req, res) => {
  try {
    const { includesPpn = null } = req.body;
    if (includesPpn !== null && typeof includesPpn !== "boolean") throw new Error("Pilihan PPN tagihan tidak valid");
    const canEditPrices = canEditSupplierBillPrices(req.user);
    const { supplierId, invoiceNumber, invoiceDate, dueDate, notes, proofUrl, proofFileName, proofMimeType, proofSize, proofs = [], receiptIds = [], itemIds = [], itemPrices = {}, itemQuantities = {}, repairMovementIds = [] } = req.body;
    const attachments = (Array.isArray(proofs) && proofs.length ? proofs : proofUrl ? [{ url: proofUrl, fileName: proofFileName, mimeType: proofMimeType, size: proofSize }] : []).filter(file => file?.url);
    if (!supplierId || !String(invoiceNumber || "").trim() || !invoiceDate || (!itemIds.length && !repairMovementIds.length)) throw new Error("Supplier, nomor invoice, tanggal, dan barang/jasa penerimaan wajib diisi");
    const ids = [...new Set(receiptIds.map(String))];
    const selectedItemIds = new Set(itemIds.map(String));
    const records = await prisma.goodsReceipt.findMany({ where: { id: { in: ids } }, include: { bossPurchaseReceipt: { select: { payload: true } }, purchaseOrder: { include: { request: true } }, items: { include: { purchaseOrderItem: { include: { item: true } }, inventoryBatch: { include: { stockUnits: true } }, supplierBillItems: { include: { bill: true } } } } } });
    if (records.length !== ids.length) throw new Error("Sebagian penerimaan barang tidak ditemukan");
    if (records.some(row => row.purchaseOrder.supplierId !== supplierId)) throw new Error("Semua penerimaan harus berasal dari supplier yang sama");
    const lines = records.flatMap(receipt => receipt.items.filter(item => selectedItemIds.has(item.id)).map(item => {
      if (item.condition === "RETURNED_TO_SUPPLIER") throw new Error(`${item.purchaseOrderItem.item.name} sudah diretur ke supplier dan tidak dapat ditagihkan`);
      if (item.billingExclusionReason) throw new Error("Penerimaan ini dikecualikan dari tagihan supplier.");
      const billedQty = item.supplierBillItems.filter(line => line.bill.status !== "VOID").reduce((sum, line) => sum + Number(line.qty || 0) - Number(line.returnedQty || 0), 0);
      const availableQty = Math.max(0, Number(item.qty || 0) - Number(item.returnedQty || 0) - billedQty);
      const requestedQty = Number(itemQuantities[item.id] ?? availableQty);
      if (!Number.isFinite(requestedQty) || requestedQty <= 0 || requestedQty > availableQty) throw new Error(`Qty ditagih ${item.purchaseOrderItem.item.name} harus antara 0 dan ${availableQty}`);
      const rawPrice = itemPrices?.[item.id];
      if (rawPrice == null || (typeof rawPrice === "string" && !rawPrice.trim())) throw new Error(`Harga ${item.purchaseOrderItem.item.name} wajib diisi`);
      const existingPrice = item.purchaseOrderItem.unitPrice;
      const submittedPrice = Number(rawPrice);
      if (!["string", "number"].includes(typeof rawPrice) || !Number.isFinite(submittedPrice) || submittedPrice < 0) {
        throw new Error(`Harga ${item.purchaseOrderItem.item.name} harus Rp0 atau lebih`);
      }
      if (!canEditPrices && submittedPrice !== existingPrice) {
        throw Object.assign(new Error(billPricePermissionError), { code: "BILL_PRICE_FORBIDDEN" });
      }
      const unitPrice = submittedPrice === existingPrice ? existingPrice : roundUnitPrice(submittedPrice);
      const boss = bossLine(receipt, item);
      if (boss?.shared && (unitPrice !== existingPrice || requestedQty !== 1)) throw new Error("Jasa yang sudah dibagi saat penerimaan harus ditagihkan penuh sesuai total awal.");
      if ((boss?.shared || boss?.serviceShare) && (req.body.serviceAllocation?.sourceIds?.includes(item.id) || req.body.serviceAllocation?.targetIds?.includes(item.id))) throw new Error("Biaya jasa sudah dibagi saat penerimaan.");
      return { receipt, item, qty: requestedQty, unitPrice, amount: Math.round(requestedQty * unitPrice) };
    }));
    if (lines.length !== selectedItemIds.size) throw new Error("Sebagian barang penerimaan tidak ditemukan atau tidak sesuai supplier");
    const repairIds = [...new Set(repairMovementIds.map(String))];
    const repairMovements = await prisma.stockMovement.findMany({
      where: { id: { in: repairIds }, type: "IN", stockUnitId: null, note: { startsWith: "REPAIR_SECOND_OF:" } },
      include: { item: true, supplierBillRepairItem: true },
    });
    if (repairMovements.length !== repairIds.length) throw new Error("Sebagian penerimaan jasa perbaikan tidak ditemukan");
    for (const movement of repairMovements) {
      if (movement.supplierBillRepairItem) throw new Error(`${movement.item.name} sudah pernah ditagihkan`);
      const sourceId = String(movement.note || "").match(/^REPAIR_SECOND_OF:([^ ·]+)/)?.[1];
      const source = sourceId ? await prisma.stockMovement.findUnique({ where: { id: sourceId }, select: { note: true } }) : null;
      const sourceSupplierId = String(source?.note || "").match(/REPAIR_SUPPLIER_ID:([^ ·]+)/)?.[1];
      if (!sourceSupplierId || sourceSupplierId !== supplierId) throw new Error(`${movement.item.name} tidak berasal dari supplier yang dipilih`);
    }
    const repairLines = repairMovements.map(movement => ({ movement, qty: Number(movement.qty), unitPrice: Number(movement.unitPrice || 0), amount: Number(movement.totalCost || 0) }));
    if (repairLines.some(line => line.unitPrice <= 0 || line.amount <= 0)) throw new Error("Harga penerimaan jasa perbaikan tidak valid");
    if (req.body.serviceAllocation && !canEditPrices) throw Object.assign(new Error(billPricePermissionError), { code: "BILL_PRICE_FORBIDDEN" });
    const { targets, inventoryAmount } = allocateServices(req.body.serviceAllocation, lines, repairLines);
    for (const line of lines) {
      const share = bossLine(line.receipt, line.item)?.serviceShare;
      if (!share) continue;
      const sourceIds = line.receipt.items.filter(i => bossLine(line.receipt, i)?.shared).map(i => i.id);
      targets.set(line.item.id, { ...share, sourceIds, unitCost: line.unitPrice + share.perUnit });
    }
    const goodsTotal = lines.reduce((sum, line) => sum + line.amount, 0);
    const repairTotal = repairLines.reduce((sum, line) => sum + line.amount, 0);
    const total = goodsTotal + repairTotal;
    // Keep a receipt link even when every selected item on it is free.
    const receiptAmounts = new Map();
    for (const { receipt, amount } of lines) {
      receiptAmounts.set(receipt.id, (receiptAmounts.get(receipt.id) ?? 0) + amount);
    }
    const allocations = Array.from(receiptAmounts, ([receiptId, amount]) => ({ receiptId, amount }));
    // The receipt journal records whole rupiah, including when a unit price has fractional digits.
    const previousValue = Math.round(lines.reduce((sum, line) => sum + line.qty * Number(line.item.purchaseOrderItem.unitPrice || 0), 0));
    const bill = await prisma.$transaction(async tx => {
      // Lock and recheck receipt quantities inside the transaction: a return or
      // another supplier invoice may have changed them while this form was open.
      for (const line of lines) {
        const current = await tx.goodsReceiptItem.findUnique({ where: { id: line.item.id }, include: { supplierBillItems: { include: { bill: true } }, purchaseOrderItem: { select: { unitPrice: true } } } });
        if (current.billingExclusionReason) throw new Error("Penerimaan ini dikecualikan dari tagihan supplier.");
        if (current.purchaseOrderItem.unitPrice !== line.item.purchaseOrderItem.unitPrice) throw new Error("Harga satuan sudah berubah. Muat ulang data.");
        const billed = current.supplierBillItems.filter(row => row.bill.status !== "VOID").reduce((sum, row) => sum + row.qty - row.returnedQty, 0);
        if (line.qty > current.qty - current.returnedQty - billed + 0.000001) throw new Error("Jumlah penerimaan sudah berubah karena tagihan atau retur. Muat ulang data.");
        await tx.goodsReceiptItem.update({ where: { id: current.id }, data: { returnedQty: { increment: 0 } } });
      }
      const primaryProof = attachments[0];
      const created = await tx.supplierBill.create({ data: { includesPpn, number: await nextDailyNumber(tx, "supplierBill", "BILL"), supplierId, invoiceNumber: String(invoiceNumber).trim(), invoiceDate: new Date(invoiceDate), dueDate: dueDate ? new Date(dueDate) : null, amount: total, status: total === 0 ? "PAID" : "OPEN", notes: notes || null, proofUrl: primaryProof?.url || null, proofFileName: primaryProof?.fileName || null, proofMimeType: primaryProof?.mimeType || null, proofSize: Number.isFinite(Number(primaryProof?.size)) ? Number(primaryProof.size) : null, createdById: req.user.id, receipts: { create: allocations }, items: { create: lines.map(line => ({ receiptItemId: line.item.id, serviceAllocation: targets.get(line.item.id), qty: line.qty, unitPrice: line.unitPrice, amount: line.amount })) }, repairItems: { create: repairLines.map(line => ({ movementId: line.movement.id, qty: line.qty, unitPrice: line.unitPrice, amount: line.amount })) }, attachments: { create: attachments.map(file => ({ url: file.url, fileName: file.fileName || null, mimeType: file.mimeType || null, size: Number.isFinite(Number(file.size)) ? Number(file.size) : null })) } } });
      for (const line of lines) {
        await tx.purchaseOrderItem.update({ where: { id: line.item.purchaseOrderItemId }, data: { unitPrice: line.unitPrice } });
        if (line.item.purchaseOrderItem.partRepairId) {
          await tx.partRepair.update({ where: { id: line.item.purchaseOrderItem.partRepairId }, data: { cost: line.unitPrice } });
        }
        if (line.item.inventoryBatch) {
          const unitCost = targets.get(line.item.id)?.unitCost ?? line.unitPrice;
          await backfillLegacyConsumptionAllocations(tx, line.item.inventoryBatch);
          await tx.inventoryBatch.update({ where: { id: line.item.inventoryBatch.id }, data: { unitPrice: unitCost } });
          await tx.stockUnit.updateMany({ where: { inventoryBatchId: line.item.inventoryBatch.id }, data: { purchasePrice: unitCost } });
          await tx.truckSparePartAssignment.updateMany({ where: { stockUnit: { inventoryBatchId: line.item.inventoryBatch.id } }, data: { installCost: unitCost } });
          await refreshAllocatedMovementCosts(tx, line.item.inventoryBatch.id);
        }
        await tx.stockMovement.updateMany({ where: { note: `Penerimaan ${line.receipt.number}`, itemId: line.item.purchaseOrderItem.itemId }, data: { unitPrice: line.unitPrice, totalCost: Math.round(Number(line.item.qty) * line.unitPrice) } });
      }
      if (inventoryAmount > 0) {
        await postJournal(tx, {
          date: new Date(invoiceDate), description: `Alokasi jasa ke persediaan · ${invoiceNumber}`,
          sourceType: "SUPPLIER_BILL_SERVICE_ALLOCATION", sourceId: created.id, createdById: req.user.id,
          lines: [{ code: SYSTEM_ACCOUNTS.INVENTORY, debit: inventoryAmount }, { code: SYSTEM_ACCOUNTS.EXPENSE, credit: inventoryAmount }],
        });
      }
      const expensedLines = lines.filter(line => isRepairService(line.item.purchaseOrderItem.item) || line.item.priceSource === "BOSS_PURCHASE_TRUCK");
      const serviceDifference = expensedLines.reduce((sum, line) => sum + line.amount - Math.round(line.qty * line.item.purchaseOrderItem.unitPrice), 0);
      const difference = goodsTotal - previousValue - serviceDifference;
      if (serviceDifference) {
        const amount = Math.abs(serviceDifference);
        const accounts = [SYSTEM_ACCOUNTS.EXPENSE, SYSTEM_ACCOUNTS.AP];
        if (serviceDifference < 0) accounts.reverse();
        await postJournal(tx, { date: new Date(invoiceDate), description: `Selisih biaya langsung ${invoiceNumber}`, sourceType: "SUPPLIER_BILL_SERVICE", sourceId: created.id, createdById: req.user.id,
          lines: [{ code: accounts[0], debit: amount }, { code: accounts[1], credit: amount }] });
      }
      if (difference !== 0) await postJournal(tx, { date: new Date(invoiceDate), description: `Tagihan supplier ${invoiceNumber}`, sourceType: "SUPPLIER_BILL", sourceId: created.id, createdById: req.user.id, lines: difference > 0 ? [{ code: SYSTEM_ACCOUNTS.INVENTORY, debit: difference }, { code: SYSTEM_ACCOUNTS.AP, credit: difference }] : [{ code: SYSTEM_ACCOUNTS.AP, debit: Math.abs(difference) }, { code: SYSTEM_ACCOUNTS.INVENTORY, credit: Math.abs(difference) }] });
      if (repairTotal > 0) await postJournal(tx, { date: new Date(invoiceDate), description: `Jasa perbaikan supplier ${invoiceNumber}`, sourceType: "SUPPLIER_BILL_REPAIR", sourceId: created.id, createdById: req.user.id, lines: [{ code: SYSTEM_ACCOUNTS.EXPENSE, debit: repairTotal }, { code: SYSTEM_ACCOUNTS.AP, credit: repairTotal }] });
      return tx.supplierBill.findUnique({ where: { id: created.id }, include: { supplier: true, receipts: { include: { receipt: { include: { purchaseOrder: true } } } }, items: true, repairItems: true, attachments: true, payments: true } });
    }, { isolationLevel: "Serializable", timeout: 30000 });
    const changes = lines
      .filter(line => line.unitPrice !== line.item.purchaseOrderItem.unitPrice)
      .map(({ item, receipt, qty, unitPrice }) => {
        const poItem = item.purchaseOrderItem;
        const before = poItem.unitPrice == null ? "Belum diisi" : money(poItem.unitPrice);
        return `${poItem.item.name} · ${receipt.number} · Qty ${qty}
${before} → ${money(unitPrice)}`;
      });
    if (changes.length) {
      notifyOwnerSafely({
        event: "Perubahan harga satuan tagihan supplier",
        title: `${bill.supplier.name} · Invoice ${bill.invoiceNumber}`,
        details: [
          `Tagihan ${bill.number}`,
          `Diubah oleh ${req.user.name} (${req.user.email})`,
          ...changes,
        ].join("\n\n"),
        path: "/purchasing",
      });
    }
    res.status(201).json({ ok: true, bill });
  } catch (e) {
    if (e.code === "BILL_PRICE_FORBIDDEN") return res.status(403).json({ error: billPricePermissionError });
    res.status(e.code === "P2002" ? 409 : 400).json({ error: e.code === "P2002" ? "Nomor invoice supplier sudah pernah dicatat" : e.message || "Gagal mencatat tagihan supplier" });
  }
});

router.post("/payments", async (req, res) => {
  const { supplierBillId, payments: split } = req.body || {};
  try {
    if (!supplierBillId) throw new Error("Tagihan supplier wajib dipilih");
    if (split !== undefined && (!Array.isArray(split) || split.length !== 2 || split.some(row => row?.method !== "GIRO"))) {
      throw new Error("Pembayaran terbagi harus berisi dua giro");
    }

    const entries = (split ?? [req.body]).map(row => {
      const amount = Number(row.amount);
      if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 2147483647) {
        throw new Error("Nominal pembayaran harus berupa rupiah bulat dan lebih dari nol");
      }
      const { method, proofUrl } = row;
      if (!proofUrl && !["CASH", "GIRO", "OTHER"].includes(method)) {
        throw new Error("Bukti pembayaran wajib dilampirkan");
      }
      const giroDueAt = method === "GIRO" ? parseJakartaDate(row.giroDueAt) : null;
      if (method === "GIRO" && !giroDueAt) throw new Error("Tanggal jatuh tempo setiap giro wajib diisi dan harus valid");
      return {
        amount,
        giroDueAt,
        paidAt: supplierPaymentDate(row.paymentDate ?? ""),
        method,
        reference: typeof row.reference === "string" ? row.reference.trim() || null : null,
        proofUrl: proofUrl || null,
        proofFileName: row.proofFileName || null,
        proofMimeType: row.proofMimeType || null,
        proofSize: Number.isFinite(Number(row.proofSize)) ? Number(row.proofSize) : null,
      };
    });
    if (split && (!entries.every(row => row.reference) || entries[0].reference.toLowerCase() === entries[1].reference.toLowerCase())) {
      throw new Error("Isi dua nomor giro yang berbeda");
    }
    const total = entries.reduce((sum, row) => sum + row.amount, 0);

    const payments = await prisma.$transaction(async tx => {
      const bill = await tx.supplierBill.findUnique({ where: { id: supplierBillId }, include: { payments: true } });
      if (!bill || ["PAID", "VOID"].includes(bill.status)) throw new Error("Tagihan supplier tidak tersedia untuk dibayar");
      const committed = bill.payments.filter(row => row.status !== "UNPAID").reduce((sum, row) => sum + row.amount, 0);
      if (total > bill.amount - committed) throw new Error("Total pembayaran melebihi sisa tagihan. Muat ulang tagihan.");
      const created = [];
      for (const entry of entries) {
        created.push(await tx.purchasePayment.create({ data: {
          ...entry,
          number: await nextDailyNumber(tx, "purchasePayment", "PAY"),
          supplierBillId,
          createdById: req.user.id,
        } }));
      }
      await tx.supplierBill.update({ where: { id: supplierBillId }, data: { status: "WAITING_PAYMENT_APPROVAL" } });
      return created;
    }, { isolationLevel: "Serializable" });
    res.json(split ? { ok: true, payments } : { ok: true, payment: payments[0] });
  } catch (error) {
    if (["P2034", "P2002"].includes(error.code)) {
      return res.status(409).json({ error: "Tagihan sedang berubah. Muat ulang tagihan sebelum mengajukan lagi." });
    }
    res.status(400).json({ error: error.message });
  }
});
router.patch("/payments/:id/approve", async (req, res) => {
  if (!["OWNER", "ADMIN"].includes(req.user.role) && !req.user.canApproveSupplierPayments) {
    return res.status(403).json({ error: "Anda tidak memiliki akses untuk menyetujui pembayaran supplier" });
  }
  const { updated: payment, supplier, invoiceNumber } = await prisma.$transaction(async tx => {
    const current = await tx.purchasePayment.findUnique({ where: { id: req.params.id }, select: { id: true, status: true, paidAt: true } });
    if (!current) throw new Error("Pembayaran supplier tidak ditemukan");
    if (current.status !== "WAITING_PAYMENT_APPROVAL") throw new Error("Pembayaran supplier tidak lagi menunggu persetujuan");
    const claimed = await tx.purchasePayment.updateMany({ where: { id: req.params.id, status: current.status }, data: { status: "PAID", paidAt: current.paidAt || new Date(), approvedAt: new Date(), approvedById: req.user.id } });
    if (claimed.count !== 1) throw new Error("Pembayaran supplier sudah diproses. Muat ulang halaman.");
    const updated = await tx.purchasePayment.findUnique({ where: { id: req.params.id } });
    await postJournal(tx, { date: updated.paidAt, description: `Pembayaran supplier ${updated.number}`, sourceType: "SUPPLIER_PAYMENT", sourceId: updated.id, createdById: req.user.id, lines: [{ code: SYSTEM_ACCOUNTS.AP, debit: updated.amount }, { code: cashCode(updated.method), credit: updated.amount }] });
    let supplier, invoiceNumber;
    if (updated.supplierBillId) {
      const bill = await tx.supplierBill.findUnique({ where: { id: updated.supplierBillId }, include: { payments: true, supplier: { select: { name: true } } } });
      supplier = bill.supplier.name;
      invoiceNumber = bill.invoiceNumber;
      const paid = bill.payments.filter(row => row.status === "PAID").reduce((sum, row) => sum + row.amount, 0);
      const pending = bill.payments.some(row => row.status === "WAITING_PAYMENT_APPROVAL");
      const status = paid >= bill.amount ? "PAID" : pending ? "WAITING_PAYMENT_APPROVAL" : "PARTIALLY_PAID";
      await tx.supplierBill.update({ where: { id: bill.id }, data: { status } });
    }
    await syncSupplierPaymentExpense(tx, updated.id, req.user.id);
    return { updated, supplier, invoiceNumber };
  }, { isolationLevel: "Serializable" });
  if (req.user.canApproveSupplierPayments) await notifyOwnerSafely({
    kennethOnly: true,
    event: "Pembayaran supplier disetujui",
    title: `${supplier || "Supplier"} · Rp${payment.amount.toLocaleString("id-ID")}`,
    details: [
      `Disetujui oleh ${req.user.name} pada ${payment.approvedAt.toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })} WIB`,
      `Tagihan ${invoiceNumber || "-"}`,
      `Pembayaran ${payment.number} (${payment.method})`,
      `Tanggal rekening koran ${payment.paidAt.toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta" })}`,
    ].join("\n"),
    path: "/purchasing",
  });
  res.json({ ok: true, payment });
});
module.exports = router;
