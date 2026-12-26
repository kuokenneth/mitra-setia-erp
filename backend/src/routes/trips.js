const { correctWeight, WeightConflict } = require("../services/arrivalWeight");
const { notifyOwnerSafely } = require("../services/ownerNotifications");
const { allocationStatus } = require("../utils/orderProgress");
const { separateDOs, finishDO } = require("../utils/doCompletion");
const { canFinishStops } = require("../utils/tripCompletion");
// backend/src/routes/trips.js
const express = require("express");
const { prisma } = require("../prisma");
const { authRequired } = require("../middleware/authRequired");
const { nextDailyNumber } = require("../utils/documentNumber");
const { readMaterialInvoiceExcel } = require("../utils/materialInvoiceExcel");
const { esc, num, money, date, documentHtml, sendPrintable } = require("../utils/printDocument");

const router = express.Router();

function canWrite(user) {
  return ["OWNER", "ADMIN", "STAFF"].includes(user?.role);
}

function isDriver(user) {
  return user?.role === "DRIVER";
}

function str(v) {
  const s = String(v ?? "").trim();
  return s.length ? s : null;
}

function toDate(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function endOfToday() {
  const d = new Date();
  d.setHours(23, 59, 59, 999);
  return d;
}

const ACTIVE_TRIP_STATUSES = ["PLANNED", "DISPATCHED", "ARRIVED"];

function materialWeightKg(invoices) {
  const lines = (invoices || []).flatMap(invoice => invoice.lines || []);
  if (!lines.length) return null;
  let total = 0;
  for (const line of lines) {
    if (line.sharedWeight) continue;
    const explicitKg = Number(line.totalKg);
    if (line.totalKg != null && Number.isFinite(explicitKg) && explicitKg > 0) {
      total += explicitKg;
      continue;
    }
    const qty = Number(line.qty);
    const unit = String(line.unit || "").trim().toUpperCase();
    if (!Number.isFinite(qty) || qty <= 0 || !["KG", "TON"].includes(unit)) return null;
    total += unit === "TON" ? qty * 1000 : qty;
  }
  return total > 0 ? total : null;
}

async function nextSingleTripNumber(tx) {
  return nextDailyNumber(tx, "trip", "TRIP", { field: "tripNo" });
}

/**
 * Truck status helpers
 */
function desiredTruckStatusForTripStatus(tripStatus) {
  const s = String(tripStatus || "").toUpperCase();
  if (s === "DISPATCHED" || s === "ARRIVED") return "DISPATCH";
  if (s === "COMPLETED" || s === "CANCELLED") return "READY";
  if (s === "PLANNED") return "READY"; // reserve logic optional
  return null;
}

function sameLocation(a, b) {
  const normalize = (v) => String(v || "").trim().toLocaleLowerCase("id-ID");
  return Boolean(normalize(a) && normalize(a) === normalize(b));
}

function sackLoad(body, order = null) {
  const sackCount = Number(body?.sackCount);
  const kgPerSack = Number(body?.kgPerSack);
  if (!Number.isInteger(sackCount) || sackCount <= 0) throw new Error("Jumlah sak harus berupa bilangan bulat lebih dari nol");
  if (!Number.isFinite(kgPerSack) || kgPerSack <= 0) throw new Error("Berat per sak harus lebih dari nol");
  const plannedWeightKg = sackCount * kgPerSack;
  const unit = String(order?.unit || "KG").trim().toUpperCase();
  const orderQty = ["SAK", "BAG", "ZAK"].includes(unit) ? sackCount : unit === "TON" ? plannedWeightKg / 1000 : plannedWeightKg;
  if (order?.qty != null && !["SAK", "BAG", "ZAK", "TON", "KG"].includes(unit)) throw new Error(`Satuan order ${order.unit} belum mendukung perhitungan sak`);
  return { sackCount, kgPerSack, plannedWeightKg, orderQty, orderUnit: order?.unit || "KG" };
}

function singleTripLoad(body, cargoCategory) {
  if (cargoCategory === "MATERIAL") return null;
  if (cargoCategory !== "CANGKANG" || (body.plannedWeightKg === undefined && body.sackCount != null)) {
    return sackLoad(body);
  }
  const plannedWeightKg = Number(body.plannedWeightKg);
  if (!Number.isFinite(plannedWeightKg) || plannedWeightKg <= 0) throw new Error("Berat muatan (kg) harus lebih dari nol");
  return { plannedWeightKg, sackCount: null, kgPerSack: null };
}

async function refreshTripPlannedWeight(tx, tripId) {
  const allocations = await tx.tripOrderAllocation.findMany({ where: { tripId }, select: { plannedWeightKg: true } });
  const plannedWeightKg = allocations.reduce((sum, item) => sum + Number(item.plannedWeightKg || 0), 0);
  await tx.trip.update({ where: { id: tripId }, data: { qtyPlanned: plannedWeightKg || null, unitSnap: plannedWeightKg ? "KG" : null, plannedWeightKg: plannedWeightKg || null } });
}

function distanceMeters(lat1, lng1, lat2, lng2) {
  const radians = (value) => value * Math.PI / 180;
  const dLat = radians(lat2 - lat1);
  const dLng = radians(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function updateTruckOperationalState(tx, trip, nextStatus, timestamp) {
  if (!trip?.truckId) return;

  const truck = await tx.truck.findUnique({ where: { id: trip.truckId } });
  if (!truck || ["MAINTENANCE", "INACTIVE"].includes(truck.status)) return;

  const origin = str(trip.fromText);
  const baseLocation = truck.baseLocation || origin || truck.currentLocation;

  if (nextStatus === "DISPATCHED") {
    await tx.truck.update({
      where: { id: truck.id },
      data: {
        status: "DISPATCH",
        baseLocation: truck.baseLocation || origin || undefined,
        availableForBackhaul: false,
        idleSince: null,
      },
    });
    return;
  }

  if (nextStatus === "ARRIVED") {
    await tx.truck.update({
      where: { id: truck.id },
      data: {
        status: "DISPATCH",
        baseLocation: truck.baseLocation || origin || undefined,
      },
    });
    return;
  }

  if (["COMPLETED", "CANCELLED"].includes(nextStatus)) {
    const other = await tx.trip.findFirst({ where: { truckId: trip.truckId, id: { not: trip.id }, status: { in: ["DISPATCHED", "ARRIVED"] } }, select: { purpose: true } });
    if (other) {
      await tx.truck.update({ where: { id: truck.id }, data: { status: other.purpose === "EMPTY_RETURN" ? "RETURNING_EMPTY" : "DISPATCH", availableForBackhaul: false, idleSince: null } });
      return;
    }
  }

  if (nextStatus === "COMPLETED") {
    const gpsLocation = truck.currentLocation;
    const awayFromBase = Boolean(baseLocation && gpsLocation && !sameLocation(baseLocation, gpsLocation));
    await tx.truck.update({
      where: { id: truck.id },
      data: {
        status: "READY",
        baseLocation: truck.baseLocation || origin || undefined,
        availableForBackhaul: awayFromBase,
        idleSince: awayFromBase ? timestamp : null,
      },
    });
    return;
  }

  if (nextStatus === "CANCELLED") {
    const location = truck.currentLocation || origin;
    const awayFromBase = Boolean(baseLocation && location && !sameLocation(baseLocation, location));
    await tx.truck.update({
      where: { id: truck.id },
      data: {
        status: awayFromBase ? "WAITING_BACKHAUL" : "READY",
        availableForBackhaul: awayFromBase,
        idleSince: awayFromBase ? timestamp : null,
      },
    });
  }
}

async function safeUpdateTruckStatus(tx, truckId, nextTruckStatus) {
  if (!truckId || !nextTruckStatus) return;

  const t = await tx.truck.findUnique({
    where: { id: truckId },
    select: { id: true, status: true },
  });
  if (!t) return;

  // Do NOT override special states
  if (["MAINTENANCE", "INACTIVE"].includes(t.status)) return;

  // Only auto-manage normal operational statuses
  if (!["READY", "DISPATCH", "WAITING_BACKHAUL", "RETURNING_EMPTY"].includes(t.status)) return;

  if (nextTruckStatus === "READY") {
    const other = await tx.trip.findFirst({ where: { truckId, status: { in: ["DISPATCHED", "ARRIVED"] } }, select: { id: true } });
    if (other) return;
  }
  if (t.status === nextTruckStatus) return;

  await tx.truck.update({
    where: { id: truckId },
    data: { status: nextTruckStatus },
  });
}

/**
 * Helper: recompute order status when a trip changes.
 */
async function recomputeOrderStatus(tx, orderId) {
  if (!orderId) return;
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: { id: true, status: true, qty: true },
  });
  if (!order) return;

  if (order.status === "CANCELLED") return;

  const allocations = await tx.tripOrderAllocation.findMany({
    where: { orderId },
    select: { qtyPlanned: true, qtyActual: true, actualWeightKg: true, destinationCompletedAt: true, trip: { select: { status: true } } },
  });
  const trips = allocations.length
    ? allocations.map((item) => ({ status: allocationStatus(item), qtyPlanned: item.qtyPlanned, qtyActual: item.qtyActual }))
    : await tx.trip.findMany({ where: { orderId }, select: { status: true, qtyPlanned: true, qtyActual: true } });

  if (!trips.length) return;

  const allDone = trips.every((t) => t.status === "COMPLETED" || t.status === "CANCELLED");
  if (allDone) {
    const anyCompleted = trips.some((t) => t.status === "COMPLETED");
    // Kewajiban order dipenuhi dari qty yang ditugaskan pada trip selesai.
    // qtyActual adalah realisasi tiba dan selisihnya tetap dicatat sebagai
    // kehilangan muatan, bukan dikembalikan menjadi sisa order.
    const fulfilledQty = trips
      .filter((t) => t.status === "COMPLETED")
      .reduce((sum, t) => sum + Number(t.qtyPlanned ?? 0), 0);
    const orderedQty = order.qty == null ? null : Number(order.qty);
    const quantityFulfilled = orderedQty == null || fulfilledQty + 1e-9 >= orderedQty;

    await tx.order.update({
      where: { id: orderId },
      data: {
        status: !anyCompleted
          ? "CANCELLED"
          : quantityFulfilled
            ? "COMPLETED"
            : "IN_PROGRESS",
      },
    });
    return;
  }

  await tx.order.update({
    where: { id: orderId },
    data: { status: "IN_PROGRESS" },
  });
}

/**
 * Normalize trip object for frontend
 * - add driver, driverName, truckPlate (so UI doesn't depend on driverUser naming)
 */
function normalizeTrip(t) {
  const driver = t.driverUser || null;
  const driverName = driver?.name || t.driverNameSnap || null;
  const truckPlate = t.truck?.plateNumber || t.plateNumberSnap || null;

  return {
    ...t,
    truck: t.truck ? {
      ...t.truck,
      latitude: t.truck.lastGpsLatitude,
      longitude: t.truck.lastGpsLongitude,
    } : null,
    driver, // ✅ alias
    driverName, // ✅ convenience
    truckPlate, // ✅ convenience
  };
}

/**
 * GET /trips
 * Supports:
 * - status=...
 * - q=...
 * - dateFrom/dateTo=...
 * - ALSO supports from/to=... (aliases)
 * - ALSO supports today=1
 */
const shellTripFilter = {
  OR: [
    { cargoCategorySnap: "CANGKANG" },
    { order: { is: { cargoCategory: "CANGKANG" } } },
    { orderAllocations: { some: { order: { is: { cargoCategory: "CANGKANG" } } } } },
  ],
};

router.get("/", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user) && !req.user.operationsWeightOnly) return res.status(403).json({ error: "Forbidden" });

    const status = str(req.query.status);
    const q = str(req.query.q);
    const page = Math.max(1, parseInt(req.query.page || "1", 10) || 1);
    const requestedLimit = parseInt(req.query.limit, 10);
    const limit = Number.isFinite(requestedLimit) ? Math.min(100, Math.max(1, requestedLimit)) : null;

    // ✅ aliases: from/to -> dateFrom/dateTo
    let dateFrom = toDate(req.query.dateFrom || req.query.from);
    let dateTo = toDate(req.query.dateTo || req.query.to);

    // ✅ today=1 shortcut
    const today = str(req.query.today);
    if (today === "1" || today === "true") {
      dateFrom = startOfToday();
      dateTo = endOfToday();
    }

    const where = {};
    if (status) where.status = status;
    if (req.query.cargoCategory === "CANGKANG") where.AND = [shellTripFilter];

    if (dateFrom || dateTo) {
      where.OR = [
        { plannedDepartAt: { ...(dateFrom ? { gte: dateFrom } : {}), ...(dateTo ? { lte: dateTo } : {}) } },
        { createdAt: { ...(dateFrom ? { gte: dateFrom } : {}), ...(dateTo ? { lte: dateTo } : {}) } },
      ];
    }

    if (q) {
      const qFilter = {
        OR: [
          { plateNumberSnap: { contains: q, mode: "insensitive" } },
          { driverNameSnap: { contains: q, mode: "insensitive" } },
          { toText: { contains: q, mode: "insensitive" } },
          { fromText: { contains: q, mode: "insensitive" } },
          { truck: { is: { plateNumber: { contains: q, mode: "insensitive" } } } },
          { driverUser: { is: { name: { contains: q, mode: "insensitive" } } } },
          { order: { is: { orderNo: { contains: q, mode: "insensitive" } } } },
          { order: { is: { deliveryOrderNo: { contains: q, mode: "insensitive" } } } },
          { dispatchLetter: { is: { number: { contains: q, mode: "insensitive" } } } },
          { order: { is: { toText: { contains: q, mode: "insensitive" } } } },
          { tripNo: { contains: q, mode: "insensitive" } },
        ],
      };

      if (where.AND) where.AND.push(qFilter);
      else where.AND = [qFilter];
    }

    const prioritizePlanned = req.query.sort === "planned-first";
    const orderBy = prioritizePlanned
      ? [{ createdAt: "desc" }, { id: "desc" }]
      : [{ plannedDepartAt: "desc" }, { createdAt: "desc" }];
    const offset = limit ? (page - 1) * limit : 0;
    const findTrips = (db, filter, skip, take) => db.trip.findMany({
      where: filter,
      orderBy,
      ...(take ? { skip, take } : {}),
      include: {
        truck: true,
        driverUser: { select: { id: true, name: true, phone: true } },
        order: { select: { id: true, orderNo: true, deliveryOrderNo: true, customerName: true, cargoName: true, cargoCategory: true, unit: true, fromText: true, toText: true, status: true, trips: { select: { id: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } },
        dispatchLetter: true,
        _count: { select: { arrivalProofs: true, expenses: true } },
      },
    });

    const [total, trips] = prioritizePlanned && !status
      ? await prisma.$transaction(async (tx) => {
          const planned = { ...where, status: "PLANNED" };
          const remaining = { ...where, status: { not: "PLANNED" } };
          const total = await tx.trip.count({ where });
          const plannedCount = await tx.trip.count({ where: planned });
          const plannedTrips = offset < plannedCount ? await findTrips(tx, planned, offset, limit) : [];
          const remainingLimit = limit ? limit - plannedTrips.length : null;
          const remainingTrips = remainingLimit === 0
            ? []
            : await findTrips(tx, remaining, Math.max(0, offset - plannedCount), remainingLimit);
          return [total, [...plannedTrips, ...remainingTrips]];
        }, { isolationLevel: "RepeatableRead" })
      : await prisma.$transaction([
          prisma.trip.count({ where }),
          findTrips(prisma, where, offset, limit),
        ]);

    const items = trips.map((trip) => {
      const orderedTrips = trip.order?.trips || [];
      const orderTripNumber = trip.orderId ? orderedTrips.findIndex((row) => row.id === trip.id) + 1 : null;
      const order = trip.order ? { ...trip.order } : null;
      if (order) delete order.trips;
      return normalizeTrip({ ...trip, order, orderTripNumber: orderTripNumber > 0 ? orderTripNumber : null });
    });
    res.json({ items, pagination: { page, limit: limit || total || 1, total, totalPages: limit ? Math.max(1, Math.ceil(total / limit)) : 1 } });
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Failed to load trips" });
  }
});

/**
 * GET /trips/my
 */
router.get("/my", authRequired, async (req, res) => {
  try {
    if (!isDriver(req.user)) return res.status(403).json({ error: "Drivers only" });

    const status = str(req.query.status);

    const where = { driverUserId: req.user.id };
    if (status) where.status = status;

    const trips = await prisma.trip.findMany({
      where,
      orderBy: [{ plannedDepartAt: "desc" }, { createdAt: "desc" }],
      include: {
        truck: true,
        driverUser: true, // ✅ include so normalizeTrip works here too
        order: {
          select: { id: true, orderNo: true, customerName: true, cargoName: true, qty: true, unit: true, fromText: true, toText: true },
        },
        dispatchLetter: true,
        dispatchDocuments: { orderBy: { createdAt: "asc" } },
        materialInvoices: { include: { destinationLocation: true, lines: true }, orderBy: { stopSequence: "asc" } },
      },
    });

    res.json({ items: trips.map(normalizeTrip) });
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Failed to load trips" });
  }
});

router.patch("/:id/material-stops/:invoiceId/complete", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user) && !isDriver(req.user)) return res.status(403).json({ error: "Forbidden" });
    const invoice = await prisma.materialInvoice.findFirst({ where: { id: req.params.invoiceId, tripId: req.params.id }, include: { trip: true } });
    if (!invoice) return res.status(404).json({ error: "Tujuan Faktur Muatan tidak ditemukan" });
    if (!invoice.destinationArrivedAt) return res.status(400).json({ error: "Kendaraan belum terdeteksi tiba di tujuan ini" });
    const saved = await prisma.$transaction(async (tx) => {
      const updated = await tx.materialInvoice.update({ where: { id: invoice.id }, data: { destinationCompletedAt: new Date() } });
      const [remainingOrders, remainingMaterials] = await Promise.all([
        tx.tripOrderAllocation.count({ where: { tripId: invoice.tripId, destinationCompletedAt: null } }),
        tx.materialInvoice.count({ where: { tripId: invoice.tripId, id: { not: invoice.id }, destinationLocationId: { not: null }, destinationCompletedAt: null } }),
      ]);
      await tx.trip.update({ where: { id: invoice.tripId }, data: remainingOrders || remainingMaterials
        ? { status: "DISPATCHED", phase: "TO_DESTINATION", gpsArrivalCandidateAt: null }
        : { status: "ARRIVED", phase: "AT_DESTINATION", gpsArrivalCandidateAt: null } });
      return updated;
    });
    res.json(saved);
  } catch (e) { res.status(400).json({ error: e.message || "Gagal menyelesaikan tujuan" }); }
});

const excelContentType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const readExcelBody = express.raw({ type: excelContentType, limit: "1mb" });

router.post("/material-invoices/import-excel", authRequired, (req, res, next) => {
  if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
  readExcelBody(req, res, (error) => {
    if (error) return res.status(error.status || 400).json({ error: "Unggah file .xlsx dengan ukuran maksimal 1 MB." });
    next();
  });
}, async (req, res) => {
  const workbook = req.body;
  req.body = undefined;
  if (!Buffer.isBuffer(workbook) || !workbook.length) {
    return res.status(400).json({ error: "Pilih file .xlsx untuk diimpor." });
  }
  try {
    res.json({ lines: await readMaterialInvoiceExcel(workbook) });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

router.post("/:id/material-invoices", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const { billingCustomerName, destinationLocationId, stopSequence, issuedAt, notes, number, manual, lines: inputLines } = req.body || {};
    if (!str(billingCustomerName)) throw new Error("Customer tagihan wajib diisi");
    const manualEntry = manual === true;
    if (!manualEntry && !str(destinationLocationId)) throw new Error("Tujuan bongkar wajib dipilih");
    const lines = Array.isArray(inputLines) ? inputLines.map((line) => ({
      ppNumber: str(line.ppNumber), poNumber: str(line.poNumber), grnNumber: str(line.grnNumber), itemName: str(line.itemName),
      qty: Number(line.qty), unit: str(line.unit) || "TON",
      sharedWeight: manualEntry && line.sharedWeight === true,
      totalKg: line.totalKg === "" || line.totalKg == null ? null : Number(line.totalKg),
      totalAmount: line.totalAmount === "" || line.totalAmount == null ? null : Number(line.totalAmount),
    })) : [];
    if (!lines.length || lines.some((line) => !line.itemName || !Number.isFinite(line.qty) || line.qty <= 0 || !line.unit)) throw new Error("Rincian barang, jumlah, dan satuan wajib diisi");
    if (manualEntry && lines.some((line) => line.totalKg !== null && (!Number.isFinite(line.totalKg) || line.totalKg <= 0))) {
      throw new Error("Berat total barang harus lebih dari nol jika diisi");
    }
    let hasGroupWeight = false;
    for (const line of lines) {
      if (line.sharedWeight) {
        if (!hasGroupWeight || line.totalKg !== null) throw new Error("Berat gabungan harus diisi pada baris pertama kelompok barang.");
      } else {
        hasGroupWeight = Number.isFinite(line.totalKg) && line.totalKg > 0;
      }
    }
    if (lines.some((line) => line.totalAmount == null ? !manualEntry : !Number.isFinite(line.totalAmount) || line.totalAmount < 0)) throw new Error("Total Rupiah setiap barang wajib diisi");

    const trip = await prisma.trip.findUnique({ where: { id: req.params.id }, include: { truck: true, dispatchLetter: true } });
    if (!trip || trip.purpose === "EMPTY_RETURN") throw new Error("Trip tidak dapat menerima Faktur Muatan");
    if (!manualEntry && (trip.purpose !== "SINGLE_TRIP" || trip.cargoCategorySnap !== "MATERIAL")) throw new Error("Faktur Muatan langsung hanya tersedia untuk Trip Tunggal Ambang/Material");
    if (["COMPLETED", "CANCELLED"].includes(trip.status)) throw new Error("Trip yang sudah ditutup tidak dapat ditambah Faktur Muatan");
    const destinationId = str(destinationLocationId);
    const destination = destinationId ? await prisma.operationalLocation.findFirst({ where: { id: destinationId, isActive: true } }) : null;
    if (destinationId && !destination) throw new Error("Tujuan bongkar tidak ditemukan atau tidak aktif");
    const requestedSequence = Math.max(1, Math.round(Number(stopSequence) || 1));
    const saved = await prisma.$transaction(async (tx) => {
      if (destination) await tx.materialInvoice.updateMany({ where: { tripId: trip.id, stopSequence: { gte: requestedSequence } }, data: { stopSequence: { increment: 1 } } });
      const documentNumber = str(number) || trip.dispatchLetter?.number || `FM-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
      return tx.materialInvoice.create({
        data: {
          orderId: null, tripId: trip.id, number: documentNumber,
          materialName: lines.length === 1 ? lines[0].itemName : "Multiple materials",
          qty: lines.reduce((sum, line) => sum + line.qty, 0), unit: lines.length === 1 ? lines[0].unit : "LINES",
          billingCustomerName: str(billingCustomerName), destinationLocationId: destination?.id ?? null, stopSequence: destination ? requestedSequence : null,
          issuedAt: issuedAt ? new Date(issuedAt) : new Date(), notes: str(notes), lines: { create: lines },
        },
        include: { destinationLocation: true, lines: true },
      });
    });
    res.status(201).json(saved);
  } catch (e) { res.status(400).json({ error: e.message || "Gagal menyimpan Faktur Muatan" }); }
});

/**
 * POST /trips/single
 * Create an ad-hoc cargo trip without an Order.
 */
router.post("/single", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const { truckId, driverUserId, pickupLocationId, destinationLocationId, plannedDepartAt, cargoCategory, cargoName, billingCustomerId, reason } = req.body || {};
    const allowedCargoCategories = new Set(["FERTILIZER", "CANGKANG", "MATERIAL"]);
    const selectedCargoCategory = str(cargoCategory) === "AMBANG" ? "MATERIAL" : str(cargoCategory);
    if (!truckId) return res.status(400).json({ error: "Truk wajib dipilih" });
    if (!allowedCargoCategories.has(selectedCargoCategory)) return res.status(400).json({ error: "Jenis muatan wajib dipilih" });
    if (!str(cargoName)) return res.status(400).json({ error: "Nama barang/muatan wajib diisi" });
    if (!billingCustomerId) return res.status(400).json({ error: "Customer tagihan wajib dipilih" });
    if (!pickupLocationId || !destinationLocationId) return res.status(400).json({ error: "Lokasi muat dan tujuan wajib dipilih" });
    if (pickupLocationId === destinationLocationId) return res.status(400).json({ error: "Lokasi muat dan tujuan harus berbeda" });
    const load = singleTripLoad(req.body, selectedCargoCategory);

    const created = await prisma.$transaction(async (tx) => {
      const [truck, pickup, destination, billingCustomer] = await Promise.all([
        tx.truck.findUnique({ where: { id: truckId }, include: { driverUser: true } }),
        tx.operationalLocation.findFirst({ where: { id: pickupLocationId, isActive: true } }),
        tx.operationalLocation.findFirst({ where: { id: destinationLocationId, isActive: true } }),
        tx.customer.findUnique({ where: { id: billingCustomerId } }),
      ]);
      if (!truck) throw new Error("Truk tidak ditemukan");
      if (truck.status === "INACTIVE") throw new Error("Truk nonaktif tidak tersedia untuk perjalanan");
      if (!pickup || !destination) throw new Error("Master lokasi muat atau tujuan tidak ditemukan");
      if (!billingCustomer) throw new Error("Customer tagihan tidak ditemukan");
      const selectedDriverId = driverUserId || truck.driverUserId;
      if (!selectedDriverId) throw new Error("Pengemudi wajib dipilih");
      const driver = await tx.user.findUnique({ where: { id: selectedDriverId } });
      if (!driver || driver.role !== "DRIVER" || driver.status !== "ACTIVE") throw new Error("Pengemudi tidak aktif atau tidak valid");

      const tripNo = await nextSingleTripNumber(tx);
      return tx.trip.create({
        data: {
          tripNo,
          orderId: null,
          truckId,
          driverUserId: selectedDriverId,
          status: "PLANNED",
          phase: "PLANNED",
          purpose: "SINGLE_TRIP",
          operationalReason: str(reason) || str(cargoName) || "Trip tunggal tanpa pesanan",
          cargoCategorySnap: selectedCargoCategory,
          cargoNameSnap: str(cargoName),
          billingCustomerId: billingCustomer.id,
          billingCustomerName: billingCustomer.name,
          plannedDepartAt: toDate(plannedDepartAt),
          plateNumberSnap: truck.plateNumber,
          driverNameSnap: driver.name,
          fromText: pickup.name,
          toText: destination.name,
          pickupLat: pickup.latitude,
          pickupLng: pickup.longitude,
          pickupRadiusM: pickup.radiusM,
          destinationLat: destination.latitude,
          destinationLng: destination.longitude,
          arrivalRadiusM: destination.radiusM,
          sackCount: load?.sackCount || null,
          kgPerSack: load?.kgPerSack || null,
          plannedWeightKg: load?.plannedWeightKg || null,
          qtyPlanned: load?.plannedWeightKg || null,
          qtyActual: null,
          unitSnap: load ? "KG" : null,
        },
      });
    });

    const full = await prisma.trip.findUnique({ where: { id: created.id }, include: { truck: true, driverUser: true, order: true } });
    res.status(201).json(normalizeTrip(full));
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Gagal membuat trip tunggal" });
  }
});

/**
 * POST /trips/empty-return
 * Create a non-revenue trip for a truck returning to its base without cargo.
 * The planned trip can be selected by Expenses before departure.
 */
router.post("/empty-return", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const { truckId, driverUserId, destinationLocationId, plannedDepartAt, reason } = req.body || {};
    if (!truckId) return res.status(400).json({ error: "Truk wajib dipilih" });

    const created = await prisma.$transaction(async (tx) => {
      const truck = await tx.truck.findUnique({ where: { id: truckId }, include: { driverUser: true } });
      if (!truck) throw new Error("Truk tidak ditemukan");
      if (["MAINTENANCE", "INACTIVE"].includes(truck.status)) throw new Error("Truk sedang tidak tersedia untuk perjalanan");
      if (!Number.isFinite(truck.lastGpsLatitude) || !Number.isFinite(truck.lastGpsLongitude)) throw new Error("Posisi GPS truk belum tersedia");
      const activeBases = await tx.operationalLocation.findMany({ where: { type: "BASE", isActive: true }, orderBy: { name: "asc" } });
      const destination = destinationLocationId
        ? activeBases.find(location => location.id === destinationLocationId)
        : activeBases.find(location => sameLocation(location.name, truck.baseLocation)) || activeBases[0];
      if (!destination) throw new Error("Master lokasi base tujuan tidak ditemukan atau tidak aktif");
      const distanceToBase = distanceMeters(truck.lastGpsLatitude, truck.lastGpsLongitude, destination.latitude, destination.longitude);
      if (distanceToBase <= destination.radiusM) throw new Error("Truk sudah berada di dalam radius base tujuan");

      const selectedDriverId = driverUserId || truck.driverUserId;
      if (!selectedDriverId) throw new Error("Pengemudi wajib dipilih");
      const driver = await tx.user.findUnique({ where: { id: selectedDriverId } });
      if (!driver || driver.role !== "DRIVER" || driver.status !== "ACTIVE") throw new Error("Pengemudi tidak aktif atau tidak valid");

      const trip = await tx.trip.create({
        data: {
          orderId: null,
          truckId,
          driverUserId: selectedDriverId,
          status: "PLANNED",
          purpose: "EMPTY_RETURN",
          operationalReason: str(reason) || "Kembali ke base tanpa muatan",
          plannedDepartAt: toDate(plannedDepartAt),
          plateNumberSnap: truck.plateNumber,
          driverNameSnap: driver.name,
          fromText: truck.currentLocation || "Posisi GPS armada",
          toText: destination.name,
          destinationLat: destination.latitude,
          destinationLng: destination.longitude,
          arrivalRadiusM: destination.radiusM,
        },
      });
      await tx.truck.update({
        where: { id: truckId },
        data: { status: "RETURNING_EMPTY", availableForBackhaul: false, idleSince: null },
      });
      return trip;
    });

    const full = await prisma.trip.findUnique({ where: { id: created.id }, include: { truck: true, driverUser: true, order: true } });
    res.status(201).json(normalizeTrip(full));
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Gagal membuat perjalanan kembali kosong" });
  }
});

/**
 * GET /trips/control-center
 * Unpaginated active trips for the dispatcher stage board.
 */
router.get("/control-center", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user) && !req.user.operationsWeightOnly) return res.status(403).json({ error: "Forbidden" });
    const trips = await prisma.trip.findMany({
      where: { status: { in: ACTIVE_TRIP_STATUSES }, ...(req.query.cargoCategory === "CANGKANG" && shellTripFilter) },
      orderBy: [{ plannedDepartAt: "asc" }, { createdAt: "asc" }],
      include: {
        truck: true,
        driverUser: { select: { id: true, name: true, phone: true } },
        order: { select: { id: true, orderNo: true, customerName: true, fromText: true, toText: true, status: true } },
        serviceStops: { where: { endedAt: null }, include: { location: true }, take: 1 },
        operationalActions: {
          orderBy: { createdAt: "desc" },
          take: 5,
          include: {
            assignedTo: { select: { id: true, name: true } },
            createdBy: { select: { id: true, name: true } },
          },
        },
      },
    });
    res.json({ items: trips.map(normalizeTrip), generatedAt: new Date() });
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Gagal memuat pusat kontrol trip" });
  }
});

router.get("/control-center/pics", authRequired, async (req, res) => {
  if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
  const items = await prisma.user.findMany({
    where: { isActive: true, role: { in: ["OWNER", "ADMIN", "STAFF"] } },
    orderBy: [{ name: "asc" }, { email: "asc" }],
    select: { id: true, name: true, email: true, role: true },
  });
  res.json({ items });
});

router.get("/:id/actions", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const items = await prisma.tripOperationalAction.findMany({
      where: { tripId: req.params.id },
      orderBy: { createdAt: "desc" },
      include: {
        assignedTo: { select: { id: true, name: true } },
        createdBy: { select: { id: true, name: true } },
      },
    });
    res.json({ items });
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Gagal memuat tindak lanjut" });
  }
});

router.post("/:id/actions", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const actionType = str(req.body.actionType);
    const warningCode = str(req.body.warningCode) || "OPERATIONAL_WARNING";
    const note = str(req.body.note);
    const assignedToId = str(req.body.assignedToId);
    const expenseCategory = str(req.body.expenseCategory) || "TRIP_ALLOWANCE";
    const amount = req.body.amount == null || req.body.amount === "" ? null : Math.round(Number(req.body.amount));
    const allowedActions = ["HANDLE", "SEND_FUNDS", "REPORT_ISSUE", "CONTACT_DRIVER", "RESOLVE"];
    const allowedExpenseCategories = ["PANJAR", "TRIP_ALLOWANCE", "REMAINING_TRIP_ALLOWANCE", "UNLOADING_FEE", "FUEL_LOAN", "LOADING_LOAN", "DRIVER_SALARY", "FUEL", "TOLL_PARKING", "LOADING_UNLOADING", "REPAIR_MAINTENANCE", "SPAREPART", "OTHER"];
    if (!allowedActions.includes(actionType)) return res.status(400).json({ error: "Tindakan tidak valid" });
    if (!note) return res.status(400).json({ error: "Catatan tindakan wajib diisi" });
    if (actionType === "SEND_FUNDS" && (!Number.isFinite(amount) || amount <= 0)) return res.status(400).json({ error: "Nominal dana wajib lebih besar dari 0" });
    if (actionType === "SEND_FUNDS" && !allowedExpenseCategories.includes(expenseCategory)) return res.status(400).json({ error: "Jenis pengeluaran tidak valid" });

    const trip = await prisma.trip.findUnique({ where: { id: req.params.id }, select: { id: true, status: true } });
    if (!trip) return res.status(404).json({ error: "Trip tidak ditemukan" });
    if (assignedToId) {
      const assignee = await prisma.user.findFirst({ where: { id: assignedToId, isActive: true }, select: { id: true } });
      if (!assignee) return res.status(400).json({ error: "PIC tidak valid" });
    }

    const created = await prisma.$transaction(async (tx) => {
      const action = await tx.tripOperationalAction.create({
        data: {
          tripId: trip.id,
          warningCode,
          actionType,
          note,
          amount: actionType === "SEND_FUNDS" ? amount : null,
          status: actionType === "RESOLVE" ? "RESOLVED" : "OPEN",
          assignedToId,
          createdById: req.user?.id,
          resolvedAt: actionType === "RESOLVE" ? new Date() : null,
        },
        include: {
          assignedTo: { select: { id: true, name: true } },
          createdBy: { select: { id: true, name: true } },
        },
      });
      if (actionType === "SEND_FUNDS") {
        await tx.expense.create({
          data: {
            status: "SUBMITTED",
            paymentMethod: "BANK_TRANSFER",
            amount,
            currency: "IDR",
            category: expenseCategory,
            reason: `Dana operasional trip: ${note}`,
            notes: `Dibuat dari Pusat Tindakan Warning (${warningCode})`,
            tripId: trip.id,
            createdById: req.user?.id,
          },
        });
      }
      return action;
    });
    res.status(201).json(created);
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Gagal menyimpan tindakan" });
  }
});

router.get("/:id/allocation-candidates", authRequired, async (req, res) => {
  try {
    const trip = await prisma.trip.findUnique({
      where: { id: req.params.id },
      include: { order: true, orderAllocations: { select: { orderId: true } } },
    });
    if (!trip) return res.status(404).json({ error: "Trip not found" });
    const excludedIds = [...new Set([trip.orderId, ...trip.orderAllocations.map((item) => item.orderId)].filter(Boolean))];
    const items = await prisma.order.findMany({
      where: {
        id: { notIn: excludedIds },
        status: { in: ["DRAFT", "CONFIRMED", "IN_PROGRESS"] },
        pickupLocationId: trip.order?.pickupLocationId || undefined,
        cargoCategory: trip.order?.cargoCategory || undefined,
        NOT: { cargoCategory: "MATERIAL" },
      },
      include: { customer: true, destinationLocation: true, tripAllocations: { where: { trip: { status: { not: "CANCELLED" } } }, select: { qtyPlanned: true } } },
      orderBy: { createdAt: "desc" },
    });
    res.json({ items: items.map((item) => ({ ...item, remainingQty: item.qty == null ? null : Math.max(0, Number(item.qty) - item.tripAllocations.reduce((sum, allocation) => sum + Number(allocation.qtyPlanned || 0), 0)), tripAllocations: undefined })) });
  } catch (e) {
    res.status(400).json({ error: e.message || "Gagal memuat kandidat muatan" });
  }
});

router.post("/:id/allocations", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const orderId = str(req.body?.orderId);
    const requestedSequence = Math.max(1, Math.round(Number(req.body?.stopSequence) || 1));
    if (!orderId) throw new Error("Order tambahan wajib dipilih");

    const allocation = await prisma.$transaction(async (tx) => {
      const trip = await tx.trip.findUnique({
        where: { id: req.params.id },
        include: { truck: true, order: true, orderAllocations: true },
      });
      if (!trip) throw new Error("Trip tidak ditemukan");
      if (!["PLANNED", "DISPATCHED"].includes(trip.status) || ["TO_DESTINATION", "AT_DESTINATION", "COMPLETED"].includes(trip.phase)) {
        throw new Error("Muatan tambahan hanya dapat dimasukkan sebelum kendaraan selesai memuat");
      }
      const order = await tx.order.findUnique({ where: { id: orderId }, include: { tripAllocations: { where: { trip: { status: { not: "CANCELLED" } } }, select: { qtyPlanned: true } } } });
      if (!order || order.status === "CANCELLED" || order.status === "COMPLETED") throw new Error("Order tambahan tidak tersedia");
      if (trip.order && order.pickupLocationId !== trip.order.pickupLocationId) {
        throw new Error("Order tambahan harus memiliki lokasi muat yang sama dengan trip");
      }
      if (trip.order && (order.cargoCategory !== trip.order.cargoCategory || order.cargoCategory === "MATERIAL")) {
        throw new Error("Order tambahan harus merupakan muatan pupuk/cangkang dengan jenis yang sama");
      }
      const load = sackLoad(req.body, order);
      const alreadyAllocated = order.tripAllocations.reduce((sum, item) => sum + Number(item.qtyPlanned || 0), 0);
      if (order.qty != null && alreadyAllocated + load.orderQty > Number(order.qty) + 1e-9) {
        throw new Error(`Alokasi melebihi sisa order ${Math.max(0, Number(order.qty) - alreadyAllocated)} ${order.unit || load.orderUnit}`);
      }
      await tx.tripOrderAllocation.updateMany({ where: { tripId: trip.id, stopSequence: { gte: requestedSequence } }, data: { stopSequence: { increment: 1 } } });
      const created = await tx.tripOrderAllocation.create({
        data: { tripId: trip.id, orderId: order.id, qtyPlanned: load.orderQty, unitSnap: load.orderUnit, sackCount: load.sackCount, kgPerSack: load.kgPerSack, plannedWeightKg: load.plannedWeightKg, isPrimary: false, stopSequence: requestedSequence },
        include: { order: { include: { customer: true, destinationLocation: true } } },
      });
      await refreshTripPlannedWeight(tx, trip.id);
      if (!["IN_PROGRESS", "COMPLETED"].includes(order.status)) {
        await tx.order.update({ where: { id: order.id }, data: { status: "IN_PROGRESS" } });
      }
      return created;
    });
    res.status(201).json(allocation);
  } catch (e) {
    res.status(e.code === "P2002" ? 409 : 400).json({ error: e.code === "P2002" ? "Order sudah dialokasikan ke trip ini" : e.message || "Gagal menambah muatan" });
  }
});

router.patch("/:id/allocations/:allocationId/load", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const saved = await prisma.$transaction(async (tx) => {
      const allocation = await tx.tripOrderAllocation.findFirst({
        where: { id: req.params.allocationId, tripId: req.params.id },
        include: {
          order: {
            include: {
              tripAllocations: {
                where: { trip: { status: { not: "CANCELLED" } } },
                select: { id: true, qtyPlanned: true },
              },
            },
          },
          trip: true,
        },
      });
      if (!allocation) throw new Error("Alokasi order tidak ditemukan");
      if (!["PLANNED", "DISPATCHED"].includes(allocation.trip.status) || ["TO_DESTINATION", "AT_DESTINATION", "COMPLETED"].includes(allocation.trip.phase)) throw new Error("Muatan hanya dapat dicatat sebelum kendaraan selesai memuat");
      const load = sackLoad(req.body, allocation.order);
      const alreadyAllocated = allocation.order.tripAllocations.filter((item) => item.id !== allocation.id).reduce((sum, item) => sum + Number(item.qtyPlanned || 0), 0);
      if (allocation.order.qty != null && alreadyAllocated + load.orderQty > Number(allocation.order.qty) + 1e-9) throw new Error(`Muatan melebihi sisa order ${Math.max(0, Number(allocation.order.qty) - alreadyAllocated)} ${allocation.order.unit || load.orderUnit}`);
      const updated = await tx.tripOrderAllocation.update({
        where: { id: allocation.id },
        data: { qtyPlanned: load.orderQty, unitSnap: load.orderUnit, sackCount: load.sackCount, kgPerSack: load.kgPerSack, plannedWeightKg: load.plannedWeightKg },
        include: { order: { include: { customer: true, destinationLocation: true } } },
      });
      await refreshTripPlannedWeight(tx, allocation.tripId);
      return updated;
    });
    res.json(saved);
  } catch (e) { res.status(400).json({ error: e.message || "Gagal mencatat muatan" }); }
});

router.patch("/:id/received-sacks", authRequired, async (req, res) => {
  if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
  const { receivedSackCount, allocationId } = req.body || {};
  if (!Number.isInteger(receivedSackCount) || receivedSackCount < 0 || receivedSackCount > 2147483647) {
    return res.status(400).json({ error: "Masukkan jumlah sak bulat, minimal 0." });
  }
  try {
    await prisma.$transaction(async tx => {
      const trip = await tx.trip.findUnique({
        where: { id: req.params.id }, include: { orderAllocations: true },
      });
      if (!trip || trip.status === "CANCELLED") throw new Error("Trip tidak tersedia.");
      const rows = trip.orderAllocations;
      const row = rows.find(a => a.id === allocationId);
      if (rows.length && !row || !rows.length && allocationId) throw new Error("Pilih DO yang sesuai.");
      if (trip.status !== "COMPLETED" && !(row?.destinationCompletedAt && row.actualWeightKg != null)) {
        throw new Error("Trip atau DO belum selesai.");
      }
      if (row) {
        const result = await tx.tripOrderAllocation.updateMany({
          where: { id: row.id, tripId: trip.id, receivedSackCount: null },
          data: { receivedSackCount },
        });
        if (!result.count) throw new Error("Jumlah sak sudah diisi. Muat ulang halaman.");
      } else if (trip.receivedSackCount != null) throw new Error("Jumlah sak sudah diisi.");
      const others = rows.filter(a => a.id !== row?.id);
      const total = others.every(a => a.receivedSackCount != null)
        ? others.reduce((n, a) => n + a.receivedSackCount, receivedSackCount) : null;
      if (total > 2147483647) throw new Error("Total jumlah sak terlalu besar.");
      const result = await tx.trip.updateMany({
        where: { id: trip.id, updatedAt: trip.updatedAt }, data: { receivedSackCount: total },
      });
      if (!result.count) throw new Error("Data trip berubah. Muat ulang halaman.");
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.patch("/:id/arrival-weight", authRequired, async (req, res) => {
  if (!canWrite(req.user) && !req.user.operationsWeightOnly) return res.status(403).json({ error: "Forbidden" });
  if (req.user.operationsWeightOnly && req.body?.previousWeight == null)
    return res.status(403).json({ error: "Hanya koreksi berat yang sudah tercatat yang diizinkan." });
  const qtyActual = req.body?.qtyActual;
  if (!Number.isFinite(qtyActual) || qtyActual <= 0) {
    return res.status(400).json({ error: "Berat tiba harus lebih dari nol" });
  }
  try {
    if (req.body.previousWeight != null) {
      const notice = await prisma.$transaction(tx => correctWeight(tx, req.params.id, req.body, req.user));
      if (notice) await notifyOwnerSafely(notice);
      return res.json({ ok: true });
    }
    const result = await prisma.trip.updateMany({
      where: {
        id: req.params.id, purpose: "SINGLE_TRIP", status: "COMPLETED",
        qtyActual: null, OR: [{ cargoCategorySnap: null }, { cargoCategorySnap: { not: "MATERIAL" } }],
      },
      data: { qtyActual },
    });
    if (!result.count) return res.status(409).json({ error: "Berat sudah diisi atau trip tidak memenuhi syarat. Muat ulang halaman." });
    res.json({ ok: true });
  } catch (error) {
    if (error instanceof WeightConflict) return res.status(409).json({ error: error.message });
    res.status(500).json({ error: "Gagal menyimpan berat tiba" });
  }
});

router.patch("/:id/load", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });
    const trip = await prisma.trip.findUnique({ where: { id: req.params.id } });
    if (!trip) return res.status(404).json({ error: "Trip tidak ditemukan" });
    if (trip.purpose !== "SINGLE_TRIP") throw new Error("Muatan trip pesanan dicatat pada alokasi order");
    if (trip.cargoCategorySnap === "MATERIAL") throw new Error("Berat material mengikuti Faktur Muatan");
    if (!["PLANNED", "DISPATCHED"].includes(trip.status) || ["TO_DESTINATION", "AT_DESTINATION", "COMPLETED"].includes(trip.phase)) throw new Error("Muatan hanya dapat dicatat sebelum kendaraan selesai memuat");
    const load = singleTripLoad(req.body || {}, trip.cargoCategorySnap);
    const saved = await prisma.trip.update({ where: { id: trip.id }, data: { sackCount: load.sackCount, kgPerSack: load.kgPerSack, plannedWeightKg: load.plannedWeightKg, qtyPlanned: load.plannedWeightKg, unitSnap: "KG" } });
    res.json(saved);
  } catch (e) { res.status(400).json({ error: e.message || "Gagal mencatat muatan" }); }
});

router.patch("/:id/order-stops/:allocationId/complete", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user) && !isDriver(req.user)) return res.status(403).json({ error: "Forbidden" });
    const allocation = await prisma.tripOrderAllocation.findFirst({ where: { id: req.params.allocationId, tripId: req.params.id }, include: { trip: true, order: { include: { destinationLocation: true } } } });
    if (!allocation) return res.status(404).json({ error: "Tujuan order tidak ditemukan" });
    if (allocation.order.cargoCategory === "MATERIAL") return res.status(400).json({ error: "Tujuan material diselesaikan melalui Faktur Muatan" });
    if (!allocation.destinationArrivedAt) return res.status(400).json({ error: "Kendaraan belum terdeteksi tiba di tujuan order ini" });
    const saved = await prisma.$transaction(async (tx) => {
      const parent = await tx.trip.findUniqueOrThrow({ where: { id: allocation.tripId }, include: {
        orderAllocations: { include: { order: { select: { cargoCategory: true } } } },
        materialInvoices: { select: { destinationLocationId: true } },
      } });
      if (separateDOs(parent)) throw new Error("Selesaikan DO dengan berat dan waktu di detail trip");
      const updated = await tx.tripOrderAllocation.update({ where: { id: allocation.id }, data: { destinationCompletedAt: new Date(), qtyActual: allocation.qtyActual ?? allocation.qtyPlanned } });
      const [remainingOrders, remainingMaterials] = await Promise.all([
        tx.tripOrderAllocation.count({ where: { tripId: allocation.tripId, destinationCompletedAt: null } }),
        tx.materialInvoice.count({ where: { tripId: allocation.tripId, destinationLocationId: { not: null }, destinationCompletedAt: null } }),
      ]);
      await tx.trip.update({ where: { id: allocation.tripId }, data: remainingOrders === 0 && remainingMaterials === 0
        ? { status: "ARRIVED", phase: "AT_DESTINATION", arrivedAt: new Date(), gpsArrivalCandidateAt: null }
        : { status: "DISPATCHED", phase: "TO_DESTINATION", gpsArrivalCandidateAt: null } });
      if (remainingOrders === 0 && remainingMaterials === 0) await tx.truck.update({ where: { id: allocation.trip.truckId }, data: { currentLocation: allocation.order.destinationLocation?.name || allocation.order.toText, locationUpdatedAt: new Date() } });
      await recomputeOrderStatus(tx, allocation.orderId);
      return updated;
    });
    res.json(saved);
  } catch (e) { res.status(400).json({ error: e.message || "Gagal menyelesaikan tujuan order" }); }
});

router.get("/:id/material-invoices/print", authRequired, async (req, res) => {
  try {
    const trip = await prisma.trip.findUnique({
      where: { id: req.params.id },
      include: {
        order: { select: { orderNo: true } },
        materialInvoices: {
          orderBy: [{ stopSequence: "asc" }, { createdAt: "asc" }],
          include: { destinationLocation: true, lines: { orderBy: { createdAt: "asc" } } },
        },
      },
    });
    if (!trip) return res.status(404).json({ error: "Trip tidak ditemukan" });
    if (isDriver(req.user) && trip.driverUserId !== req.user.id) {
      return res.status(403).json({ error: "Forbidden" });
    }
    if (!trip.materialInvoices.length) return res.status(404).json({ error: "Belum ada Faktur Muatan" });

    const sections = trip.materialInvoices.map((invoice) => {
      const lines = invoice.lines.length ? invoice.lines : [{
        itemName: invoice.materialName, qty: invoice.qty, unit: invoice.unit,
      }];
      const rows = lines.map((line, index) => `<tr>
        <td>${index + 1}</td><td>${esc(line.ppNumber)}</td><td>${esc(line.poNumber)}</td><td>${esc(line.grnNumber)}</td>
        <td>${esc(line.itemName)}</td><td class="right">${num(line.qty)} ${esc(line.unit)}</td>
        <td class="right">${line.sharedWeight ? "Gabungan" : line.totalKg == null ? "-" : num(line.totalKg)}</td>
        <td class="right">${line.totalAmount == null ? "-" : money(line.totalAmount)}</td>
      </tr>`).join("");
      return `<section>
        <h2>${esc(invoice.number)} · ${date(invoice.issuedAt)}</h2>
        <p>Customer tagihan: ${esc(invoice.billingCustomerName || trip.billingCustomerName)}<br>
        Tujuan bongkar: ${esc(invoice.destinationLocation?.name || trip.toText)}</p>
        <table><thead><tr><th>No</th><th>No. PP</th><th>No. PO</th><th>No. GRN</th><th>Barang</th>
        <th class="right">Jumlah</th><th class="right">Berat (kg)</th><th class="right">Nilai</th></tr></thead>
        <tbody>${rows}</tbody></table>
        ${invoice.notes ? `<p>Catatan: ${esc(invoice.notes)}</p>` : ""}
      </section>`;
    }).join("");
    return sendPrintable(res, documentHtml({
      title: "FAKTUR MUATAN",
      subtitle: trip.tripNo || trip.order?.orderNo || "Detail Trip",
      landscape: true,
      meta: `Armada: ${esc(trip.plateNumberSnap)}<br>Pengemudi: ${esc(trip.driverNameSnap)}`,
      styles: "thead{display:table-header-group}tr{break-inside:avoid}h2{break-after:avoid}",
      body: sections,
    }));
  } catch (e) {
    return res.status(400).json({ error: e.message || "Gagal mencetak Faktur Muatan" });
  }
});

/**
 * GET /trips/:id
 */
router.get("/:id", authRequired, async (req, res) => {
  try {
    const id = req.params.id;

    const trip = await prisma.trip.findUnique({
      where: { id },
      include: {
        truck: true,
        driverUser: { select: { id: true, name: true, phone: true } },
        order: {
          include: {
            customer: true,
          },
        },
        orderAllocations: {
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
          include: { order: { include: { customer: true, destinationLocation: true, materialInvoices: { where: { tripId: id }, include: { lines: true } } } } },
        },
        arrivalProofs: { orderBy: { createdAt: "desc" } },
        serviceStops: { include: { location: true }, orderBy: { startedAt: "desc" } },
        expenses: {
          orderBy: { createdAt: "desc" },
          include: { createdBy: { select: { id: true, name: true } } },
        },
        dispatchLetter: true,
        dispatchDocuments: { orderBy: { createdAt: "asc" } },
        materialInvoices: {
          include: { destinationLocation: true, lines: true },
          orderBy: { stopSequence: "asc" },
        },
      },
    });

    if (!trip) return res.status(404).json({ error: "Trip not found" });

    if (isDriver(req.user) && trip.driverUserId !== req.user.id) {
      return res.status(403).json({ error: "Forbidden" });
    }

    res.json(normalizeTrip(trip));
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Failed to load trip" });
  }
});

router.post("/:id/arrival-proofs", authRequired, async (req, res) => {
  try {
    const trip = await prisma.trip.findUnique({ where: { id: req.params.id }, select: { id: true, driverUserId: true, status: true } });
    if (!trip) return res.status(404).json({ error: "Trip not found" });
    if (!canWrite(req.user) && !(isDriver(req.user) && trip.driverUserId === req.user.id)) return res.status(403).json({ error: "Forbidden" });
    if (!["DISPATCHED", "ARRIVED", "COMPLETED"].includes(trip.status)) return res.status(400).json({ error: "Bukti timbangan dapat diunggah setelah kendaraan berangkat" });
    const proofType = str(req.body?.proofType) || "ARRIVAL";
    if (!["LOADING", "ARRIVAL"].includes(proofType)) return res.status(400).json({ error: "Jenis bukti timbangan tidak valid" });
    const proofs = Array.isArray(req.body?.proofs) ? req.body.proofs : [];
    const valid = proofs.filter((proof) => str(proof?.url)).slice(0, 10);
    if (!valid.length) return res.status(400).json({ error: "Pilih minimal satu bukti timbangan" });
    await prisma.tripArrivalProof.createMany({ data: valid.map((proof) => ({ tripId: trip.id, proofType, url: str(proof.url), fileName: str(proof.fileName), mimeType: str(proof.mimeType), size: Number.isFinite(Number(proof.size)) ? Number(proof.size) : null })) });
    const arrivalProofs = await prisma.tripArrivalProof.findMany({ where: { tripId: trip.id }, orderBy: { createdAt: "desc" } });
    res.status(201).json({ arrivalProofs });
  } catch (e) {
    res.status(400).json({ error: e.message || "Gagal menyimpan bukti timbangan" });
  }
});

/**
 * POST /trips/:id/arrive-pickup
 * Owner/staff fallback when a trip is recorded after the truck has reached loading.
 */
router.post("/:id/arrive-pickup", authRequired, async (req, res) => {
  try {
    if (!["OWNER", "STAFF"].includes(req.user?.role)) return res.status(403).json({ error: "Hanya Owner atau Staff yang dapat mengubah tahap muat secara manual" });
    const id = req.params.id;
    const ts = toDate(req.body?.timestamp) || new Date();
    const saved = await prisma.$transaction(async (tx) => {
      const trip = await tx.trip.findUnique({ where: { id }, include: { truck: true, driverUser: true } });
      if (!trip) throw new Error("Trip not found");
      if (!["DELIVERY", "SINGLE_TRIP"].includes(trip.purpose)) throw new Error("Tahap muat hanya tersedia untuk trip pengiriman");
      const fromPlanned = trip.status === "PLANNED" && trip.phase === "PLANNED";
      const fromRoad = trip.status === "DISPATCHED" && trip.phase === "TO_PICKUP";
      if (!fromPlanned && !fromRoad) throw new Error("Trip harus direncanakan atau sedang menuju lokasi muat");
      if (fromPlanned) {
        if (!trip.truckId || !trip.driverUserId) throw new Error("Trip harus memiliki armada dan pengemudi");
        if (trip.driverUser?.status !== "ACTIVE") throw new Error("Pengemudi harus berstatus ACTIVE");
      }
      const updated = await tx.trip.update({
        where: { id },
        data: {
          status: "DISPATCHED",
          phase: "AT_PICKUP",
          dispatchedAt: trip.dispatchedAt || ts,
          pickupArrivedAt: ts,
          gpsArrivalCandidateAt: null,
          plateNumberSnap: trip.plateNumberSnap || trip.truck?.plateNumber || undefined,
          driverNameSnap: trip.driverNameSnap || trip.driverUser?.name || undefined,
        },
        include: { truck: true, driverUser: true, order: true, dispatchLetter: true },
      });
      if (fromPlanned) await updateTruckOperationalState(tx, trip, "DISPATCHED", ts);
      return updated;
    }, { timeout: 30000 });
    res.json(normalizeTrip(saved));
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Gagal menandai tiba di lokasi muat" });
  }
});

/**
 * POST /trips/:id/start-delivery
 * Close the empty positioning leg after loading and start the loaded leg.
 */
router.post("/:id/start-delivery", authRequired, async (req, res) => {
  try {
    const id = req.params.id;
    const ts = toDate(req.body?.timestamp) || new Date();
    const ownerOverride = req.user?.role === "OWNER" && req.body?.ownerOverride === true;
    const trip = await prisma.trip.findUnique({
      where: { id },
      include: {
        truck: true,
        driverUser: true,
        order: true,
        orderAllocations: { select: { plannedWeightKg: true } },
      },
    });
    if (!trip) return res.status(404).json({ error: "Trip not found" });
    if (!canWrite(req.user) && !(isDriver(req.user) && trip.driverUserId === req.user.id)) return res.status(403).json({ error: "Forbidden" });
    if (!["DELIVERY", "SINGLE_TRIP"].includes(trip.purpose)) return res.status(400).json({ error: "Tahap muat hanya tersedia untuk trip pengiriman" });
    const mayStartFromCurrentPhase = trip.phase === "AT_PICKUP" || (ownerOverride && trip.phase === "TO_PICKUP");
    if (trip.status !== "DISPATCHED" || !mayStartFromCurrentPhase) {
      return res.status(400).json({ error: "Mobil harus tiba di lokasi muat sebelum memulai pengiriman" });
    }
    const isSingleTrip = trip.purpose === "SINGLE_TRIP";
    const cargoCategory = isSingleTrip ? trip.cargoCategorySnap : trip.order?.cargoCategory;
    const recordedWeight = isSingleTrip
      ? Number(trip.plannedWeightKg || 0)
      : trip.orderAllocations.reduce((sum, item) => sum + Number(item.plannedWeightKg || 0), 0);
    if (cargoCategory !== "MATERIAL" && !(recordedWeight > 0)) {
      return res.status(400).json({ error: isSingleTrip && cargoCategory === "CANGKANG" ? "Catat berat muatan (kg) sebelum kendaraan berangkat dari lokasi muat" : "Catat jumlah sak dan berat per sak sebelum kendaraan berangkat dari lokasi muat" });
    }

    const saved = await prisma.trip.update({
      where: { id },
      data: {
        phase: "TO_DESTINATION",
        pickupArrivedAt: trip.pickupArrivedAt || ts,
        loadedAt: ts,
        gpsArrivalCandidateAt: null,
      },
      include: { truck: true, driverUser: true, order: true, dispatchLetter: true },
    });
    res.json(normalizeTrip(saved));
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Gagal memulai pengiriman" });
  }
});

/**
 * POST /trips/:id/arrive-destination
 * Manual fallback for destination arrival when GPS/geofence does not trigger.
 * This mirrors automatic GPS arrival and does not complete unloading/the trip.
 */
router.post("/:id/arrive-destination", authRequired, async (req, res) => {
  try {
    const id = req.params.id;
    const ts = toDate(req.body?.timestamp) || new Date();
    const trip = await prisma.trip.findUnique({
      where: { id },
      include: {
        truck: true,
        orderAllocations: {
          where: { destinationCompletedAt: null },
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
          include: { order: { include: { destinationLocation: true } } },
        },
        materialInvoices: {
          where: { destinationLocationId: { not: null }, destinationCompletedAt: null },
          orderBy: { stopSequence: "asc" },
          include: { destinationLocation: true },
        },
      },
    });
    if (!trip) return res.status(404).json({ error: "Trip tidak ditemukan" });
    if (!canWrite(req.user) && !(isDriver(req.user) && trip.driverUserId === req.user.id)) return res.status(403).json({ error: "Forbidden" });
    if (trip.status !== "DISPATCHED") throw new Error("Trip harus sudah berangkat sebelum dapat ditandai tiba di tujuan");

    const activeOrderStop = trip.orderAllocations[0] || null;
    const activeMaterialStop = trip.materialInvoices[0] || null;
    if (activeOrderStop?.destinationArrivedAt || activeMaterialStop?.destinationArrivedAt) throw new Error("Tujuan aktif sudah ditandai tiba. Lanjutkan ke tujuan berikutnya atau selesaikan trip");

    const destinationName = activeOrderStop?.order?.destinationLocation?.name || activeOrderStop?.order?.toText || activeMaterialStop?.destinationLocation?.name || trip.toText || "tujuan";
    const saved = await prisma.$transaction(async (tx) => {
      if (activeOrderStop) await tx.tripOrderAllocation.update({ where: { id: activeOrderStop.id }, data: { destinationArrivedAt: ts } });
      else if (activeMaterialStop) await tx.materialInvoice.update({ where: { id: activeMaterialStop.id }, data: { destinationArrivedAt: ts } });

      const updated = await tx.trip.update({
        where: { id: trip.id },
        data: { status: "ARRIVED", phase: "AT_DESTINATION", arrivedAt: ts, gpsArrivalCandidateAt: null },
      });
      if (trip.truckId) await tx.truck.update({ where: { id: trip.truckId }, data: { currentLocation: destinationName, locationUpdatedAt: ts } });
      return updated;
    });
    res.json({ ...normalizeTrip(saved), arrivalMode: "MANUAL", destinationName });
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Gagal menandai tiba di tujuan" });
  }
});

/**
 * PATCH /trips/:id/status
 */
router.patch("/:id/status", authRequired, async (req, res) => {
  try {
    const id = req.params.id;
    const nextStatus = str(req.body?.status);
    const completionInput = req.body?.completedAt;
    const completedAt = typeof completionInput === "string" ? toDate(completionInput) : null;
    if (completionInput !== undefined && (nextStatus !== "COMPLETED" || !completedAt || completedAt > new Date())) {
      return res.status(400).json({ error: "Tanggal selesai harus valid dan tidak boleh di masa depan" });
    }
    const ts = completedAt || toDate(req.body?.timestamp) || new Date();
    const receivedSackCount = req.body?.receivedSackCount ?? null;
    if (receivedSackCount != null && (nextStatus !== "COMPLETED" || !Number.isInteger(receivedSackCount) || receivedSackCount < 0 || receivedSackCount > 2147483647)) {
      return res.status(400).json({ error: "Jumlah sak tiba harus berupa bilangan bulat nonnegatif saat menyelesaikan trip" });
    }
    const submittedQtyActual = req.body?.qtyActual === "" || req.body?.qtyActual == null ? null : Number(req.body.qtyActual);
    if (submittedQtyActual != null && nextStatus !== "COMPLETED") {
      return res.status(400).json({ error: "Masukkan berat bongkar saat memilih Selesaikan Trip." });
    }
    const forceComplete = req.body?.forceComplete === true;

    if (!nextStatus) return res.status(400).json({ error: "status is required" });

    const allowedStatuses = ["PLANNED", "DISPATCHED", "ARRIVED", "COMPLETED", "CANCELLED"];
    if (!allowedStatuses.includes(nextStatus)) return res.status(400).json({ error: "Invalid status" });

    const updated = await prisma.$transaction(async (tx) => {
      const trip = await tx.trip.findUnique({
        where: { id },
        include: {
          order: { select: { id: true, cargoCategory: true } },
          orderAllocations: { include: { order: { select: { cargoCategory: true } } } },
          materialInvoices: { select: { id: true, destinationLocationId: true, destinationArrivedAt: true, destinationCompletedAt: true, lines: { select: { qty: true, unit: true, totalKg: true, sharedWeight: true } } } },
          truck: { select: { id: true, plateNumber: true, currentLocation: true } },
          driverUser: { select: { id: true, name: true } },
        },
      });
      if (!trip) throw new Error("Trip not found");
      const ownerOverride = forceComplete && nextStatus === "COMPLETED" && req.user?.role === "OWNER";
      if (forceComplete && !ownerOverride) throw new Error("Penyelesaian langsung hanya tersedia untuk OWNER");
      if (nextStatus === "COMPLETED" && ["COMPLETED", "CANCELLED"].includes(trip.status)) throw new Error("Trip yang sudah ditutup tidak dapat diselesaikan ulang");
      const perDO = separateDOs(trip) && nextStatus === "COMPLETED";
      if (req.body?.allocationId && !perDO) throw new Error("Alokasi DO berubah. Muat ulang trip.");
      if (!perDO && !ownerOverride && nextStatus === "COMPLETED" && !canFinishStops(trip)) {
        throw new Error("Trip belum tiba di semua tujuan");
      }

      const writer = canWrite(req.user);
      const driver = isDriver(req.user);

      if (!writer && !driver) throw new Error("Forbidden");

      const isMaterialTrip = trip.cargoCategorySnap === "MATERIAL" || trip.order?.cargoCategory === "MATERIAL" || trip.orderAllocations.some(allocation => allocation.order?.cargoCategory === "MATERIAL");
      const resolvesArrivalWeight = nextStatus === "COMPLETED";
      const derivedMaterialKg = isMaterialTrip && resolvesArrivalWeight ? materialWeightKg(trip.materialInvoices) : null;
      const derivedMaterialQty = derivedMaterialKg == null ? null : String(trip.unitSnap || "TON").toUpperCase() === "KG" ? derivedMaterialKg : derivedMaterialKg / 1000;
      if (derivedMaterialQty != null && submittedQtyActual != null && Math.abs(derivedMaterialQty - submittedQtyActual) > 0.001) {
        throw new Error(`Berat tiba harus sama dengan total Faktur Muatan (${derivedMaterialQty} ${trip.unitSnap || "TON"})`);
      }
      const needsArrivalWeight = trip.purpose === "DELIVERY" && resolvesArrivalWeight && derivedMaterialQty == null;
      const requiresSingleWeight = trip.purpose === "SINGLE_TRIP" && !isMaterialTrip && nextStatus === "COMPLETED";
      const overrideFallbackQty = ownerOverride && !requiresSingleWeight && Number(trip.qtyPlanned) > 0 ? Number(trip.qtyPlanned) : null;
      const resolvedQtyActual = resolvesArrivalWeight ? (derivedMaterialQty ?? submittedQtyActual ?? trip.qtyActual ?? overrideFallbackQty) : null;
      if ((requiresSingleWeight || (!ownerOverride && needsArrivalWeight)) && (!Number.isFinite(resolvedQtyActual) || resolvedQtyActual <= 0)) {
        throw new Error("Berat bongkar wajib diisi saat menyelesaikan trip");
      }

      if (driver) {
        if (trip.driverUserId !== req.user.id) throw new Error("Forbidden");

        const legal = {
          PLANNED: ["DISPATCHED"],
          DISPATCHED: ["ARRIVED"],
          ARRIVED: ["COMPLETED"],
          COMPLETED: [],
          CANCELLED: [],
        };

        if (!perDO && !legal[trip.status]?.includes(nextStatus)) {
          throw new Error(`Driver cannot change status from ${trip.status} to ${nextStatus}`);
        }
      }

      // ✅ NEW: Require truck + driver before making it active
      const isBecomingActive = ACTIVE_TRIP_STATUSES.includes(nextStatus);
      if (isBecomingActive) {
        if (!trip.truckId) throw new Error("Trip must have a truck before becoming active");
        if (!trip.driverUserId) throw new Error("Trip must have a driver before becoming active");
      }


      if (nextStatus === "ARRIVED" && trip.purpose === "DELIVERY" && trip.phase !== "TO_DESTINATION" && trip.phase !== "AT_DESTINATION") {
        throw new Error("Trip belum menjalani tahap pengiriman dari lokasi muat ke tujuan");
      }

      if (perDO) {
        const change = await finishDO(tx, trip, req.body?.allocationId, submittedQtyActual, completedAt, req.user.role === "OWNER", receivedSackCount);
        const saved = await tx.trip.update({
          where: { id, status: trip.status, updatedAt: trip.updatedAt },
          data: change,
        });
        if (change.status === "COMPLETED" || change.status === "DISPATCHED") {
          await updateTruckOperationalState(tx, trip, change.status, new Date());
        }
        for (const orderId of new Set(trip.orderAllocations.map(a => a.orderId))) await recomputeOrderStatus(tx, orderId);
        return saved;
      }

      // timestamps + snapshots
      const data = { status: nextStatus };
      if (receivedSackCount != null) {
        data.receivedSackCount = receivedSackCount;
        if (trip.orderAllocations.length === 1) {
          await tx.tripOrderAllocation.update({
            where: { id: trip.orderAllocations[0].id }, data: { receivedSackCount },
          });
        }
      }
      if (resolvedQtyActual !== null) {
        if (!Number.isFinite(resolvedQtyActual) || resolvedQtyActual <= 0) throw new Error("Berat tiba harus lebih dari nol");
        data.qtyActual = resolvedQtyActual;
      }

      if (nextStatus === "DISPATCHED") {
        data.dispatchedAt = ts;
        if (trip.purpose === "DELIVERY") {
          data.phase = sameLocation(trip.truck?.currentLocation, trip.fromText) ? "AT_PICKUP" : "TO_PICKUP";
          if (data.phase === "AT_PICKUP") data.pickupArrivedAt = ts;
        }
      }
      if (nextStatus === "ARRIVED") { data.arrivedAt = ts; data.phase = "AT_DESTINATION"; }
      if (nextStatus === "COMPLETED") {
        data.completedAt = ts;
        data.phase = "COMPLETED";
        if (ownerOverride && !completedAt) {
          data.dispatchedAt = trip.dispatchedAt || ts;
          data.pickupArrivedAt = trip.pickupArrivedAt || ts;
          data.loadedAt = trip.loadedAt || ts;
        }
        if (ownerOverride && !trip.arrivedAt) data.arrivedAt = ts;
      }

      // ✅ ensure snapshots exist (helps search + display)
      if (!trip.plateNumberSnap && trip.truck?.plateNumber) data.plateNumberSnap = trip.truck.plateNumber;
      if (!trip.driverNameSnap && trip.driverUser?.name) data.driverNameSnap = trip.driverUser.name;

      const saved = await tx.trip.update({
        where: { id, ...(nextStatus === "COMPLETED" ? { status: trip.status } : {}) },
        data,
      });

      // Keep the physical location and backhaul availability in sync with the trip.
      await updateTruckOperationalState(tx, trip, nextStatus, completedAt ? new Date() : ts);

      if (nextStatus === "COMPLETED" && !ownerOverride) {
        // Close the final stop in the same transaction as weight and completion time.
        await tx.tripOrderAllocation.updateMany({
          where: { tripId: trip.id, destinationCompletedAt: null },
          data: { destinationCompletedAt: ts },
        });
        await tx.materialInvoice.updateMany({
          where: { tripId: trip.id, destinationCompletedAt: null },
          data: { destinationCompletedAt: ts },
        });
      }
      if (nextStatus === "COMPLETED") {
        if (ownerOverride) {
          await tx.materialInvoice.updateMany({
            where: { tripId: trip.id, destinationArrivedAt: null, destinationCompletedAt: null },
            data: { destinationArrivedAt: ts },
          });
          await tx.materialInvoice.updateMany({
            where: { tripId: trip.id, destinationCompletedAt: null },
            data: { destinationCompletedAt: ts },
          });
          await tx.tripOrderAllocation.updateMany({
            where: { tripId: trip.id, destinationArrivedAt: null, destinationCompletedAt: null },
            data: { destinationArrivedAt: ts },
          });
          await tx.tripOrderAllocation.updateMany({
            where: { tripId: trip.id, destinationCompletedAt: null },
            data: { destinationCompletedAt: ts },
          });
          await tx.tripOperationalAction.create({
            data: {
              tripId: trip.id,
              warningCode: "OWNER_TEST_COMPLETION",
              actionType: "RESOLVE",
              note: "Trip diselesaikan langsung oleh OWNER.",
              status: "RESOLVED",
              createdById: req.user.id,
              resolvedAt: ts,
            },
          });
        }
        for (const allocation of trip.orderAllocations.filter((item) => item.isPrimary)) {
          await tx.tripOrderAllocation.update({
            where: { id: allocation.id },
            data: { qtyActual: trip.orderAllocations.length > 1 && allocation.plannedWeightKg != null ? allocation.qtyPlanned : resolvedQtyActual },
          });
        }
        if (nextStatus === "COMPLETED") {
          for (const allocation of trip.orderAllocations.filter((item) => !item.isPrimary && item.qtyActual == null)) {
            await tx.tripOrderAllocation.update({ where: { id: allocation.id }, data: { qtyActual: allocation.qtyPlanned } });
          }
        }
      }
      const affectedOrderIds = [...new Set([trip.orderId, ...trip.orderAllocations.map((item) => item.orderId)].filter(Boolean))];
      for (const affectedOrderId of affectedOrderIds) await recomputeOrderStatus(tx, affectedOrderId);

      return saved;
    });

    const full = await prisma.trip.findUnique({
      where: { id: updated.id },
      include: {
        truck: true,
        driverUser: true,
        order: { select: { id: true, orderNo: true, status: true, customerName: true, fromText: true, toText: true } },
        dispatchLetter: true,
      },
    });

    res.json(normalizeTrip(full));
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Failed to update trip status" });
  }
});

/**
 * PATCH /trips/:id
 * Admin/Staff edit trip metadata with guards
 */
router.patch("/:id", authRequired, async (req, res) => {
  try {
    if (!canWrite(req.user)) return res.status(403).json({ error: "Forbidden" });

    const id = req.params.id;
    const body = req.body || {};

    const updated = await prisma.$transaction(async (tx) => {
      const trip = await tx.trip.findUnique({
        where: { id },
        include: {
          truck: true,
          driverUser: true,
          order: true,
        },
      });
      if (!trip) throw new Error("Trip not found");

      if (["COMPLETED", "CANCELLED"].includes(trip.status)) {
        throw new Error("Cannot edit a completed/cancelled trip");
      }

      // truck READY check if changing truck
      if (body.truckId && body.truckId !== trip.truckId) {
        const t = await tx.truck.findUnique({ where: { id: body.truckId } });
        if (!t) throw new Error("Truck not found");
        if (t.status === "INACTIVE") throw new Error("Truk nonaktif tidak tersedia untuk perjalanan");
        if (!sameLocation(t.currentLocation, trip.fromText || trip.order?.fromText)) {
          throw new Error(
            `Truk berada di ${t.currentLocation || "lokasi yang belum diatur"}, bukan di lokasi asal ${trip.fromText || trip.order?.fromText || "yang belum diatur"}`
          );
        }
      }

      // driver ACTIVE+DRIVER check if changing driver
      if (body.driverUserId && body.driverUserId !== trip.driverUserId) {
        const d = await tx.user.findUnique({ where: { id: body.driverUserId } });
        if (!d) throw new Error("Driver not found");
        if (d.role !== "DRIVER") throw new Error("Selected user is not a DRIVER");
        if (d.status !== "ACTIVE") throw new Error("Driver must be ACTIVE");
      }

      const isActive = ACTIVE_TRIP_STATUSES.includes(trip.status);

      // Update snapshots if you changed driver/truck
      let plateNumberSnap = trip.plateNumberSnap;
      let driverNameSnap = trip.driverNameSnap;

      if (body.truckId && body.truckId !== trip.truckId) {
        const t = await tx.truck.findUnique({ where: { id: body.truckId } });
        plateNumberSnap = t?.plateNumber || plateNumberSnap;
      }
      if (body.driverUserId && body.driverUserId !== trip.driverUserId) {
        const d = await tx.user.findUnique({ where: { id: body.driverUserId } });
        driverNameSnap = d?.name || driverNameSnap;
      }

      const saved = await tx.trip.update({
        where: { id },
        data: {
          truckId: body.truckId ?? undefined,
          driverUserId: body.driverUserId ?? undefined,
          plannedDepartAt:
            body.plannedDepartAt !== undefined ? (body.plannedDepartAt ? new Date(body.plannedDepartAt) : null) : undefined,
          plateNumberSnap,
          driverNameSnap,
        },
      });

      // if trip is active and truck changed, keep truck statuses consistent
      if (isActive && body.truckId && body.truckId !== trip.truckId) {
        await safeUpdateTruckStatus(tx, trip.truckId, "READY");
        await safeUpdateTruckStatus(tx, body.truckId, "DISPATCH");
      }

      return saved;
    });

    const full = await prisma.trip.findUnique({
      where: { id: updated.id },
      include: { truck: true, driverUser: true, order: true, dispatchLetter: true },
    });

    res.json(normalizeTrip(full));
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Failed to update trip" });
  }
});

module.exports = router;
