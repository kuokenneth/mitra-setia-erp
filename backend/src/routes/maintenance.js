const { restoreReturnedBatches } = require("../utils/restoreReturnedBatches");
const { roundUnitPrice } = require("../utils/unitPrice");
// backend/src/routes/maintenance.js
const express = require("express");
const { prisma } = require("../prisma");
const { authRequired } = require("../middleware/authRequired");
const { nextDailyNumber } = require("../utils/documentNumber");
const { SYSTEM_ACCOUNTS, postJournal } = require("../services/accounting");
const { assertRetreadTarget } = require("../utils/tireRetread");

const router = express.Router();
const OIL_CHANGE_INTERVAL_KM = 8500;
const { notifyOwnerSafely } = require("../services/ownerNotifications");

function canWrite(user) {
  return ["OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"].includes(user?.role);
}

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

////////////////////////////////////////////////////
// TRUCKS FOR DROPDOWN (maintenance create)
// ✅ IMPORTANT: put BEFORE "/:id" route, so it won't be eaten by :id
// GET /maintenance/trucks?q=...
////////////////////////////////////////////////////
router.get("/trucks", authRequired, async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();

    const where = {
      status: { in: ["READY", "MAINTENANCE", "DISPATCH"] },
      ...(q ? { plateNumber: { contains: q } } : {}),
    };

    const trucks = await prisma.truck.findMany({
      where,
      orderBy: { plateNumber: "asc" },
      take: 200,
    });

    const truckIds = trucks.map((truck) => truck.id);
    const [previousOilChanges, previousServices, activeServices, activeTrips] = await Promise.all([
      prisma.truckMaintenance.findMany({
        where: { truckId: { in: truckIds }, isOilChange: true, status: "DONE" },
        orderBy: [{ oilChangedAt: "desc" }, { createdAt: "desc" }],
        select: { id: true, truckId: true, oilChangedAt: true, odometerKm: true, photos: true },
      }),
      prisma.truckMaintenance.findMany({
        where: { truckId: { in: truckIds }, status: "DONE" },
        orderBy: [{ doneAt: "desc" }, { createdAt: "desc" }],
        select: { id: true, truckId: true, title: true, status: true, createdAt: true, doneAt: true, odometerKm: true },
      }),
      prisma.truckMaintenance.findMany({
        where: { truckId: { in: truckIds }, status: "OPEN" },
        orderBy: { createdAt: "desc" },
        select: { id: true, truckId: true, number: true, title: true, createdAt: true },
      }),
      prisma.trip.findMany({
        where: { truckId: { in: truckIds }, status: { in: ["PLANNED", "DISPATCHED", "ARRIVED"] } },
        orderBy: { createdAt: "desc" },
        select: { id: true, truckId: true, status: true, phase: true, loadedAt: true, order: { select: { orderNo: true, fromText: true, toText: true } } },
      }),
    ]);
    const previousByTruck = new Map();
    for (const change of previousOilChanges) {
      if (!previousByTruck.has(change.truckId)) previousByTruck.set(change.truckId, change);
    }
    const previousServiceByTruck = new Map();
    for (const service of previousServices) {
      if (!previousServiceByTruck.has(service.truckId)) previousServiceByTruck.set(service.truckId, service);
    }
    const activeServiceByTruck = new Map();
    for (const service of activeServices) {
      if (!activeServiceByTruck.has(service.truckId)) activeServiceByTruck.set(service.truckId, service);
    }
    const activeTripByTruck = new Map();
    for (const trip of activeTrips) {
      if (!activeTripByTruck.has(trip.truckId)) activeTripByTruck.set(trip.truckId, trip);
    }

    res.json({ trucks: trucks.map((truck) => ({ ...truck, lastOilChange: previousByTruck.get(truck.id) || null, lastService: previousServiceByTruck.get(truck.id) || null, activeService: activeServiceByTruck.get(truck.id) || null, activeTrip: activeTripByTruck.get(truck.id) || null })) });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Failed to load trucks" });
  }
});

////////////////////////////////////////////////////
// LIST
// GET /maintenance?status=OPEN&truckId=...&q=...&from=...&to=...&page=1
////////////////////////////////////////////////////
router.get("/", authRequired, async (req, res) => {
  try {
    const { status, truckId, q, from, to } = req.query;
    const requestedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = 10;

    const where = {};
    if (status) where.status = status;
    if (truckId) where.truckId = truckId;

    if (from || to) {
      where.createdAt = {};
      if (from) where.createdAt.gte = new Date(from);
      if (to) where.createdAt.lte = new Date(to);
    }

    if (q && String(q).trim()) {
      const qq = String(q).trim();
      where.OR = [{ number: { contains: qq } }, { title: { contains: qq } }, { truck: { plateNumber: { contains: qq } } }];
    }

    const [total, statusCounts] = await prisma.$transaction([
      prisma.truckMaintenance.count({ where }),
      prisma.truckMaintenance.groupBy({ by: ["status"], where, _count: { _all: true } }),
    ]);
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const page = Math.min(requestedPage, totalPages);
    const jobs = await prisma.truckMaintenance.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      select: { id: true, number: true, title: true, status: true, createdAt: true, doneAt: true, truck: { select: { id: true, plateNumber: true, brand: true, model: true } } },
    });

    const summary = { total, open: 0, done: 0, cancelled: 0 };
    for (const row of statusCounts) summary[String(row.status).toLowerCase()] = row._count._all;
    res.json({ jobs, pagination: { page, limit, total, totalPages }, summary });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Failed to load maintenance list" });
  }
});

////////////////////////////////////////////////////
// CREATE
// POST /maintenance
// body: { truckId, title, note?, odometerKm? }
// ✅ Also sets truck.status = MAINTENANCE
////////////////////////////////////////////////////
router.post("/", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });

    const { truckId, title, note, odometerKm } = req.body || {};
    if (!truckId) return res.status(400).json({ error: "truckId is required" });
    if (!title || !String(title).trim()) return res.status(400).json({ error: "title is required" });
    const nextOdometer = odometerKm != null && odometerKm !== "" ? num(odometerKm, null) : null;

    const truck = await prisma.truck.findUnique({ where: { id: truckId } });
    if (!truck) return res.status(404).json({ error: "Truck not found" });
    const serviceableStatuses = new Set(["READY", "MAINTENANCE", "DISPATCH"]);
    if (!serviceableStatuses.has(truck.status)) {
      return res.status(409).json({
        error: `Kendaraan berstatus ${truck.status} belum dapat dimasukkan ke servis.`,
        code: "TRUCK_NOT_SERVICEABLE",
      });
    }

    const activeService = await prisma.truckMaintenance.findFirst({ where: { truckId, status: "OPEN" }, select: { number: true, title: true } });
    if (activeService) return res.status(409).json({ error: `Mobil sedang menjalani servis ${activeService.number} · ${activeService.title}. Selesaikan atau batalkan servis tersebut terlebih dahulu.`, code: "TRUCK_ALREADY_IN_MAINTENANCE" });

    const activeTrip = await prisma.trip.findFirst({
      where: { truckId, status: { in: ["PLANNED", "DISPATCHED", "ARRIVED"] } },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true, phase: true, loadedAt: true },
    });

    const job = await prisma.$transaction(async (tx) => {
      const duplicate = await tx.truckMaintenance.findFirst({ where: { truckId, status: "OPEN" }, select: { number: true, title: true } });
      if (duplicate) {
        const error = new Error(`Mobil sedang menjalani servis ${duplicate.number} · ${duplicate.title}. Selesaikan atau batalkan servis tersebut terlebih dahulu.`);
        error.statusCode = 409;
        throw error;
      }
      const created = await tx.truckMaintenance.create({
        data: {
          number: await nextDailyNumber(tx, "truckMaintenance", "SRV"),
          truckId,
          title: String(title).trim(),
          note: note ? String(note) : null,
          odometerKm: nextOdometer,
          status: "OPEN",
        },
        include: { truck: true },
      });

      await tx.truck.update({
        where: { id: truckId },
        data: { status: "MAINTENANCE" },
      });

      if (activeTrip?.status === "DISPATCHED") {
        await tx.trip.update({
          where: { id: activeTrip.id },
          data: { phase: "SERVICE_AT_BASE", serviceCandidateAt: null, serviceCandidateBaseId: null, gpsArrivalCandidateAt: null },
        });
      }

      return created;
    });

    res.json({ job });
  } catch (e) {
    console.error(e);
    res.status(e.statusCode || 500).json({ error: e.statusCode ? e.message : "Failed to create maintenance job" });
  }
});

// Purchase request created from a maintenance job. It remains linked to the
// service, while received goods follow the normal inventory flow.
router.post("/:id/purchase-requests", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const maintenance = await prisma.truckMaintenance.findUnique({ where: { id: req.params.id }, include: { truck: true } });
    if (!maintenance || maintenance.status !== "OPEN") return res.status(400).json({ error: "Permintaan hanya dapat dibuat pada servis yang masih terbuka" });
    const damageProofs = (Array.isArray(req.body.damageProofs) && req.body.damageProofs.length
      ? req.body.damageProofs
      : req.body.damageProofUrl ? [{ url: req.body.damageProofUrl, fileName: req.body.damageProofFileName, mimeType: req.body.damageProofMimeType, size: req.body.damageProofSize }] : [])
      .filter(proof => proof?.url && String(proof.mimeType || "").startsWith("image/"));
    const primaryProof = damageProofs[0];
    const requestedRows = Array.isArray(req.body.items) && req.body.items.length
      ? req.body.items
      : [{ itemId: req.body.itemId, newItem: req.body.newItem, qty: req.body.qty }];
    if (requestedRows.some(row => !Number.isFinite(Number(row.qty)) || Number(row.qty) <= 0)) return res.status(400).json({ error: "Jumlah setiap barang harus lebih dari nol" });
    if (requestedRows.some(row => !row.itemId && (!row.newItem || !String(row.newItem.sku || "").trim() || !String(row.newItem.name || "").trim()))) return res.status(400).json({ error: "Setiap sparepart wajib dipilih; SKU dan nama barang baru wajib diisi" });
    const requestedIds = requestedRows.map(row => row.itemId).filter(Boolean);
    if (new Set(requestedIds).size !== requestedIds.length) return res.status(400).json({ error: "Sparepart yang sama tidak boleh dipilih dua kali" });
    const existingItems = requestedIds.length ? await prisma.item.findMany({ where: { id: { in: requestedIds } } }) : [];
    if (existingItems.length !== requestedIds.length) return res.status(400).json({ error: "Salah satu sparepart tidak ditemukan" });
    if (!req.body.acknowledgeAvailableStock) {
      const availability = await Promise.all(existingItems.map(async item => ({
        item,
        qty: item.isSerialized
          ? await prisma.stockUnit.count({ where: { itemId: item.id, status: "IN_STOCK" } })
          : (await prisma.inventoryStock.aggregate({ where: { itemId: item.id }, _sum: { qty: true } }))._sum.qty || 0,
      })));
      const available = availability.filter(row => Number(row.qty) > 0);
      if (available.length) {
        return res.status(409).json({
          error: `Stok masih tersedia untuk ${available.map(row => `${row.item.name} (${Number(row.qty).toLocaleString("id-ID")} ${row.item.unit})`).join(", ")}. Periksa Inventory atau konfirmasi untuk tetap membuat permintaan.`,
          code: "STOCK_AVAILABLE",
        });
      }
    }

    const request = await prisma.$transaction(async tx => {
      const rows = [];
      for (const row of requestedRows) {
        let itemId = row.itemId;
        if (!itemId) {
          const input = row.newItem;
          const created = await tx.item.create({ data: { sku: String(input.sku).trim(), name: String(input.name).trim(), unit: String(input.unit || "PCS").trim(), isSerialized: Boolean(input.isSerialized), category: input.category || "GENERAL_SPAREPART" } });
          itemId = created.id;
        }
        rows.push({ itemId, originalQty: Number(row.qty), notes: req.body.notes ? String(req.body.notes).trim() : null });
      }
      return tx.purchaseRequest.create({ data: {
        number: await nextDailyNumber(tx, "purchaseRequest", "PR"),
        status: "WAITING_APPROVAL",
        urgency: req.body.urgency || "URGENT",
        purpose: "MAINTENANCE_STOCK_REQUEST",
        truckId: maintenance.truckId,
        maintenanceId: maintenance.id,
        directUse: true,
        reason: String(req.body.reason || `Kebutuhan sparepart servis ${maintenance.title}`).trim(),
        notes: req.body.notes ? String(req.body.notes).trim() : null,
        damageProofUrl: primaryProof?.url || null,
        damageProofFileName: primaryProof?.fileName || null,
        damageProofMimeType: primaryProof?.mimeType || null,
        damageProofSize: primaryProof?.size == null ? null : Number(primaryProof.size),
        createdById: req.user.id,
        items: { create: rows },
        damageProofs: { create: damageProofs.map(proof => ({ url: proof.url, fileName: proof.fileName || null, mimeType: proof.mimeType || null, size: Number.isFinite(Number(proof.size)) ? Number(proof.size) : null })) },
      },
      include: { items: { include: { item: true } }, damageProofs: true, maintenance: { include: { truck: true } } },
    });
    });
    await notifyOwnerSafely({
      event: "Permintaan sparepart servis",
      orderConfirmation: { id: request.id, version: request.claimVersion },
      title: `${request.number} · ${maintenance.truck?.plateNumber || "Armada"}`,
      details: `${request.items.map(row => `${row.item.name} · ${Number(row.originalQty).toLocaleString("id-ID")} ${row.item.unit}`).join(", ")} · ${request.reason}`,
      path: `/purchasing?approveRequest=${encodeURIComponent(request.id)}`,
      actionLabel: "Setujui Permintaan",
      proof: request.damageProofUrl ? { url: request.damageProofUrl, fileName: request.damageProofFileName, mimeType: request.damageProofMimeType } : undefined,
    });
    res.status(201).json({ ok: true, request });
  } catch (e) {
    res.status(e.code === "P2002" ? 409 : 400).json({ error: e.code === "P2002" ? "SKU atau nama sparepart sudah digunakan" : e.message || "Gagal membuat permintaan pembelian servis" });
  }
});

// Last time a specific sparepart was installed or consumed on this truck.
router.get("/:id/part-history/:itemId", authRequired, async (req, res) => {
  try {
    const job = await prisma.truckMaintenance.findUnique({
      where: { id: req.params.id },
      select: { truckId: true },
    });
    if (!job) return res.status(404).json({ error: "Maintenance job not found" });
    const [assignment, movement] = await Promise.all([
      prisma.truckSparePartAssignment.findFirst({
        where: { truckId: job.truckId, stockUnit: { itemId: req.params.itemId } },
        orderBy: { installedAt: "desc" },
        select: {
          installedAt: true,
          maintenance: { select: { id: true, title: true, status: true } },
          stockUnit: { select: { serialNumber: true, barcode: true } },
          createdBy: { select: { name: true } },
        },
      }),
      prisma.stockMovement.findFirst({
        where: {
          itemId: req.params.itemId,
          type: "OUT",
          maintenance: { truckId: job.truckId },
        },
        orderBy: { createdAt: "desc" },
        select: {
          createdAt: true,
          qty: true,
          maintenance: { select: { id: true, title: true, status: true } },
          createdBy: { select: { name: true } },
        },
      }),
    ]);

    const installed = assignment ? {
      usedAt: assignment.installedAt,
      qty: 1,
      serialNumber: assignment.stockUnit.serialNumber || assignment.stockUnit.barcode || null,
      maintenance: assignment.maintenance,
      createdBy: assignment.createdBy,
      source: "SERIALIZED",
    } : null;
    const consumed = movement ? {
      usedAt: movement.createdAt,
      qty: movement.qty,
      serialNumber: null,
      maintenance: movement.maintenance,
      createdBy: movement.createdBy,
      source: "STOCK",
    } : null;
    const history = [installed, consumed].filter(Boolean).sort((a, b) => new Date(b.usedAt) - new Date(a.usedAt))[0] || null;
    if (history) history.daysAgo = Math.max(0, Math.floor((Date.now() - new Date(history.usedAt).getTime()) / 86400000));
    res.json({ ok: true, history });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Gagal memuat riwayat penggantian sparepart" });
  }
});

////////////////////////////////////////////////////
// DETAIL
// GET /maintenance/:id
////////////////////////////////////////////////////
// Reuse the original OUT movement. Posting another issue would consume stock twice.
function directPurchaseWhere(truckId) {
  return {
    type: "OUT", toTruckId: truckId, maintenanceId: null, stockUnitId: null,
    note: { startsWith: "Pembelian langsung untuk " },
    batchAllocations: { some: { batch: { goodsReceiptItem: {
      priceSource: "BOSS_PURCHASE_TRUCK", returnedQty: 0,
    } } } },
  };
}

router.post("/:id/direct-purchases", authRequired, async (req, res) => {
  if (!canWrite(req.user)) return res.status(403).json({ error: "Akses ditolak" });
  const ids = req.body?.movementIds;
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string" || !id) || new Set(ids).size !== ids.length) {
    return res.status(400).json({ error: "Pilih barang yang valid." });
  }
  try {
    const linked = await prisma.$transaction(async tx => {
      const job = await tx.truckMaintenance.findUnique({ where: { id: req.params.id } });
      if (!job || job.status !== "OPEN") return false;
      const result = await tx.stockMovement.updateMany({
        where: { ...directPurchaseWhere(job.truckId), id: { in: ids } },
        data: { maintenanceId: job.id },
      });
      if (result.count !== ids.length) throw new Error("UNAVAILABLE_PURCHASE");
      return true;
    }, { isolationLevel: "Serializable" });
    if (!linked) return res.status(409).json({ error: "Servis tidak terbuka." });
    res.json({ linked: ids.length });
  } catch (error) {
    if (error.message === "UNAVAILABLE_PURCHASE" || error.code === "P2034") {
      return res.status(409).json({ error: "Data barang berubah. Muat ulang detail servis." });
    }
    console.error(error);
    res.status(500).json({ error: "Gagal menghubungkan pembelian." });
  }
});

router.get("/:id", authRequired, async (req, res) => {
  try {
    const id = req.params.id;

    const job = await prisma.truckMaintenance.findUnique({
      where: { id },
      include: {
        truck: true,
        sparePartAssignments: {
          orderBy: { installedAt: "desc" },
          include: {
            stockUnit: { include: { item: true, location: true } },
            createdBy: true,
          },
        },
        movements: {
          orderBy: { createdAt: "desc" },
          include: { item: true, fromLocation: true, toLocation: true, fromTruck: true, toTruck: true, createdBy: true, stockUnit: { include: { assignments: { orderBy: { installedAt: "desc" }, take: 1, select: { installCost: true, currency: true } } } } },
        },
        notes: {
          orderBy: { createdAt: "desc" },
          include: { createdBy: { select: { id: true, name: true, email: true, role: true } } },
        },
        purchaseRequests: { select: { id: true, number: true, status: true, urgency: true, purpose: true, directUse: true, createdAt: true, damageProofUrl: true, damageProofFileName: true, damageProofMimeType: true, damageProofs: true, purchaseOrders: { select: { id: true, number: true, status: true, createdAt: true, items: { select: { itemId: true, purchaseRequestItemId: true, qty: true, receivedQty: true } } }, orderBy: { createdAt: "desc" } }, purchaseOrderLinks: { select: { purchaseOrder: { select: { id: true, number: true, status: true, createdAt: true, items: { select: { itemId: true, purchaseRequestItemId: true, qty: true, receivedQty: true } } } } } }, items: { select: { id: true, itemId: true, originalQty: true, approvedQty: true, item: { select: { id: true, sku: true, name: true, unit: true } } } } }, orderBy: { createdAt: "desc" } },
        partRepairs: { include: { stockUnit: { include: { item: true } }, supplier: true }, orderBy: { createdAt: "desc" } },
      },
    });

    if (!job) return res.status(404).json({ error: "Maintenance job not found" });
    if (job.status === "OPEN" && canWrite(req.user)) {
      job.directPurchases = await prisma.stockMovement.findMany({
        where: directPurchaseWhere(job.truckId),
        orderBy: { createdAt: "desc" },
        select: {
          id: true, qty: true, totalCost: true, item: { select: { name: true, unit: true } },
          batchAllocations: { select: { batch: { select: {
            goodsReceipt: { select: { number: true, deliveryNote: true, receivedAt: true } },
          } } } },
        },
      });
    }
    job.purchaseRequests = job.purchaseRequests.map(request => {
      const requestItemIds = new Set(request.items.map(item => item.id));
      const ordersById = new Map([
        ...request.purchaseOrders,
        ...request.purchaseOrderLinks.map(link => link.purchaseOrder),
      ].map(order => [order.id, {
        ...order,
        items: order.items.filter(item => requestItemIds.has(item.purchaseRequestItemId)),
      }]));
      const { purchaseOrderLinks, ...requestWithoutLinks } = request;
      return {
        ...requestWithoutLinks,
        purchaseOrders: [...ordersById.values()].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
      };
    });
    const [repairSerialized, repairNonSerialized] = await Promise.all([
      prisma.truckSparePartAssignment.findMany({
        where: { truckId: job.truckId, removedAt: null, stockUnit: { status: "ASSIGNED", item: { isSerialized: true } } },
        include: { stockUnit: { include: { item: true } } },
        orderBy: { installedAt: "desc" },
      }),
      prisma.truckPartStock.findMany({
        where: { truckId: job.truckId, qty: { gt: 0 }, item: { category: { not: "OIL" } } },
        include: { item: true },
        orderBy: { item: { name: "asc" } },
      }),
    ]);
    job.repairCandidates = { serialized: repairSerialized, nonSerialized: repairNonSerialized };
    job.previousOilChange = await prisma.truckMaintenance.findFirst({
      where: { truckId: job.truckId, isOilChange: true, status: "DONE", id: { not: job.id } },
      orderBy: [{ oilChangedAt: "desc" }, { createdAt: "desc" }],
      select: { id: true, oilChangedAt: true, odometerKm: true, photos: true, movements: { where: { item: { category: "OIL" } }, include: { item: true } } },
    });
    const serializedCost = (job.sparePartAssignments || []).reduce((sum, a) => {
     if (a.removedAt) return sum;
     const v = Number(a.installCost || 0);
     return sum + (Number.isFinite(v) ? v : 0);
    }, 0);
    const nonSerializedCost = (job.movements || []).reduce((sum, movement) => {
      if (movement.stockUnitId) return sum;
      const value = Number(movement.totalCost || 0);
      if (!Number.isFinite(value)) return sum;
      if (movement.type === "OUT") return sum + value;
      if (movement.type === "IN") {
        const note = String(movement.note || "");
        if (note.startsWith("RETURN_OF:")) return sum - value;
        if (note.startsWith("REPAIR_SECOND_OF:")) return sum + value;
      }
      return sum;
    }, 0);
    const totalCost = serializedCost + nonSerializedCost;

    const currency =
      job.sparePartAssignments?.find((a) => a.currency)?.currency || "IDR";
      
    res.json({ job: { ...job, totalCost, currency } });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Failed to load maintenance job" });
  }
});

////////////////////////////////////////////////////
// UPDATE SERVICE PHOTOS
// PATCH /maintenance/:id/photos
// body: { photos: string[] }
////////////////////////////////////////////////////
router.patch("/:id/photos", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const photos = Array.isArray(req.body?.photos)
      ? req.body.photos.map((photo) => String(photo || "").trim()).filter(Boolean).slice(0, 10)
      : null;
    if (!photos) return res.status(400).json({ error: "photos must be an array" });

    const job = await prisma.truckMaintenance.update({
      where: { id: req.params.id },
      data: { photos },
      select: { id: true, photos: true },
    });
    res.json({ job });
  } catch (e) {
    res.status(e.code === "P2025" ? 404 : 400).json({ error: e.message || "Failed to update photos" });
  }
});

////////////////////////////////////////////////////
// ADD PROGRESS NOTE
// POST /maintenance/:id/notes
// body: { content }
////////////////////////////////////////////////////
router.post("/:id/notes", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const content = String(req.body?.content || "").trim();
    if (!content) return res.status(400).json({ error: "Catatan tidak boleh kosong" });
    if (content.length > 2000) return res.status(400).json({ error: "Catatan maksimal 2.000 karakter" });

    const maintenance = await prisma.truckMaintenance.findUnique({
      where: { id: req.params.id },
      select: { id: true, status: true },
    });
    if (!maintenance) return res.status(404).json({ error: "Pekerjaan servis tidak ditemukan" });
    if (maintenance.status !== "OPEN") {
      return res.status(400).json({ error: "Catatan hanya dapat ditambahkan ketika servis masih berjalan" });
    }

    const note = await prisma.maintenanceNote.create({
      data: { maintenanceId: maintenance.id, content, createdById: req.user?.id || null },
      include: { createdBy: { select: { id: true, name: true, email: true, role: true } } },
    });
    res.json({ note });
  } catch (e) {
    res.status(e.code === "P2025" ? 404 : 400).json({ error: e.message || "Gagal menambahkan catatan" });
  }
});

////////////////////////////////////////////////////
// UPDATE STATUS
// PATCH /maintenance/:id/status
// body: { status: "OPEN"|"DONE" }
// Once a service job starts it may be completed, but it must not be cancelled.
////////////////////////////////////////////////////
router.patch("/:id/status", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });

    const id = req.params.id;
    const { status } = req.body || {};
    if (status === "CANCELLED") {
      return res.status(400).json({ error: "Servis yang sudah dimulai tidak dapat dibatalkan" });
    }
    if (!["OPEN", "DONE"].includes(status)) {
      return res.status(400).json({ error: "Invalid status" });
    }

    const existing = await prisma.truckMaintenance.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: "Job not found" });
    if (status === "DONE") {
      const serviceRequests = await prisma.purchaseRequest.findMany({
        where: { maintenanceId: id, OR: [{ directUse: true }, { purpose: "MAINTENANCE_STOCK_REQUEST" }], status: { notIn: ["REJECTED", "CANCELLED"] } },
        include: {
          items: { select: { id: true, originalQty: true, approvedQty: true } },
          purchaseOrders: { where: { status: { not: "CANCELLED" } }, select: { id: true, items: { select: { purchaseRequestItemId: true, receivedQty: true } } } },
          purchaseOrderLinks: { where: { purchaseOrder: { status: { not: "CANCELLED" } } }, select: { purchaseOrder: { select: { id: true, items: { select: { purchaseRequestItemId: true, receivedQty: true } } } } } },
        },
      });
      const unfinished = serviceRequests.filter(request => {
        const orders = [...new Map([
          ...request.purchaseOrders,
          ...request.purchaseOrderLinks.map(link => link.purchaseOrder),
        ].map(order => [order.id, order])).values()];
        if (request.status !== "APPROVED" || !orders.length) return true;
        return request.items.some(item => {
          const requiredQty = Number(item.approvedQty ?? item.originalQty ?? 0);
          const receivedQty = orders.reduce((sum, order) => sum + order.items.filter(row => row.purchaseRequestItemId === item.id).reduce((itemSum, row) => itemSum + Number(row.receivedQty || 0), 0), 0);
          return receivedQty + 0.000001 < requiredQty;
        });
      });
      if (unfinished.length) return res.status(400).json({ error: `Servis belum dapat diselesaikan. Sparepart dari ${unfinished.map(request => request.number).join(", ")} belum diterima dan dipasang seluruhnya.`, code: "MAINTENANCE_PARTS_PENDING" });

      const [serializedRepairs, repairMovements] = await Promise.all([
        prisma.partRepair.findMany({
          where: { maintenanceId: id, status: "SENT" },
          include: { stockUnit: { include: { item: true } } },
        }),
        prisma.stockMovement.findMany({
          where: { maintenanceId: id, OR: [{ note: { startsWith: "NON_SERIAL_REPAIR_OF:" } }, { note: { startsWith: "REPAIR_SECOND_OF:" } }] },
          select: { id: true, note: true, item: { select: { name: true } } },
        }),
      ]);
      const receivedRepairIds = new Set(repairMovements
        .filter(movement => String(movement.note || "").startsWith("REPAIR_SECOND_OF:"))
        .map(movement => String(movement.note || "").match(/^REPAIR_SECOND_OF:([^\s·]+)/)?.[1])
        .filter(Boolean));
      const nonSerializedRepairs = repairMovements.filter(movement => String(movement.note || "").startsWith("NON_SERIAL_REPAIR_OF:") && !receivedRepairIds.has(movement.id));
      if (serializedRepairs.length || nonSerializedRepairs.length) {
        const names = [
          ...serializedRepairs.map(repair => repair.stockUnit?.item?.name || repair.stockUnit?.serialNumber || "Unit berserial"),
          ...nonSerializedRepairs.map(repair => repair.item?.name || "Barang non-serial"),
        ];
        return res.status(400).json({ error: `Servis belum dapat diselesaikan. Barang perbaikan belum kembali: ${names.join(", ")}.`, code: "MAINTENANCE_REPAIRS_PENDING" });
      }
    }
    if (status === "DONE" && existing.isOilChange) {
      const oilUsage = await prisma.stockMovement.count({
        where: { maintenanceId: id, type: "OUT", item: { category: "OIL" } },
      });
      if (!oilUsage) return res.status(400).json({ error: "Pilih dan gunakan stok kategori Oli sebelum pekerjaan diselesaikan" });
    }

    const job = await prisma.$transaction(async (tx) => {
      const updated = await tx.truckMaintenance.update({
        where: { id },
        data: {
          status,
          doneAt: status === "DONE" || status === "CANCELLED" ? new Date() : null,
        },
        include: { truck: true },
      });

      if (status === "DONE" || status === "CANCELLED") {
        const activeTrip = await tx.trip.findFirst({
          where: { truckId: updated.truckId, status: { in: ["PLANNED", "DISPATCHED", "ARRIVED"] } },
          orderBy: { createdAt: "desc" },
          select: { id: true, status: true, phase: true, loadedAt: true },
        });
        if (activeTrip?.status === "DISPATCHED" && activeTrip.phase === "SERVICE_AT_BASE") {
          await tx.trip.update({
            where: { id: activeTrip.id },
            data: { phase: activeTrip.loadedAt ? "TO_DESTINATION" : "TO_PICKUP", serviceCandidateAt: null, serviceCandidateBaseId: null, gpsArrivalCandidateAt: null },
          });
        }
        await tx.truck.update({
          where: { id: updated.truckId },
          data: { status: activeTrip?.status === "DISPATCHED" ? "DISPATCH" : "READY" },
        });
      }

      if (status === "OPEN") {
        await tx.truck.update({
          where: { id: updated.truckId },
          data: { status: "MAINTENANCE" },
        });
      }

      return updated;
    });

    res.json({ job });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Failed to update status" });
  }
});

////////////////////////////////////////////////////
// AVAILABLE SERIALIZED UNITS for assigning
// GET /maintenance/:id/available-units?itemId=...&q=...
////////////////////////////////////////////////////
router.get("/:id/available-units", authRequired, async (req, res) => {
  try {
    const { itemId } = req.query;
    const q = String(req.query.q || "").trim();
    const category = String(req.query.category || "").trim().toUpperCase();
    if (!itemId && !category && q.length < 4) {
      return res.status(400).json({ error: "Masukkan minimal 4 karakter nomor seri atau barcode" });
    }
    const units = await prisma.stockUnit.findMany({
      where: {
        ...(itemId ? { itemId: String(itemId) } : {}),
        status: "IN_STOCK",
        ...(category ? { item: { category, isSerialized: true } } : {}),
        ...(q ? { OR: [
          { serialNumber: { contains: q, mode: "insensitive" } },
          { barcode: { contains: q, mode: "insensitive" } },
        ] } : {}),
      },
      orderBy: [{ purchasedAt: "asc" }, { createdAt: "asc" }],
      include: { item: true, location: true },
      take: 200,
    });

    res.json({ units });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Failed to load available units" });
  }
});

////////////////////////////////////////////////////
// RETURN AN UNUSED SERIALIZED UNIT TO INVENTORY
////////////////////////////////////////////////////
router.post("/:id/return-unit", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const maintenanceId = req.params.id;
    const reason = String(req.body.reason || "").trim();
    const assignmentId = String(req.body.assignmentId || "");
    if (!assignmentId) return res.status(400).json({ error: "assignmentId is required" });

    const returned = await prisma.$transaction(async (tx) => {
      const job = await tx.truckMaintenance.findUnique({ where: { id: maintenanceId }, select: { id: true, status: true, truckId: true, truck: { select: { plateNumber: true } } } });
      if (!job || !["OPEN", "DONE"].includes(job.status)) throw new Error("Status servis tidak memungkinkan pengembalian");
      if ((job.status === "DONE" && !reason) || reason.length > 500) throw new Error("Isi alasan pengembalian maksimal 500 karakter");
      const assignment = await tx.truckSparePartAssignment.findFirst({
        where: { id: assignmentId, maintenanceId, truckId: job.truckId, removedAt: null },
        include: { stockUnit: { include: { item: true, inventoryBatch: true } } },
      });
      if (!assignment || assignment.stockUnit.status !== "ASSIGNED") throw new Error("Unit tidak lagi terpasang pada servis ini");
      const outMovement = await tx.stockMovement.findFirst({ where: { maintenanceId, stockUnitId: assignment.stockUnitId, type: "OUT", fromLocationId: { not: null } }, orderBy: { createdAt: "desc" } });
      const locationId = outMovement?.fromLocationId || assignment.stockUnit.inventoryBatch?.locationId;
      if (!locationId) throw new Error("Lokasi asal unit tidak ditemukan");
      const now = new Date();

      await tx.truckSparePartAssignment.update({ where: { id: assignment.id }, data: { removedAt: now, note: [assignment.note, "Pemasangan dibatalkan; kembali ke Inventory"].filter(Boolean).join(" · ") } });
      await tx.stockUnit.update({ where: { id: assignment.stockUnitId }, data: { status: "IN_STOCK", locationId, scrappedAt: null } });
      await tx.inventoryStock.upsert({ where: { itemId_locationId: { itemId: assignment.stockUnit.itemId, locationId } }, create: { itemId: assignment.stockUnit.itemId, locationId, qty: 1 }, update: { qty: { increment: 1 } } });
      if (assignment.stockUnit.inventoryBatchId) await tx.inventoryBatch.update({ where: { id: assignment.stockUnit.inventoryBatchId }, data: { remainingQty: { increment: 1 } } });
      const returnMovement = await tx.stockMovement.create({ data: { type: "IN", itemId: assignment.stockUnit.itemId, qty: 1, unitPrice: assignment.installCost, totalCost: assignment.installCost == null ? null : Math.round(assignment.installCost), note: `RETURN_ASSIGNMENT:${assignment.id} · Pemasangan dibatalkan dari ${job.truck.plateNumber}${reason ? " · Alasan: " + reason : ""}`, createdById: req.user.id, toLocationId: locationId, maintenanceId, stockUnitId: assignment.stockUnitId } });
      if (Number(assignment.installCost || 0) > 0) await postJournal(tx, { date: returnMovement.createdAt, description: `Pengembalian ${assignment.stockUnit.item.name} dari ${job.truck.plateNumber}`, sourceType: "INVENTORY_RETURN", sourceId: returnMovement.id, createdById: req.user.id, lines: [{ code: SYSTEM_ACCOUNTS.INVENTORY, debit: Number(assignment.installCost) }, { code: SYSTEM_ACCOUNTS.EXPENSE, credit: Number(assignment.installCost) }] });
      return assignment;
    }, { isolationLevel: "Serializable", timeout: 30000 });
    res.json({ returned });
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Gagal mengembalikan unit" });
  }
});

////////////////////////////////////////////////////
// RETURN UNUSED NON-SERIALIZED STOCK TO ITS SOURCE LOCATION
////////////////////////////////////////////////////
router.post("/:id/return-stock", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const maintenanceId = req.params.id;
    const movementId = String(req.body.movementId || "");
    const requestedQty = num(req.body.qty, 0);
    const reason = String(req.body.reason || "").trim();
    const supplierId = String(req.body.supplierId || "").trim();
    const disposition = String(req.body.disposition || "RETURN").toUpperCase();
    if (!movementId || requestedQty <= 0) return res.status(400).json({ error: "Movement dan jumlah pengembalian wajib diisi" });
    if (!["RETURN", "REPAIR_SECOND"].includes(disposition)) return res.status(400).json({ error: "Tindakan pengembalian tidak valid" });
    if (!reason) return res.status(400).json({ error: disposition === "REPAIR_SECOND" ? "Catatan perbaikan wajib diisi" : "Alasan pengembalian wajib diisi" });
    if (disposition === "REPAIR_SECOND" && !supplierId) return res.status(400).json({ error: "Supplier tempat perbaikan wajib dipilih" });
    if (reason.length > 500) return res.status(400).json({ error: "Catatan maksimal 500 karakter" });

    const returned = await prisma.$transaction(async (tx) => {
      const job = await tx.truckMaintenance.findUnique({ where: { id: maintenanceId }, select: { id: true, status: true, truckId: true, truck: { select: { plateNumber: true } } } });
      if (!job || !(job.status === "OPEN" || (job.status === "DONE" && disposition === "RETURN"))) throw new Error("Status servis tidak memungkinkan tindakan ini");
      const supplier = disposition === "REPAIR_SECOND" ? await tx.supplier.findUnique({ where: { id: supplierId }, select: { id: true, name: true } }) : null;
      if (disposition === "REPAIR_SECOND" && !supplier) throw new Error("Supplier tempat perbaikan tidak ditemukan");
      const movement = await tx.stockMovement.findFirst({ where: { id: movementId, maintenanceId, type: "OUT", stockUnitId: null }, include: { item: true } });
      if (!movement || !movement.fromLocationId || movement.item.isSerialized || (movement.toTruckId && movement.toTruckId !== job.truckId)) throw new Error("Pemakaian stok dari Inventory tidak ditemukan");
      if (movement.item.category === "OIL" && (disposition !== "RETURN" || movement.toTruckId !== job.truckId)) {
        throw new Error("Hanya oli cadangan dari gudang yang dapat dikembalikan ke Inventory");
      }
      const priorReturns = await tx.stockMovement.findMany({ where: { maintenanceId, OR: [{ type: "IN", note: { startsWith: `RETURN_OF:${movement.id}` } }, { type: "ADJUST", note: { startsWith: `NON_SERIAL_REPAIR_OF:${movement.id}` } }] }, select: { qty: true } });
      const alreadyReturned = priorReturns.reduce((sum, row) => sum + Number(row.qty || 0), 0);
      const availableToReturn = Number(movement.qty) - alreadyReturned;
      if (requestedQty > availableToReturn) throw new Error(`Maksimal yang dapat dikembalikan ${availableToReturn} ${movement.item.unit}`);
      const truckStock = await tx.truckPartStock.findUnique({ where: { truckId_itemId: { truckId: job.truckId, itemId: movement.itemId } } });
      if (Number(truckStock?.qty || 0) < requestedQty) throw new Error("Jumlah stok yang tercatat di mobil tidak mencukupi");
      const returnCost = movement.unitPrice == null ? null : Math.round(Number(movement.unitPrice) * requestedQty);
      await tx.truckPartStock.update({ where: { truckId_itemId: { truckId: job.truckId, itemId: movement.itemId } }, data: { qty: { decrement: requestedQty } } });
      if (disposition === "REPAIR_SECOND") {
        return tx.stockMovement.create({ data: { type: "ADJUST", itemId: movement.itemId, qty: requestedQty, unitPrice: null, totalCost: null, note: `NON_SERIAL_REPAIR_OF:${movement.id} · REPAIR_SUPPLIER_ID:${supplier.id} · REPAIR_VENDOR:${encodeURIComponent(supplier.name)} · Dikirim untuk perbaikan dari ${job.truck.plateNumber} · Catatan: ${reason}`, createdById: req.user.id, fromTruckId: job.truckId, toLocationId: movement.fromLocationId, maintenanceId } });
      }
      const returnedItem = movement.item;
      await tx.inventoryStock.upsert({ where: { itemId_locationId: { itemId: returnedItem.id, locationId: movement.fromLocationId } }, create: { itemId: returnedItem.id, locationId: movement.fromLocationId, qty: requestedQty }, update: { qty: { increment: requestedQty } } });
      const restoredBatches = await restoreReturnedBatches(tx, movement, requestedQty, alreadyReturned);
      const returnMovement = await tx.stockMovement.create({ data: { type: "IN", itemId: returnedItem.id, qty: requestedQty, unitPrice: movement.unitPrice, totalCost: returnCost, batchAllocations: { create: restoredBatches }, note: `RETURN_OF:${movement.id} · Pemakaian dibatalkan dari ${job.truck.plateNumber} · Alasan: ${reason}`, createdById: req.user.id, toLocationId: movement.fromLocationId, maintenanceId } });
      if (Number(returnCost || 0) > 0) await postJournal(tx, { date: returnMovement.createdAt, description: `Pengembalian ${returnedItem.name} dari ${job.truck.plateNumber}`, sourceType: "INVENTORY_RETURN", sourceId: returnMovement.id, createdById: req.user.id, lines: [{ code: SYSTEM_ACCOUNTS.INVENTORY, debit: returnCost }, { code: SYSTEM_ACCOUNTS.EXPENSE, credit: returnCost }] });
      return returnMovement;
    }, { isolationLevel: "Serializable", timeout: 30000 });
    res.json({ returned });
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Gagal mengembalikan stok" });
  }
});

////////////////////////////////////////////////////
// ✅ UNITS CURRENTLY ASSIGNED TO THIS TRUCK (for "Replace/Scrap" dropdown)
// GET /maintenance/:id/assigned-units?itemId=...
//
// Definition used (based on your schema):
// - unit.itemId matches
// - unit.status === "ASSIGNED"  (this is your "installed" state)
// - there exists an assignment row for this truck + that unit
////////////////////////////////////////////////////
router.get("/:id/assigned-units", authRequired, async (req, res) => {
  try {
    const maintenanceId = req.params.id;
    const itemId = String(req.query.itemId || "");
    const category = String(req.query.category || "").toUpperCase();
    if (!itemId && !category) return res.status(400).json({ error: "itemId or category is required" });

    const job = await prisma.truckMaintenance.findUnique({
      where: { id: maintenanceId },
      select: { id: true, truckId: true, status: true },
    });
    if (!job) return res.status(404).json({ error: "Maintenance job not found" });

    // Find assignments for this truck where the unit is currently ASSIGNED
    const rows = await prisma.truckSparePartAssignment.findMany({
      where: {
        truckId: job.truckId,
        removedAt: null,
        stockUnit: {
          ...(category ? {} : { itemId }),
          status: "ASSIGNED",
          item: { isSerialized: true, ...(category ? { category } : {}) },
        },
      },
      orderBy: { installedAt: "desc" },
      take: 50,
      include: {
        stockUnit: { include: { item: true, location: true } },
      },
    });
    const firstInstallations = rows.length ? await prisma.truckSparePartAssignment.groupBy({
      by: ["stockUnitId"],
      where: { stockUnitId: { in: rows.map((row) => row.stockUnitId) } },
      _min: { installedAt: true },
    }) : [];
    const firstInstalledAtByUnit = new Map(firstInstallations.map((row) => [row.stockUnitId, row._min.installedAt]));

    res.json({
      units: rows.map((a) => ({
        assignmentId: a.id,
        stockUnitId: a.stockUnitId,
        installedAt: a.installedAt,
        firstInstalledAt: firstInstalledAtByUnit.get(a.stockUnitId) || a.installedAt,
        note: a.note || null,
        stockUnit: a.stockUnit,
      })),
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Failed to load assigned units" });
  }
});

// Serialized spareparts currently installed on another truck, available as donor units.
router.get("/:id/donor-units", authRequired, async (req, res) => {
  try {
    const itemId = String(req.query.itemId || "");
    const q = String(req.query.q || "").trim();
    const job = await prisma.truckMaintenance.findUnique({ where: { id: req.params.id }, select: { truckId: true, status: true } });
    if (!job || job.status !== "OPEN") return res.status(400).json({ error: "Servis aktif tidak ditemukan" });
    if (!itemId && q.length < 4) return res.status(400).json({ error: "Masukkan minimal 4 karakter nomor seri atau barcode" });
    const assignments = await prisma.truckSparePartAssignment.findMany({
      where: { removedAt: null, truckId: { not: job.truckId }, stockUnit: {
        ...(itemId ? { itemId } : {}),
        status: "ASSIGNED",
        ...(q ? { OR: [
          { serialNumber: { contains: q, mode: "insensitive" } },
          { barcode: { contains: q, mode: "insensitive" } },
        ] } : {}),
      } },
      include: { truck: true, stockUnit: { include: { item: true } } },
      orderBy: { installedAt: "asc" }, take: 100,
    });
    res.json({ units: assignments });
  } catch (e) { res.status(400).json({ error: e.message || "Gagal memuat unit donor" }); }
});

// Non-serialized spareparts currently recorded on another truck.
router.get("/:id/donor-stock", authRequired, async (req, res) => {
  try {
    const itemId = String(req.query.itemId || "");
    const job = await prisma.truckMaintenance.findUnique({ where: { id: req.params.id }, select: { truckId: true, status: true } });
    if (!job || job.status !== "OPEN") return res.status(400).json({ error: "Servis aktif tidak ditemukan" });
    if (!itemId) return res.status(400).json({ error: "Pilih jenis sparepart" });
    const item = await prisma.item.findUnique({ where: { id: itemId }, select: { isSerialized: true, category: true } });
    if (!item || item.isSerialized) return res.status(400).json({ error: "Sparepart donor harus berupa barang non-serial" });
    if (item.category === "OIL") return res.status(400).json({ error: "Oli tidak dapat dipindahkan dari mobil donor" });
    const stocks = await prisma.truckPartStock.findMany({
      where: { itemId, truckId: { not: job.truckId }, qty: { gt: 0 } },
      include: { truck: { select: { id: true, plateNumber: true, brand: true, model: true } }, item: true },
      orderBy: { truck: { plateNumber: "asc" } },
    });
    res.json({ stocks });
  } catch (e) { res.status(400).json({ error: e.message || "Gagal memuat stok mobil donor" }); }
});

router.post("/:id/transfer-donor-stock", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const donorTruckId = String(req.body.donorTruckId || "");
    const itemId = String(req.body.itemId || "");
    const q = num(req.body.qty, 0);
    if (!donorTruckId || !itemId || q <= 0) return res.status(400).json({ error: "Mobil donor, sparepart, dan jumlah wajib diisi" });
    const movement = await prisma.$transaction(async (tx) => {
      const job = await tx.truckMaintenance.findUnique({ where: { id: req.params.id }, include: { truck: true } });
      if (!job || job.status !== "OPEN") throw new Error("Servis aktif tidak ditemukan");
      if (job.truckId === donorTruckId) throw new Error("Mobil donor harus berbeda dari mobil servis");
      const [item, donor] = await Promise.all([
        tx.item.findUnique({ where: { id: itemId } }),
        tx.truckPartStock.findUnique({ where: { truckId_itemId: { truckId: donorTruckId, itemId } }, include: { truck: true } }),
      ]);
      if (!item || item.isSerialized) throw new Error("Sparepart donor harus berupa barang non-serial");
      if (item.category === "OIL") throw new Error("Oli tidak dapat dipindahkan dari mobil donor");
      if (!donor || Number(donor.qty) < q) throw new Error(`Stok pada mobil donor tidak cukup. Tersedia: ${Number(donor?.qty || 0)}`);
      const changed = await tx.truckPartStock.updateMany({ where: { id: donor.id, qty: { gte: q } }, data: { qty: { decrement: q } } });
      if (!changed.count) throw new Error("Stok mobil donor berubah. Muat ulang lalu coba lagi");
      const target = await tx.truckPartStock.findUnique({ where: { truckId_itemId: { truckId: job.truckId, itemId } } });
      const targetQty = Number(target?.qty || 0);
      const combinedUnitPrice = donor.unitPrice == null || (targetQty > 0 && target?.unitPrice == null)
        ? null
        : roundUnitPrice(((targetQty * Number(target?.unitPrice || 0)) + (q * donor.unitPrice)) / (targetQty + q));
      await tx.truckPartStock.upsert({
        where: { truckId_itemId: { truckId: job.truckId, itemId } },
        create: { truckId: job.truckId, itemId, qty: q, unitPrice: donor.unitPrice },
        update: { qty: { increment: q }, unitPrice: combinedUnitPrice },
      });
      return tx.stockMovement.create({
        data: { type: "ADJUST", itemId, qty: q, unitPrice: donor.unitPrice, totalCost: donor.unitPrice == null ? null : Math.round(donor.unitPrice * q), fromTruckId: donorTruckId, toTruckId: job.truckId, maintenanceId: job.id, createdById: req.user.id, note: String(req.body.note || `Dipindahkan dari ${donor.truck.plateNumber} ke ${job.truck.plateNumber}`) },
        include: { item: true, fromTruck: true, toTruck: true, createdBy: true },
      });
    });
    res.json({ ok: true, movement });
  } catch (e) { res.status(400).json({ error: e.message || "Gagal memindahkan sparepart donor" }); }
});

async function disposeRemovedUnit(tx, { disposition, oldUnit, job, second, retread, fromLocationId, userId, now, note }) {
  const oldUnitId = oldUnit.id;
  const maintenanceId = job.id;
  if (disposition === "SCRAPPED") {
    await tx.stockUnit.update({ where: { id: oldUnitId }, data: { status: "SCRAPPED", scrappedAt: now, locationId: null } });
    await tx.stockMovement.create({ data: { type: "ADJUST", itemId: oldUnit.itemId, qty: 1, note: `Unit lama dilepas dan di-scrap pada ${job.title}`, createdById: userId, maintenanceId, stockUnitId: oldUnitId } });
    return;
  }
  if (oldUnit.item.category !== "TIRE" || !oldUnit.item.isSerialized) throw new Error("Hanya ban berserial yang dapat diproses");
  if (disposition === "SECOND") {
    const oldItem = oldUnit.item;
    if (oldItem.sku.endsWith("_SECOND")) throw new Error("Unit ini sudah merupakan Ban Second");
    const secondItem = await tx.item.findUnique({ where: { sku: `${oldItem.sku}_SECOND` }, select: { id: true, sku: true, category: true, isSerialized: true } });
    if (!secondItem) throw new Error(`Item tujuan ${oldItem.sku}_SECOND belum tersedia`);
    if (!secondItem.isSerialized || secondItem.category !== "TIRE") throw new Error(`Item ${secondItem.sku} harus berupa Ban berserial`);
    const locationId = String(second?.locationId || fromLocationId || "");
    if (!locationId || !(await tx.inventoryLocation.findUnique({ where: { id: locationId }, select: { id: true } }))) throw new Error("Pilih lokasi stok Ban Second");
    await tx.inventoryStock.upsert({ where: { itemId_locationId: { itemId: secondItem.id, locationId } }, create: { itemId: secondItem.id, locationId, qty: 1 }, update: { qty: { increment: 1 } } });
    await tx.stockUnit.update({ where: { id: oldUnitId }, data: { itemId: secondItem.id, locationId, inventoryBatchId: null, purchasePrice: oldUnit.purchasePrice ?? 0, status: "IN_STOCK", scrappedAt: null } });
    await tx.stockMovement.create({ data: { type: "IN", itemId: secondItem.id, qty: 1, note: `Ban dilepas dari ${job.truck.plateNumber} dan dijadikan ${secondItem.sku}${second?.notes ? ` · ${String(second.notes)}` : ""}`, createdById: userId, toLocationId: locationId, maintenanceId, stockUnitId: oldUnitId } });
  } else {
    const toItemId = String(retread?.toItemId || "");
    const supplierId = retread?.supplierId ? String(retread.supplierId) : null;
    const sentAt = retread?.sentAt ? new Date(retread.sentAt) : now;
    if (!toItemId) throw new Error("Pilih item tujuan Ban Masak");
    if (Number.isNaN(sentAt.getTime())) throw new Error("Tanggal kirim masak tidak valid");
    const targetItem = await tx.item.findUnique({ where: { id: toItemId }, select: { sku: true, name: true, category: true, isSerialized: true } });
    if (!targetItem?.isSerialized || targetItem.category !== "TIRE") throw new Error("Item tujuan harus merupakan Ban berserial");
    assertRetreadTarget(oldUnit.item, targetItem);
    if (supplierId && !(await tx.supplier.findUnique({ where: { id: supplierId }, select: { id: true } }))) throw new Error("Vendor masak ban tidak ditemukan");
    const openRetread = await tx.tireRetread.findFirst({ where: { stockUnitId: oldUnitId, status: "SENT" }, select: { id: true } });
    if (openRetread) throw new Error("Ban ini masih dalam proses masak");
    const retreadRecord = await tx.tireRetread.create({ data: { stockUnitId: oldUnitId, fromItemId: oldUnit.itemId, toItemId, supplierId, cost: 0, sentAt, notes: retread?.notes ? String(retread.notes) : note ? String(note) : null, createdById: userId }, include: { supplier: true } });
    await tx.stockUnit.update({ where: { id: oldUnitId }, data: { status: "RETREADING", locationId: null } });
    await tx.stockMovement.create({ data: { type: "OUT", itemId: oldUnit.itemId, qty: 1, note: `Dilepas dari ${job.truck.plateNumber} dan dikirim untuk masak ban${retreadRecord.supplier?.name ? ` ke ${retreadRecord.supplier.name}` : ""}`, createdById: userId, maintenanceId, stockUnitId: oldUnitId } });
  }
}

// Move the same serialized unit from another truck directly to the truck under service.
router.post("/:id/transfer-donor-unit", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const assignmentId = String(req.body.assignmentId || "");
    const returnStockUnitId = String(req.body.returnStockUnitId || "");
    const replacementStockUnitId = String(req.body.replacementStockUnitId || "");
    if (returnStockUnitId && replacementStockUnitId) return res.status(400).json({ error: "Pilih salah satu: tukar antar mobil atau ganti donor dari Inventory" });
    const removal = req.body.removal;
    if (removal != null && (returnStockUnitId || typeof removal.stockUnitId !== "string" ||
        !removal.stockUnitId || !["SECOND", "RETREADING", "SCRAPPED"].includes(removal.disposition))) {
      return res.status(400).json({ error: "Pilih ban lama dan tujuan pelepasan yang valid" });
    }
    const result = await prisma.$transaction(async tx => {
      const job = await tx.truckMaintenance.findUnique({ where: { id: req.params.id }, include: { truck: true } });
      if (!job || job.status !== "OPEN") throw new Error("Servis aktif tidak ditemukan");
      const donor = await tx.truckSparePartAssignment.findUnique({ where: { id: assignmentId }, include: { truck: true, stockUnit: { include: { item: true } } } });
      if (!donor || donor.removedAt || donor.stockUnit.status !== "ASSIGNED") throw new Error("Sparepart donor sudah tidak tersedia");
      if (donor.truckId === job.truckId) throw new Error("Unit sudah terpasang pada mobil servis ini");
      // If the donor truck is also being serviced, mirror the removal into its
      // latest open service so both workshops see the same transfer history.
      const donorJob = await tx.truckMaintenance.findFirst({
        where: { truckId: donor.truckId, status: "OPEN" },
        orderBy: { createdAt: "desc" },
        select: { id: true, number: true },
      });
      const returned = returnStockUnitId ? await tx.truckSparePartAssignment.findFirst({
        where: { truckId: job.truckId, stockUnitId: returnStockUnitId, removedAt: null },
        include: { stockUnit: true },
      }) : null;
      if (returnStockUnitId && (!returned || returned.stockUnit.status !== "ASSIGNED")) throw new Error("Unit lama yang akan dikembalikan tidak ditemukan");
      if (returned && returned.stockUnit.itemId !== donor.stockUnit.itemId) throw new Error("Unit pengganti dan unit donor harus memiliki jenis barang yang sama");
      const inventoryReplacement = replacementStockUnitId ? await tx.stockUnit.findUnique({
        where: { id: replacementStockUnitId },
        include: { location: true, item: true },
      }) : null;
      if (replacementStockUnitId && (!inventoryReplacement || inventoryReplacement.status !== "IN_STOCK")) throw new Error("Unit pengganti dari Inventory sudah tidak tersedia");
      if (inventoryReplacement && donor.stockUnit.item?.category === "TIRE" && inventoryReplacement.item?.category !== "TIRE") throw new Error("Unit pengganti harus berupa ban berserial dari Inventory");
      if (inventoryReplacement && donor.stockUnit.item?.category !== "TIRE" && inventoryReplacement.itemId !== donor.stockUnit.itemId) throw new Error("Untuk komponen selain ban, unit pengganti harus memiliki jenis barang yang sama");
      if (inventoryReplacement && !inventoryReplacement.locationId) throw new Error("Lokasi unit pengganti Inventory tidak ditemukan");
      const now = new Date();
      const donorInstallCost = donor.installCost ?? donor.stockUnit.purchasePrice ?? 0;
      const returnedInstallCost = returned ? (returned.installCost ?? returned.stockUnit.purchasePrice ?? 0) : 0;
      // The unit's value follows the physical unit. Clear it from the closed
      // assignment so fleet-cost reports do not count the same value on both
      // the donor and recipient trucks.
      await tx.truckSparePartAssignment.update({ where: { id: donor.id }, data: { removedAt: now, installCost: 0, note: [donor.note, `Dipindahkan ke ${job.truck.plateNumber} (nilai Rp${donorInstallCost} ikut unit)`].filter(Boolean).join(" · ") } });
      if (returned) await tx.truckSparePartAssignment.update({ where: { id: returned.id }, data: { removedAt: now, installCost: 0, maintenanceId: job.id, note: [returned.note, `Dikembalikan ke ${donor.truck.plateNumber} (nilai Rp${returnedInstallCost} ikut unit)`].filter(Boolean).join(" · ") } });
      if (removal) {
        if (donor.stockUnit.item.category !== "TIRE") throw new Error("Pelepasan ban lama hanya tersedia untuk donor ban");
        const oldAssignment = await tx.truckSparePartAssignment.findFirst({
          where: { truckId: job.truckId, stockUnitId: removal.stockUnitId, removedAt: null },
          include: { stockUnit: { include: { item: true } } },
        });
        if (!oldAssignment || oldAssignment.stockUnit.status !== "ASSIGNED" || oldAssignment.stockUnit.item.category !== "TIRE") throw new Error("Ban lama tidak terpasang di mobil servis ini");
        await tx.truckSparePartAssignment.update({ where: { id: oldAssignment.id }, data: { removedAt: now } });
        await disposeRemovedUnit(tx, {
          disposition: removal.disposition, oldUnit: oldAssignment.stockUnit, job,
          second: removal.second, retread: removal.retread, userId: req.user.id, now, note: req.body.note,
        });
      }
      const installed = await tx.truckSparePartAssignment.create({ data: { truckId: job.truckId, stockUnitId: donor.stockUnitId, installedAt: now, installCost: donorInstallCost, currency: donor.currency || "IDR", note: String(req.body.note || `Donor dari ${donor.truck.plateNumber}`), maintenanceId: job.id, createdById: req.user.id } });
      const returnedInstallation = returned ? await tx.truckSparePartAssignment.create({ data: { truckId: donor.truckId, stockUnitId: returned.stockUnitId, installedAt: now, installCost: returnedInstallCost, currency: returned.currency || "IDR", note: `Pertukaran dari ${job.truck.plateNumber}`, maintenanceId: donorJob?.id || job.id, createdById: req.user.id } }) : null;
      let inventoryReplacementInstallation = null;
      if (inventoryReplacement) {
        const replacementCost = inventoryReplacement.purchasePrice ?? 0;
        const decremented = await tx.inventoryStock.updateMany({ where: { itemId: inventoryReplacement.itemId, locationId: inventoryReplacement.locationId, qty: { gte: 1 } }, data: { qty: { decrement: 1 } } });
        if (!decremented.count) throw new Error("Stok unit pengganti pada lokasi Inventory sudah habis");
        inventoryReplacementInstallation = await tx.truckSparePartAssignment.create({ data: { truckId: donor.truckId, stockUnitId: inventoryReplacement.id, installedAt: now, installCost: replacementCost, currency: inventoryReplacement.currency || "IDR", note: `Pengganti dari Inventory setelah unit dipindahkan ke ${job.truck.plateNumber}`, maintenanceId: donorJob?.id || job.id, createdById: req.user.id } });
        await tx.stockUnit.update({ where: { id: inventoryReplacement.id }, data: { status: "ASSIGNED", locationId: null } });
        await tx.stockMovement.create({ data: { type: "OUT", itemId: inventoryReplacement.itemId, qty: 1, unitPrice: replacementCost, totalCost: replacementCost == null ? null : Math.round(replacementCost), stockUnitId: inventoryReplacement.id, fromLocationId: inventoryReplacement.locationId, toTruckId: donor.truckId, maintenanceId: donorJob?.id || job.id, createdById: req.user.id, note: `Unit pengganti Inventory dipasang ke ${donor.truck.plateNumber}` } });
      }
      await tx.stockMovement.create({ data: { type: "ADJUST", itemId: donor.stockUnit.itemId, qty: 0, stockUnitId: donor.stockUnitId, fromTruckId: donor.truckId, toTruckId: job.truckId, maintenanceId: job.id, createdById: req.user.id, note: `Transfer unit dari ${donor.truck.plateNumber} ke ${job.truck.plateNumber}` } });
      if (donorJob) await tx.stockMovement.create({ data: { type: "ADJUST", itemId: donor.stockUnit.itemId, qty: 0, stockUnitId: donor.stockUnitId, fromTruckId: donor.truckId, toTruckId: job.truckId, maintenanceId: donorJob.id, createdById: req.user.id, note: `Otomatis dilepas dari ${donor.truck.plateNumber} · dipindahkan ke ${job.truck.plateNumber} melalui servis ${job.number}` } });
      if (returned) await tx.stockMovement.create({ data: { type: "ADJUST", itemId: returned.stockUnit.itemId, qty: 0, stockUnitId: returned.stockUnitId, fromTruckId: job.truckId, toTruckId: donor.truckId, maintenanceId: job.id, createdById: req.user.id, note: `Unit lama dikembalikan dari ${job.truck.plateNumber} ke ${donor.truck.plateNumber}` } });
      return { installed, returnedInstallation, inventoryReplacementInstallation, donorMaintenance: donorJob || null };
    }, { isolationLevel: "Serializable" });
    res.json({ ok: true, ...result });
  } catch (e) { res.status(400).json({ error: e.message || "Gagal memindahkan sparepart" }); }
});

// Remove a unit from the serviced truck and create a traceable purchasing request for repair service.
router.post("/:id/repair-unit", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const stockUnitId = String(req.body.stockUnitId || "");
    const result = await prisma.$transaction(async tx => {
      const job = await tx.truckMaintenance.findUnique({ where: { id: req.params.id }, include: { truck: true } });
      if (!job || job.status !== "OPEN") throw new Error("Servis aktif tidak ditemukan");
      const assignment = await tx.truckSparePartAssignment.findFirst({ where: { truckId: job.truckId, stockUnitId, removedAt: null }, include: { stockUnit: { include: { item: true } } } });
      if (!assignment || assignment.stockUnit.status !== "ASSIGNED") throw new Error("Sparepart tidak sedang terpasang pada mobil ini");
      const now = new Date();
      await tx.truckSparePartAssignment.update({ where: { id: assignment.id }, data: { removedAt: now, maintenanceId: job.id, note: [assignment.note, "Dilepas untuk perbaikan"].filter(Boolean).join(" · ") } });
      await tx.stockUnit.update({ where: { id: stockUnitId }, data: { status: "REPAIRING", locationId: null } });
      const supplierId = req.body.supplierId ? String(req.body.supplierId) : null;
      if (supplierId && !(await tx.supplier.findUnique({ where: { id: supplierId }, select: { id: true } }))) throw new Error("Tempat perbaikan tidak ditemukan");
      const repair = await tx.partRepair.create({ data: { stockUnitId, maintenanceId: job.id, supplierId, sentAt: now, notes: String(req.body.notes || "").trim() || null, createdById: req.user.id } });
      await tx.stockMovement.create({ data: { type: "OUT", itemId: assignment.stockUnit.itemId, qty: 1, stockUnitId, maintenanceId: job.id, createdById: req.user.id, note: `Dilepas dari ${job.truck.plateNumber} untuk perbaikan · menunggu permintaan pembelian gabungan` } });
      return { repair };
    });
    res.json({ ok: true, ...result });
  } catch (e) { res.status(400).json({ error: e.message || "Gagal mengirim sparepart untuk perbaikan" }); }
});

router.post("/:id/repair-non-serialized", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const itemId = String(req.body.itemId || "");
    const qty = num(req.body.qty, 0);
    const supplierId = String(req.body.supplierId || "").trim();
    const notes = String(req.body.notes || "").trim();
    if (!itemId || qty <= 0) return res.status(400).json({ error: "Barang dan jumlah perbaikan wajib diisi" });
    if (!supplierId) return res.status(400).json({ error: "Supplier tempat perbaikan wajib dipilih" });
    const movement = await prisma.$transaction(async tx => {
      const job = await tx.truckMaintenance.findUnique({ where: { id: req.params.id }, include: { truck: true } });
      if (!job || job.status !== "OPEN") throw new Error("Servis aktif tidak ditemukan");
      const supplier = await tx.supplier.findUnique({ where: { id: supplierId }, select: { id: true, name: true } });
      if (!supplier) throw new Error("Supplier tempat perbaikan tidak ditemukan");
      const stock = await tx.truckPartStock.findUnique({ where: { truckId_itemId: { truckId: job.truckId, itemId } }, include: { item: true } });
      if (!stock || Number(stock.qty) < qty) throw new Error(`Stok di mobil tidak mencukupi. Tersedia ${Number(stock?.qty || 0)} ${stock?.item?.unit || "unit"}`);
      if (stock.item.category === "OIL") throw new Error("Oli tidak dapat dikirim untuk perbaikan");
      await tx.truckPartStock.update({ where: { truckId_itemId: { truckId: job.truckId, itemId } }, data: { qty: { decrement: qty } } });
      return tx.stockMovement.create({ data: { type: "ADJUST", itemId, qty, unitPrice: null, totalCost: null, note: `NON_SERIAL_REPAIR_OF:DIRECT-${job.id}-${Date.now()} · REPAIR_SUPPLIER_ID:${supplier.id} · REPAIR_VENDOR:${encodeURIComponent(supplier.name)} · Dikirim untuk perbaikan dari ${job.truck.plateNumber}${notes ? ` · Catatan: ${notes}` : ""}`, createdById: req.user.id, fromTruckId: job.truckId, maintenanceId: job.id } });
    });
    res.json({ ok: true, movement });
  } catch (e) { res.status(400).json({ error: e.message || "Gagal mengirim barang untuk perbaikan" }); }
});

// Register an outside repair job that is not represented by installed inventory,
// such as cabin bodywork, wiring, welding, or upholstery. It uses the existing
// purchasing repair queue but does not decrement truck stock.
router.post("/:id/repair-manual-item", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const name = String(req.body.name || "").trim().replace(/\s+/g, " ");
    const supplierId = String(req.body.supplierId || "").trim();
    const notes = String(req.body.notes || "").trim();
    if (!name) return res.status(400).json({ error: "Nama item atau pekerjaan perbaikan wajib diisi" });
    if (name.length > 120) return res.status(400).json({ error: "Nama item atau pekerjaan maksimal 120 karakter" });
    if (!supplierId) return res.status(400).json({ error: "Supplier tempat perbaikan wajib dipilih" });

    const movement = await prisma.$transaction(async tx => {
      const job = await tx.truckMaintenance.findUnique({ where: { id: req.params.id }, include: { truck: true } });
      if (!job || job.status !== "OPEN") throw new Error("Servis aktif tidak ditemukan");
      const supplier = await tx.supplier.findUnique({ where: { id: supplierId }, select: { id: true, name: true } });
      if (!supplier) throw new Error("Supplier tempat perbaikan tidak ditemukan");

      let item = await tx.item.findUnique({ where: { name } });
      if (item?.isSerialized) throw new Error("Nama tersebut sudah digunakan oleh barang berserial; gunakan nama pekerjaan yang lebih spesifik");
      if (!item) {
        const slug = name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 36) || "PEKERJAAN";
        const sku = `JASA_REPAIR_${slug}_${Date.now().toString(36).toUpperCase()}`;
        item = await tx.item.create({ data: { sku, name, unit: "JASA", isSerialized: false, category: "OTHER" } });
      }

      return tx.stockMovement.create({
        data: {
          type: "ADJUST", itemId: item.id, qty: 1, unitPrice: null, totalCost: null,
          note: `NON_SERIAL_REPAIR_OF:MANUAL-${job.id}-${Date.now()} · MANUAL_REPAIR_ITEM:TRUE · REPAIR_SUPPLIER_ID:${supplier.id} · REPAIR_VENDOR:${encodeURIComponent(supplier.name)} · Pekerjaan perbaikan untuk ${job.truck.plateNumber}${notes ? ` · Catatan: ${notes}` : ""}`,
          createdById: req.user.id, fromTruckId: job.truckId, maintenanceId: job.id,
        },
      });
    });
    res.json({ ok: true, movement });
  } catch (e) { res.status(400).json({ error: e.message || "Gagal mengirim pekerjaan untuk perbaikan" }); }
});

async function allocateMaintenanceStock(tx, itemId, locationId, q) {
  const batches = await tx.inventoryBatch.findMany({
    where: { itemId, locationId, remainingQty: { gt: 0 } },
    orderBy: [{ receivedAt: "asc" }, { createdAt: "asc" }],
  });
  let qtyToAllocate = q;
  let allocatedCost = 0;
  let fullyPriced = true;
  const allocatedBatches = [];
  for (const batch of batches) {
    if (qtyToAllocate <= 0) break;
    const taken = Math.min(Number(batch.remainingQty || 0), qtyToAllocate);
    if (taken <= 0) continue;
    if (batch.unitPrice == null) fullyPriced = false;
    else allocatedCost += taken * Number(batch.unitPrice);
    allocatedBatches.push({ batchId: batch.id, qty: taken });
    await tx.inventoryBatch.update({ where: { id: batch.id }, data: { remainingQty: { decrement: taken } } });
    qtyToAllocate -= taken;
  }
  if (qtyToAllocate > 0.000001) fullyPriced = false;
  const movementTotalCost = fullyPriced ? Math.round(allocatedCost) : null;
  const movementUnitPrice = movementTotalCost == null ? null : roundUnitPrice(allocatedCost / q);
  return { allocatedCost, allocatedBatches, movementTotalCost, movementUnitPrice };
}

async function addMaintenanceTruckStock(tx, truckId, itemId, q, { allocatedCost, movementTotalCost, movementUnitPrice }) {
  const existingTruckStock = await tx.truckPartStock.findUnique({ where: { truckId_itemId: { truckId, itemId } } });
  const oldQty = Number(existingTruckStock?.qty || 0);
  const oldValue = existingTruckStock?.unitPrice == null ? 0 : oldQty * Number(existingTruckStock.unitPrice);
  const addedValue = movementTotalCost == null ? 0 : allocatedCost;
  const nextUnitPrice = movementTotalCost == null || (oldQty > 0 && existingTruckStock?.unitPrice == null)
    ? null
    : roundUnitPrice((oldValue + addedValue) / (oldQty + q));
  await tx.truckPartStock.upsert({
    where: { truckId_itemId: { truckId, itemId } },
    create: { truckId, itemId, qty: q, unitPrice: movementUnitPrice },
    update: { qty: { increment: q }, unitPrice: nextUnitPrice },
  });
}

const tireAccessoryNames = {
  tube: { label: "Ban Dalam", pattern: /\bban dalam\b/i },
  flap: { label: "Selendang", pattern: /\bselendang\b/i },
};

function matchesTirePart(item, pattern) {
  return [item.name, item.sku].some(value => pattern.test(String(value || "").replace(/[_-]+/g, " ")));
}

async function recordTireAccessories(tx, { accessories, unit, job, userId, serialNumber }) {
  if (accessories == null) return;
  if (unit.item.category !== "TIRE") {
    throw new Error("Komponen pemasangan hanya tersedia untuk ban");
  }

  if (accessories.tube?.qty > 0 && accessories.flap?.qty > 0 && accessories.tube.itemId === accessories.flap.itemId) {
    throw new Error("Ban Dalam dan Selendang harus menggunakan item terpisah");
  }

  for (const [key, { label, pattern }] of Object.entries(tireAccessoryNames)) {
    const entry = accessories[key];
    if (!Number.isSafeInteger(entry?.qty) || entry.qty < 0) throw new Error(`Jumlah ${label} harus berupa bilangan bulat minimal 0`);
    if (entry.qty === 0) continue;
    if (!unit.locationId) throw new Error("Lokasi stok ban tidak ditemukan");
    if (typeof entry.itemId !== "string" || !entry.itemId) throw new Error(`Pilih item ${label}`);
    const item = await tx.item.findUnique({ where: { id: entry.itemId } });
    if (!item || item.isSerialized || !matchesTirePart(item, pattern)) throw new Error(`Pilih item ${label} non-serial yang valid`);

    const { qty } = entry;
    const locationId = unit.locationId;
    const stock = await tx.inventoryStock.updateMany({
      where: { itemId: item.id, locationId, qty: { gte: qty } },
      data: { qty: { decrement: qty } },
    });
    if (stock.count !== 1) throw new Error(`Stok ${item.name} di lokasi ban tidak mencukupi`);
    const costs = await allocateMaintenanceStock(tx, item.id, locationId, qty);
    await addMaintenanceTruckStock(tx, job.truckId, item.id, qty, costs);
    const movement = await tx.stockMovement.create({
      data: {
        type: "OUT",
        itemId: item.id,
        qty,
        unitPrice: costs.movementUnitPrice,
        totalCost: costs.movementTotalCost,
        fromLocationId: locationId,
        toTruckId: job.truckId,
        maintenanceId: job.id,
        createdById: userId,
        note: `${label} untuk pemasangan ${unit.item.name} · Seri ${serialNumber}`,
        batchAllocations: { create: costs.allocatedBatches },
      },
    });
    if (costs.movementTotalCost > 0) {
      await postJournal(tx, {
        date: movement.createdAt,
        description: `Pemakaian ${item.name} untuk ${job.title}`,
        sourceType: "INVENTORY_USAGE",
        sourceId: movement.id,
        createdById: userId,
        lines: [
          { code: SYSTEM_ACCOUNTS.EXPENSE, debit: costs.movementTotalCost },
          { code: SYSTEM_ACCOUNTS.INVENTORY, credit: costs.movementTotalCost },
        ],
      });
    }
  }
}

////////////////////////////////////////////////////
// ASSIGN SERIALIZED STOCK UNIT to maintenance
// POST /maintenance/:id/assign-unit
// body: { stockUnitId, note?, replaceStockUnitId? }
//
// ✅ If replaceStockUnitId provided:
// - verify old unit is ASSIGNED to this truck + same item
// - scrap old unit (same concept as Inventory scrap)
// - create SCRAP movement for old unit
//
// ✅ Always:
// - decrement InventoryStock.qty by 1 at new unit's location
// - create assignment
// - mark new unit as ASSIGNED and remove from location
// - create OUT movement (qty=1)
////////////////////////////////////////////////////
// ASSIGN SERIALIZED STOCK UNIT to maintenance
// POST /maintenance/:id/assign-unit
// body: { stockUnitId, note?, replaceStockUnitId? }
// POST /maintenance/:id/assign-unit
router.post("/:id/assign-unit", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });

    const maintenanceId = req.params.id;
    const { stockUnitId, serialNumber, note, replaceStockUnitId, replaceDisposition = "IN_STOCK", retread, second, tireAccessories } = req.body || {};
    if (!stockUnitId) return res.status(400).json({ error: "stockUnitId is required" });

    // ✅ Read-only fetches OUTSIDE transaction (faster + safer)
    const job = await prisma.truckMaintenance.findUnique({
      where: { id: maintenanceId },
      include: { truck: true },
    });
    if (!job) return res.status(404).json({ error: "Maintenance job not found" });
    if (job.status !== "OPEN") return res.status(400).json({ error: "Job is not OPEN" });

    const unit = await prisma.stockUnit.findUnique({
      where: { id: stockUnitId },
      include: { item: true, location: true },
    });
    if (!unit) return res.status(404).json({ error: "Stock unit not found" });
    if (unit.status !== "IN_STOCK") return res.status(400).json({ error: "Stock unit not available" });
    const finalSerial = unit.serialNumber || String(serialNumber || "").trim();
    if (!finalSerial) return res.status(400).json({ error: "Nomor seri wajib diisi saat unit akan dipasang" });

    const now = new Date();
    const fromLocationId = unit.locationId || null;
    const unitPrice = Number.isFinite(Number(unit.purchasePrice)) ? Math.max(0, Number(unit.purchasePrice)) : 0;

    // ✅ Make transaction shorter + allow more time on hosted DB
    const created = await prisma.$transaction(
      async (tx) => {
        if (!unit.serialNumber) {
          const duplicate = await tx.stockUnit.findFirst({ where: { serialNumber: finalSerial, id: { not: unit.id } }, select: { id: true } });
          if (duplicate) throw new Error("Nomor seri sudah digunakan oleh unit lain");
          await tx.stockUnit.update({ where: { id: unit.id }, data: { serialNumber: finalSerial } });
        }
        // ----------------------------
        // (0) OPTIONAL: REPLACE / REMOVE OLD UNIT
        // ----------------------------
        if (replaceStockUnitId) {
          const oldUnitId = String(replaceStockUnitId);

          // use select (lighter than include)
          const oldUnit = await tx.stockUnit.findUnique({
            where: { id: oldUnitId },
            select: { id: true, itemId: true, serialNumber: true, barcode: true, inventoryBatchId: true, purchasePrice: true, item: { select: { sku: true, name: true, category: true, isSerialized: true } } },
          });
          if (!oldUnit) throw new Error("Replace unit not found");

          const activeAssign = await tx.truckSparePartAssignment.findFirst({
            where: { truckId: job.truckId, stockUnitId: oldUnitId, removedAt: null },
            orderBy: { installedAt: "desc" },
            select: { id: true },
          });
          if (!activeAssign) throw new Error("Replace unit is not currently installed on this truck");

          await tx.truckSparePartAssignment.update({
            where: { id: activeAssign.id },
            data: { removedAt: now },
          });

          if (["SECOND", "RETREADING", "SCRAPPED"].includes(replaceDisposition)) {
            await disposeRemovedUnit(tx, { disposition: replaceDisposition, oldUnit, job, second, retread, fromLocationId, userId: req.user.id, now, note });
          } else if (replaceDisposition === "REPAIRING") {
            await tx.stockUnit.update({ where: { id: oldUnitId }, data: { status: "REPAIRING", locationId: null } });
            await tx.partRepair.create({ data: { stockUnitId: oldUnitId, maintenanceId, sentAt: now, notes: note ? String(note) : null, createdById: req.user.id } });
            await tx.stockMovement.create({ data: { type: "OUT", itemId: oldUnit.itemId, qty: 1, note: "Unit lama dilepas untuk perbaikan · menunggu permintaan pembelian gabungan", createdById: req.user.id, maintenanceId, stockUnitId: oldUnitId } });
          } else {
            if (!fromLocationId) throw new Error("Lokasi pengembalian unit lama tidak tersedia");
            await tx.inventoryStock.upsert({ where: { itemId_locationId: { itemId: oldUnit.itemId, locationId: fromLocationId } }, create: { itemId: oldUnit.itemId, locationId: fromLocationId, qty: 1 }, update: { qty: { increment: 1 } } });
            if (oldUnit.inventoryBatchId) await tx.inventoryBatch.update({ where: { id: oldUnit.inventoryBatchId }, data: { remainingQty: { increment: 1 } } });
            await tx.stockUnit.update({ where: { id: oldUnitId }, data: { status: "IN_STOCK", scrappedAt: null, locationId: fromLocationId } });
            await tx.stockMovement.create({ data: { type: "IN", itemId: oldUnit.itemId, qty: 1, note: `Unit lama kembali ke Inventory dari ${job.truck.plateNumber}`, createdById: req.user.id, toLocationId: fromLocationId, maintenanceId, stockUnitId: oldUnitId } });
          }
        }

        // ----------------------------
        // (1) decrement InventoryStock at unit's location (fast + safe)
        // ----------------------------
        if (fromLocationId) {
          // ensure row exists
          await tx.inventoryStock.upsert({
            where: { itemId_locationId: { itemId: unit.itemId, locationId: fromLocationId } },
            create: { itemId: unit.itemId, locationId: fromLocationId, qty: 0 },
            update: {},
          });

          // decrement only if qty >= 1 (prevents going negative)
          const dec = await tx.inventoryStock.updateMany({
            where: {
              itemId: unit.itemId,
              locationId: fromLocationId,
              qty: { gte: 1 },
            },
            data: { qty: { decrement: 1 } },
          });

          if (dec.count === 0) {
            throw new Error("Not enough stock at this location (qty is 0)");
          }
        }

        // ----------------------------
        // (2) create assignment (NO include here)
        // ----------------------------
        const assignment = await tx.truckSparePartAssignment.create({
          data: {
            truckId: job.truckId,
            stockUnitId: unit.id,
            installedAt: now,
            note: note ? String(note) : null,
            createdById: req.user?.id || null,
            maintenanceId,
            installCost: unitPrice,
            currency: unit.currency || "IDR",
          },
        });

        // ----------------------------
        // (3) mark new unit as ASSIGNED and remove from location
        // ----------------------------
        const claimed = await tx.stockUnit.updateMany({
          where: { id: unit.id, status: "IN_STOCK", locationId: fromLocationId },
          data: { status: "ASSIGNED", locationId: null },
        });
        if (claimed.count !== 1) throw new Error("Unit sudah dipasang atau dipindahkan");
        await recordTireAccessories(tx, { accessories: tireAccessories, unit, job, userId: req.user.id, serialNumber: finalSerial });

        // ----------------------------
        // (4) create OUT movement
        // ----------------------------
        const outMovement = await tx.stockMovement.create({
          data: {
            type: "OUT",
            itemId: unit.itemId,
            qty: 1,
            unitPrice,
            totalCost: unitPrice == null ? null : Math.round(unitPrice),
            note: `Assigned to maintenance: ${job.title}`,
            createdById: req.user?.id || null,
            fromLocationId,
            toLocationId: null,
            maintenanceId,
            stockUnitId: unit.id,
          },
        });
        if (unitPrice > 0) await postJournal(tx, { date: outMovement.createdAt, description: `Pemakaian ${unit.item.name} untuk ${job.title}`, sourceType: "INVENTORY_USAGE", sourceId: outMovement.id, createdById: req.user.id, lines: [{ code: SYSTEM_ACCOUNTS.EXPENSE, debit: unitPrice }, { code: SYSTEM_ACCOUNTS.INVENTORY, credit: unitPrice }] });

        return assignment;
      },
      { maxWait: 10000, timeout: 20000 } // ✅ important on hosted DB
    );

    // ✅ Fetch full include OUTSIDE transaction (fast + avoids tx timeout)
    const assignmentFull = await prisma.truckSparePartAssignment.findUnique({
      where: { id: created.id },
      include: {
        stockUnit: { include: { item: true, location: true } },
        createdBy: true,
      },
    });

    res.json({ assignment: assignmentFull });
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Failed to assign stock unit" });
  }
});


////////////////////////////////////////////////////
// ASSIGN / CONSUME UN-SERIALIZED ITEM to maintenance
// POST /maintenance/:id/assign-item
// body: { itemId, locationId, qty, note? }
//
// - item must be isSerialized === false
// - checks InventoryStock has enough qty at location
// - decreases stock
// - creates OUT movement (qty = qty)
// - returns movement
////////////////////////////////////////////////////
router.post("/:id/assign-item", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });

    const maintenanceId = req.params.id;
    const { itemId, locationId, qty, note } = req.body || {};

    if (!itemId) return res.status(400).json({ error: "itemId is required" });
    if (!locationId) return res.status(400).json({ error: "locationId is required" });

    const q = num(qty, 0);
    if (q <= 0) return res.status(400).json({ error: "qty must be > 0" });

    const job = await prisma.truckMaintenance.findUnique({
      where: { id: maintenanceId },
      include: { truck: true },
    });
    if (!job) return res.status(404).json({ error: "Maintenance job not found" });

    const item = await prisma.item.findUnique({ where: { id: String(itemId) } });
    if (!item) return res.status(404).json({ error: "Item not found" });

    if (item.isSerialized) {
      return res.status(400).json({ error: "This item is serialized. Use assign-unit instead." });
    }

    const movement = await prisma.$transaction(async (tx) => {
      // Ensure stock row exists
      await tx.inventoryStock.upsert({
        where: { itemId_locationId: { itemId: item.id, locationId: String(locationId) } },
        create: { itemId: item.id, locationId: String(locationId), qty: 0 },
        update: {},
      });

      const row = await tx.inventoryStock.findUnique({
        where: { itemId_locationId: { itemId: item.id, locationId: String(locationId) } },
      });

      const current = row?.qty || 0;
      if (current < q) {
        throw new Error(`Not enough stock. Available: ${current}, requested: ${q}`);
      }

      await tx.inventoryStock.update({
        where: { itemId_locationId: { itemId: item.id, locationId: String(locationId) } },
        data: { qty: current - q },
      });

      // Create OUT movement (no stockUnitId)
      const mv = await tx.stockMovement.create({
        data: {
          type: "OUT",
          itemId: item.id,
          qty: q,
          note: note ? String(note) : `Used in maintenance: ${job.title}`,
          createdById: req.user?.id || null,
          fromLocationId: String(locationId),
          toLocationId: null,
          maintenanceId,
          stockUnitId: null,
        },
        include: {
          item: true,
          fromLocation: true,
          toLocation: true,
          createdBy: true,
          stockUnit: true,
        },
      });

      return mv;
    });

    res.json({ movement });
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Failed to assign item" });
  }
});

////////////////////////////////////////////////////
// USE NON-SERIALIZED STOCK (qty)
// POST /maintenance/:id/use-stock
// body: { itemId, locationId, qty, note? }
////////////////////////////////////////////////////
router.post("/:id/use-stock", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });

    const maintenanceId = req.params.id;
    const { itemId, locationId, qty, note, oilUsageType, oilChangedAt, odometerKm } = req.body || {};

    if (!itemId) return res.status(400).json({ error: "itemId is required" });
    if (!locationId) return res.status(400).json({ error: "locationId is required" });

    const q = num(qty, 0);
    if (q <= 0) return res.status(400).json({ error: "qty must be > 0" });

    const job = await prisma.truckMaintenance.findUnique({
      where: { id: maintenanceId },
      select: { id: true, title: true, truckId: true, status: true },
    });
    if (!job) return res.status(404).json({ error: "Maintenance job not found" });
    if (job.status !== "OPEN") return res.status(400).json({ error: "Job is not OPEN" });

    const item = await prisma.item.findUnique({ where: { id: String(itemId) } });
    if (!item) return res.status(404).json({ error: "Item not found" });
    if (item.isSerialized) return res.status(400).json({ error: "Item is serialized. Use Assign Unit instead." });
    let oilDate = null;
    let oilOdometer = null;
    const normalizedOilUsageType = item.category === "OIL" ? String(oilUsageType || "CHANGE").toUpperCase() : null;
    if (item.category === "OIL" && !["CHANGE", "RESERVE"].includes(normalizedOilUsageType)) {
      return res.status(400).json({ error: "Tujuan pemakaian oli tidak valid" });
    }
    if (item.category === "OIL" && normalizedOilUsageType === "CHANGE") {
      oilDate = oilChangedAt ? new Date(oilChangedAt) : null;
      oilOdometer = odometerKm != null && odometerKm !== "" ? num(odometerKm, null) : null;
      if (!oilDate || Number.isNaN(oilDate.getTime())) return res.status(400).json({ error: "Tanggal ganti oli wajib diisi" });
      if (!Number.isInteger(oilOdometer) || oilOdometer < 0) return res.status(400).json({ error: "Odometer saat ganti oli wajib diisi dengan angka yang valid" });
      const previous = await prisma.truckMaintenance.findFirst({
        where: { truckId: job.truckId, isOilChange: true, status: "DONE", id: { not: job.id } },
        orderBy: [{ oilChangedAt: "desc" }, { createdAt: "desc" }],
      });
      if (previous?.odometerKm != null && oilOdometer < previous.odometerKm) {
        return res.status(400).json({ error: `Odometer baru tidak boleh lebih rendah dari riwayat terakhir (${previous.odometerKm} km)` });
      }
      const previousOdometer = Number(previous?.odometerKm || 0);
      const distanceSinceLastChange = oilOdometer - previousOdometer;
      if (previous?.odometerKm != null && distanceSinceLastChange < OIL_CHANGE_INTERVAL_KM) {
        const minimumOdometer = previousOdometer + OIL_CHANGE_INTERVAL_KM;
        const remainingKm = OIL_CHANGE_INTERVAL_KM - distanceSinceLastChange;
        return res.status(400).json({
          error: `Ganti oli hanya dapat dilakukan setelah kendaraan berjalan minimal ${OIL_CHANGE_INTERVAL_KM.toLocaleString("id-ID")} km. Odometer minimal ${minimumOdometer.toLocaleString("id-ID")} km (kurang ${remainingKm.toLocaleString("id-ID")} km).`,
        });
      }
      if (previous?.oilChangedAt && oilDate < previous.oilChangedAt) {
        return res.status(400).json({ error: "Tanggal ganti oli baru tidak boleh lebih awal dari riwayat terakhir" });
      }
    }

    const movement = await prisma.$transaction(async (tx) => {
      const stock = await tx.inventoryStock.updateMany({
        where: { itemId: item.id, locationId: String(locationId), qty: { gte: q } },
        data: { qty: { decrement: q } },
      });
      if (stock.count !== 1) throw new Error("Stok barang di lokasi tidak mencukupi");

      const { allocatedCost, allocatedBatches, movementTotalCost, movementUnitPrice } =
        await allocateMaintenanceStock(tx, item.id, String(locationId), q);

      if (item.category === "OIL" && normalizedOilUsageType === "CHANGE") {
        await tx.truckMaintenance.update({
          where: { id: maintenanceId },
          data: { isOilChange: true, oilChangedAt: oilDate, odometerKm: oilOdometer },
        });
      }

      // Sparepart non-serial dan oli cadangan menjadi stok bawaan kendaraan.
      // Oli yang langsung dipakai untuk ganti oli tidak dimasukkan ke stok kendaraan.
      if (item.category !== "OIL" || normalizedOilUsageType === "RESERVE") {
        await addMaintenanceTruckStock(tx, job.truckId, item.id, q, { allocatedCost, movementTotalCost, movementUnitPrice });
      }

      const movement = await tx.stockMovement.create({
        data: {
          type: "OUT",
          itemId: item.id,
          qty: q,
          unitPrice: movementUnitPrice,
          totalCost: movementTotalCost,
          note: note ? String(note) : normalizedOilUsageType === "RESERVE" ? `Stok cadangan oli: ${job.title}` : `Used in maintenance: ${job.title}`,
          createdById: req.user?.id || null,
          fromLocationId: String(locationId),
          toLocationId: null,
          toTruckId: normalizedOilUsageType === "RESERVE" ? job.truckId : null,
          maintenanceId,
          stockUnitId: null,
        },
        include: {
          item: true,
          fromLocation: true,
          toLocation: true,
          createdBy: true,
          stockUnit: true,
        },
      });
      if (allocatedBatches.length) {
        await tx.stockMovementBatchAllocation.createMany({
          data: allocatedBatches.map(allocation => ({ ...allocation, movementId: movement.id })),
        });
      }
      if (Number(movementTotalCost || 0) > 0) await postJournal(tx, { date: movement.createdAt, description: `Pemakaian ${item.name} untuk ${job.title}`, sourceType: "INVENTORY_USAGE", sourceId: movement.id, createdById: req.user.id, lines: [{ code: SYSTEM_ACCOUNTS.EXPENSE, debit: movementTotalCost }, { code: SYSTEM_ACCOUNTS.INVENTORY, credit: movementTotalCost }] });
      return movement;
    });

    res.json({ movement });
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Failed to use stock" });
  }
});


module.exports = router;
