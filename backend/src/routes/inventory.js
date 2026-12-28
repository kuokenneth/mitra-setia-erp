const { stockItemWhere } = require("../utils/serviceAllocation");
const { roundUnitPrice } = require("../utils/unitPrice");
// backend/src/routes/inventory.js
const express = require("express");
const { prisma } = require("../prisma");
const { authRequired } = require("../middleware/authRequired");
const { requireRole } = require("../middleware/requireRole");
const { esc, num: fmtNum, date: fmtDate, documentHtml, sendPrintable } = require("../utils/printDocument");
const { SYSTEM_ACCOUNTS, postJournal } = require("../services/accounting");
const { assertRetreadTarget } = require("../utils/tireRetread");

const { directReturnOptions, returnDirectStock } = require("../services/directStockReturn");
const router = express.Router();

const inventoryAccess = ["OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"];

router.get("/reports/stock", authRequired, requireRole(...inventoryAccess), async (req, res) => {
  try {
    const scope = req.query.scope === "daily" ? "daily" : "overall";
    const reportDate = String(req.query.date || new Date().toISOString().slice(0, 10));
    const items = await prisma.item.findMany({
      where: stockItemWhere,
      include: { stocks: { include: { location: true } } },
      orderBy: [{ name: "asc" }],
    });

    if (scope === "overall") {
      const rows = items.flatMap((item) => (item.stocks.length ? item.stocks : [{ qty: 0, location: null }]).map((stock) =>
        `<tr><td>${esc(item.sku)}</td><td>${esc(item.name)}</td><td>${esc(stock.location?.name || "-")}</td><td class="right">${fmtNum(stock.qty)}</td><td>${esc(item.unit)}</td><td class="center">${item.isSerialized ? "Ya" : "Tidak"}</td></tr>`
      )).join("");
      const totalQty = items.reduce((sum, item) => sum + item.stocks.reduce((a, stock) => a + Number(stock.qty || 0), 0), 0);
      return sendPrintable(res, documentHtml({
        title: "Laporan Stok Keseluruhan",
        subtitle: "Posisi stok terkini per barang dan lokasi",
        meta: `Jumlah item: ${items.length}`,
        landscape: true,
        body: `<div class="summary"><div class="box">Master barang<b>${items.length}</b></div><div class="box">Total kuantitas<b>${fmtNum(totalQty)}</b></div><div class="box">Tanggal posisi<b>${fmtDate(new Date(), true)}</b></div></div><table><thead><tr><th>SKU</th><th>Nama Barang</th><th>Lokasi</th><th class="right">Saldo</th><th>Satuan</th><th class="center">Berserial</th></tr></thead><tbody>${rows || '<tr><td colspan="6" class="center">Belum ada data stok</td></tr>'}</tbody></table><div class="signatures"><div>Dibuat oleh</div><div>Diperiksa oleh</div><div>Disetujui oleh</div></div>`,
      }));
    }

    const start = new Date(`${reportDate}T00:00:00+07:00`);
    if (Number.isNaN(start.getTime())) return res.status(400).json({ error: "Tanggal tidak valid" });
    const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
    const movementsFromStart = await prisma.stockMovement.findMany({
      where: { createdAt: { gte: start }, item: stockItemWhere },
      include: { item: true, fromLocation: true, toLocation: true, createdBy: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
    });
    const movements = movementsFromStart.filter((movement) => movement.createdAt < end);
    const currentByItem = new Map(items.map((item) => [item.id, item.stocks.reduce((sum, stock) => sum + Number(stock.qty || 0), 0)]));
    const summary = new Map();
    for (const movement of movements) {
      const row = summary.get(movement.itemId) || { item: movement.item, incoming: 0, outgoing: 0 };
      if (movement.type === "IN") row.incoming += Number(movement.qty || 0);
      if (movement.type === "OUT") row.outgoing += Number(movement.qty || 0);
      summary.set(movement.itemId, row);
    }
    const futureNetByItem = new Map();
    for (const movement of movementsFromStart.filter((entry) => entry.createdAt >= end)) {
      const delta = movement.type === "IN" ? Number(movement.qty || 0) : movement.type === "OUT" ? -Number(movement.qty || 0) : 0;
      futureNetByItem.set(movement.itemId, (futureNetByItem.get(movement.itemId) || 0) + delta);
    }
    const summaryRows = [...summary.values()].map((row) => {
      const closing = (currentByItem.get(row.item.id) || 0) - (futureNetByItem.get(row.item.id) || 0);
      const opening = closing - row.incoming + row.outgoing;
      return `<tr><td>${esc(row.item.sku)}</td><td>${esc(row.item.name)}</td><td class="right">${fmtNum(opening)}</td><td class="right">${fmtNum(row.incoming)}</td><td class="right">${fmtNum(row.outgoing)}</td><td class="right">${fmtNum(closing)}</td><td>${esc(row.item.unit)}</td></tr>`;
    }).join("");
    const movementRows = movements.map((movement) => `<tr><td>${fmtDate(movement.createdAt, true)}</td><td>${esc(movement.type)}</td><td>${esc(movement.item.sku)} — ${esc(movement.item.name)}</td><td class="right">${fmtNum(movement.qty)}</td><td>${esc(movement.fromLocation?.name || "-")}</td><td>${esc(movement.toLocation?.name || "-")}</td><td>${esc(movement.note || "-")}</td><td>${esc(movement.createdBy?.name || "-")}</td></tr>`).join("");
    sendPrintable(res, documentHtml({
      title: "Laporan Stok Harian",
      subtitle: `Mutasi persediaan tanggal ${reportDate}`,
      meta: `Jumlah mutasi: ${movements.length}`,
      landscape: true,
      body: `<h3>Ringkasan Barang Bergerak</h3><table><thead><tr><th>SKU</th><th>Barang</th><th class="right">Saldo Awal</th><th class="right">Masuk</th><th class="right">Keluar</th><th class="right">Saldo Akhir</th><th>Satuan</th></tr></thead><tbody>${summaryRows || '<tr><td colspan="7" class="center">Tidak ada mutasi pada tanggal ini</td></tr>'}</tbody></table><h3>Rincian Mutasi</h3><table><thead><tr><th>Waktu</th><th>Jenis</th><th>Barang</th><th class="right">Qty</th><th>Dari</th><th>Ke</th><th>Catatan</th><th>Petugas</th></tr></thead><tbody>${movementRows || '<tr><td colspan="8" class="center">Tidak ada mutasi</td></tr>'}</tbody></table><div class="signatures"><div>Dibuat oleh</div><div>Diperiksa oleh</div><div>Disetujui oleh</div></div>`,
    }));
  } catch (error) {
    res.status(500).json({ error: error.message || "Gagal membuat laporan stok" });
  }
});

router.get("/items/:id/usage-print", authRequired, requireRole(...inventoryAccess), async (req, res) => {
  const from = String(req.query.from || "");
  const start = new Date(`${from}T00:00:00+07:00`);
  const now = new Date();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || Number.isNaN(start.getTime())
      || new Date(start.getTime() + 7 * 3600000).toISOString().slice(0, 10) !== from || start > now) {
    return res.status(400).json({ error: "Pilih tanggal mulai yang valid dan tidak melebihi hari ini." });
  }

  try {
    const item = await prisma.item.findUnique({
      where: { id: req.params.id },
      select: { id: true, sku: true, name: true, unit: true, category: true },
    });
    if (!item) return res.status(404).json({ error: "Barang tidak ditemukan." });

    const issued = await prisma.stockMovement.findMany({
      where: { itemId: item.id, type: "OUT", createdAt: { gte: start, lte: now } },
      select: {
        id: true, stockUnitId: true, maintenanceId: true, createdAt: true, qty: true, note: true,
        fromLocation: { select: { name: true } },
        fromTruck: { select: { plateNumber: true } },
        toLocation: { select: { name: true } },
        toTruck: { select: { plateNumber: true } },
        stockUnit: { select: { serialNumber: true, barcode: true } },
        maintenance: { select: { title: true, odometerKm: true, truck: { select: { plateNumber: true } } } },
        createdBy: { select: { name: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    const returns = await prisma.stockMovement.findMany({
      where: { itemId: item.id, type: "IN", createdAt: { gte: start, lte: now }, OR: [
        { note: { startsWith: "RETURN_OF:" } }, { note: { startsWith: "RETURN_ASSIGNMENT:" } },
      ] },
      select: { note: true, qty: true, stockUnitId: true, maintenanceId: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    });
    const byId = new Map(issued.map(m => [m.id, m]));
    for (const r of returns) {
      const original = r.note.startsWith("RETURN_OF:")
        ? byId.get(r.note.split(/[ :]/)[1])
        : issued.find(m => r.stockUnitId && m.stockUnitId === r.stockUnitId &&
            m.maintenanceId === r.maintenanceId && m.qty > 0 && m.createdAt <= r.createdAt && m.fromLocation);
      if (original) original.qty -= r.qty;
    }
    const movements = issued.filter(m => m.qty > 0 && !m.note?.startsWith("Retur pembelian "));
    const showOdometer = item.category === "OIL";
    const rows = movements.map((movement) => {
      const origin = movement.fromLocation?.name || movement.fromTruck?.plateNumber;
      const destination = movement.toLocation?.name || movement.toTruck?.plateNumber || movement.maintenance?.truck?.plateNumber;
      const serial = movement.stockUnit?.serialNumber || movement.stockUnit?.barcode;
      const service = [serial, movement.maintenance?.title].filter(Boolean).join(" · ");
      const odometer = movement.maintenance?.odometerKm;
      return `<tr><td>${fmtDate(movement.createdAt, true)}</td><td class="right">${fmtNum(movement.qty)} ${esc(item.unit)}</td>
        <td>${esc(origin || "—")}</td><td>${esc(destination || "—")}</td><td>${esc(service || "—")}</td>
        ${showOdometer ? `<td class="right">${odometer == null ? "—" : fmtNum(odometer)}</td>` : ""}
        <td>${esc(movement.note || "—")}</td><td>${esc(movement.createdBy?.name || "—")}</td></tr>`;
    }).join("");
    return sendPrintable(res, documentHtml({
      title: "Riwayat Pemakaian Barang",
      subtitle: `${item.sku} · ${item.name}`,
      meta: `${fmtDate(start)} – ${fmtDate(now)}<br>Jumlah transaksi: ${movements.length}`,
      landscape: true,
      styles: "thead{display:table-header-group}tr{break-inside:avoid}td{overflow-wrap:anywhere}",
      body: `<table><thead><tr><th>Tanggal (WIB)</th><th class="right">Jumlah</th><th>Dari</th><th>Ke / Tujuan</th>
        <th>No. Seri / Servis</th>${showOdometer ? '<th class="right">Odometer (km)</th>' : ""}<th>Catatan</th><th>Petugas</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="${showOdometer ? 8 : 7}" class="center">Tidak ada pemakaian pada periode ini.</td></tr>`}</tbody></table>`,
    }));
  } catch (error) {
    console.error("Gagal membuat laporan pemakaian barang:", error);
    return res.status(500).json({ error: "Gagal membuat laporan pemakaian barang." });
  }
});

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function isUniqueError(e) {
  return e && (e.code === "P2002" || String(e.message || "").includes("Unique constraint"));
}

function itemUniqueErrorMessage(e) {
  const target = Array.isArray(e?.meta?.target) ? e.meta.target : [e?.meta?.target];
  if (target.some((field) => String(field).toLowerCase() === "name")) {
    return "Nama barang sudah digunakan";
  }
  return "SKU sudah digunakan";
}

async function getDuplicateItemField({ sku, name, excludeId }) {
  const excludeCurrent = excludeId ? { id: { not: excludeId } } : {};
  if (sku) {
    const itemWithSku = await prisma.item.findFirst({
      where: { ...excludeCurrent, sku: { equals: sku, mode: "insensitive" } },
      select: { id: true },
    });
    if (itemWithSku) return "SKU";
  }
  if (name) {
    const itemWithName = await prisma.item.findFirst({
      where: { ...excludeCurrent, name: { equals: name, mode: "insensitive" } },
      select: { id: true },
    });
    if (itemWithName) return "Nama barang";
  }
  return null;
}

/**
 * POST /inventory/legacy-tires/assign
 * Register historical tires that are already installed on a truck.
 * No warehouse balance, purchase receipt, or price is created.
 */
router.post(
  "/legacy-tires/assign",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const createdById = req.user?.id || null;
    const { truckId, itemId, newItem, installedAt, note, units } = req.body || {};
    const defaultInstalledDate = installedAt ? new Date(installedAt) : new Date();
    if (Number.isNaN(defaultInstalledDate.getTime())) return res.status(400).json({ ok: false, error: "Tanggal pemasangan default tidak valid" });
    const rows = Array.isArray(units) ? units.map((row) => ({
      serialNumber: String(row?.serialNumber || "").trim(),
      barcode: String(row?.barcode || "").trim() || null,
      position: String(row?.position || "").trim() || null,
      installedAt: row?.installedAt ? new Date(row.installedAt) : defaultInstalledDate,
    })).filter((row) => row.serialNumber) : [];
    if (!truckId) return res.status(400).json({ ok: false, error: "Pilih mobil terlebih dahulu" });
    if (!itemId && (!String(newItem?.sku || "").trim() || !String(newItem?.name || "").trim())) return res.status(400).json({ ok: false, error: "Pilih jenis ban atau isi jenis ban baru" });
    if (!rows.length) return res.status(400).json({ ok: false, error: "Masukkan minimal satu nomor seri ban" });
    if (new Set(rows.map((row) => row.serialNumber.toLowerCase())).size !== rows.length) return res.status(400).json({ ok: false, error: "Nomor seri tidak boleh duplikat" });
    if (rows.some((row) => Number.isNaN(row.installedAt.getTime()))) return res.status(400).json({ ok: false, error: "Ada tanggal pemasangan yang tidak valid" });
    if (rows.some((row) => row.installedAt.getTime() > Date.now() + 60000)) return res.status(400).json({ ok: false, error: "Tanggal pemasangan tidak boleh di masa depan" });

    try {
      const result = await prisma.$transaction(async (tx) => {
        const truck = await tx.truck.findUnique({ where: { id: String(truckId) } });
        if (!truck) throw new Error("Mobil tidak ditemukan");
        let tireItem;
        if (itemId) {
          tireItem = await tx.item.findUnique({ where: { id: String(itemId) } });
          if (!tireItem || tireItem.category !== "TIRE" || !tireItem.isSerialized) throw new Error("Item yang dipilih harus berupa Ban berserial");
        } else {
          const sku = String(newItem.sku).trim();
          const name = String(newItem.name).trim();
          const duplicate = await tx.item.findFirst({ where: { OR: [{ sku: { equals: sku, mode: "insensitive" } }, { name: { equals: name, mode: "insensitive" } }] } });
          if (duplicate) throw new Error("SKU atau nama jenis ban sudah digunakan; pilih item yang sudah ada");
          tireItem = await tx.item.create({ data: { sku, name, unit: "PCS", category: "TIRE", isSerialized: true } });
        }

        const serials = rows.map((row) => row.serialNumber);
        const barcodes = rows.map((row) => row.barcode).filter(Boolean);
        const existing = await tx.stockUnit.findFirst({ where: { OR: [{ serialNumber: { in: serials } }, ...(barcodes.length ? [{ barcode: { in: barcodes } }] : [])] } });
        if (existing) throw new Error(`Nomor seri atau barcode sudah terdaftar: ${existing.serialNumber || existing.barcode}`);

        const created = [];
        for (const row of rows) {
          const unit = await tx.stockUnit.create({ data: { itemId: tireItem.id, serialNumber: row.serialNumber, barcode: row.barcode, purchasePrice: null, purchasedAt: null, status: "ASSIGNED", locationId: null } });
          const assignmentNote = ["Migrasi data ban lama", row.position ? `Posisi: ${row.position}` : null, note ? String(note).trim() : null].filter(Boolean).join(" · ");
          const assignment = await tx.truckSparePartAssignment.create({ data: { truckId: truck.id, stockUnitId: unit.id, installedAt: row.installedAt, installCost: 0, currency: "IDR", note: assignmentNote, createdById } });
          await tx.stockMovement.create({ data: { type: "ADJUST", itemId: tireItem.id, qty: 1, unitPrice: null, totalCost: null, note: `Migrasi ban lama terpasang · ${truck.plateNumber}${row.position ? ` · ${row.position}` : ""}`, createdById, toTruckId: truck.id, stockUnitId: unit.id, createdAt: row.installedAt } });
          created.push({ unit, assignment });
        }
        return { item: tireItem, truck, created };
      });
      res.status(201).json({ ok: true, count: result.created.length, ...result });
    } catch (e) {
      res.status(400).json({ ok: false, error: String(e.message || e) });
    }
  }
);

/**
 * Helper: ensures InventoryStock row exists, returns it.
 */
async function ensureStockRow(tx, itemId, locationId) {
  const existing = await tx.inventoryStock.findUnique({
    where: { itemId_locationId: { itemId, locationId } },
  });
  if (existing) return existing;

  return tx.inventoryStock.create({
    data: { itemId, locationId, qty: 0 },
  });
}

async function consumeBatchesFifo(tx, itemId, locationId, qty) {
  let remaining = qty;
  let totalCost = 0;
  let fullyPriced = true;
  const allocations = [];
  const batches = await tx.inventoryBatch.findMany({
    where: { itemId, locationId, remainingQty: { gt: 0 } },
    orderBy: [{ receivedAt: "asc" }, { createdAt: "asc" }],
  });
  for (const batch of batches) {
    if (remaining <= 0) break;
    const used = Math.min(remaining, batch.remainingQty);
    if (batch.unitPrice == null) fullyPriced = false;
    else totalCost += used * Number(batch.unitPrice);
    allocations.push({ batchId: batch.id, qty: used });
    await tx.inventoryBatch.update({ where: { id: batch.id }, data: { remainingQty: { decrement: used } } });
    remaining -= used;
  }
  if (remaining > 0.000001) fullyPriced = false;
  return { remaining, allocations, unitPrice: fullyPriced ? roundUnitPrice(totalCost / qty) : null, totalCost: fullyPriced ? Math.round(totalCost) : null };
}

/**
 * Helper: sum qty across all locations for an item
 */
async function getItemQtyTotal(tx, itemId) {
  const rows = await tx.inventoryStock.findMany({
    where: { itemId },
    select: { qty: true },
  });
  return rows.reduce((a, r) => a + (r.qty || 0), 0);
}

////////////////////////////////////////////////////
// ITEMS (Master data)
////////////////////////////////////////////////////

/**
 * GET /inventory/items?q=...
 */
router.get(
  "/items",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const q = String(req.query.q || "").trim();
    const page = Math.max(1, parseInt(req.query.page || "1", 10) || 1);
    const requestedLimit = parseInt(req.query.limit, 10);
    const limit = Number.isFinite(requestedLimit) ? Math.min(100, Math.max(1, requestedLimit)) : undefined;
    const where = { ...stockItemWhere };
    if (q) {
      where.OR = [
        { sku: { contains: q, mode: "insensitive" } },
        { name: { contains: q, mode: "insensitive" } },
      ];
    }

    const [total, items] = await prisma.$transaction([
      prisma.item.count({ where }),
      prisma.item.findMany({
        where,
        orderBy: [{ name: "asc" }, { sku: "asc" }, { id: "asc" }],
        ...(limit ? { skip: (page - 1) * limit, take: limit } : {}),
        include: {
          stocks: { include: { location: true } },
          _count: { select: { movements: true, stockUnits: { where: { status: "IN_STOCK" } } } },
        },
      }),
    ]);

    // add quick total
    const withTotals = items.map((it) => ({
      ...it,
      qtyTotal: it.isSerialized ? it._count.stockUnits : (it.stocks || []).reduce((a, s) => a + (s.qty || 0), 0),
    }));

    res.json({ ok: true, items: withTotals, pagination: { page, limit: limit || total || 1, total, totalPages: limit ? Math.max(1, Math.ceil(total / limit)) : 1 } });
  }
);

/**
 * POST /inventory/items
 * body: { sku, name, unit?, isSerialized? }
 */
router.post(
  "/items",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    try {
      const { sku, name, unit, isSerialized, category, brand, partNumber, aliases } = req.body || {};
      if (!sku || !name) {
        return res.status(400).json({ ok: false, error: "sku and name are required" });
      }
      const cleanSku = String(sku).trim();
      const cleanName = String(name).trim();
      const cleanCategory = ["GENERAL_SPAREPART", "TIRE", "BATTERY", "OIL", "OTHER"].includes(category)
        ? category
        : "GENERAL_SPAREPART";
      if (cleanCategory === "TIRE" && !Boolean(isSerialized)) {
        return res.status(400).json({ ok: false, error: "Item kategori Ban wajib menggunakan pelacakan serialized" });
      }
      if (cleanCategory === "OIL" && Boolean(isSerialized)) {
        return res.status(400).json({ ok: false, error: "Item kategori Oli harus berupa barang non-serialized" });
      }
      const duplicateField = await getDuplicateItemField({ sku: cleanSku, name: cleanName });
      if (duplicateField) {
        return res.status(400).json({ ok: false, error: `${duplicateField} sudah digunakan` });
      }

      const item = await prisma.item.create({
        data: {
          sku: cleanSku,
          name: cleanName,
          unit: unit ? String(unit).trim() : undefined,
          isSerialized: Boolean(isSerialized),
          category: cleanCategory,
          brand: brand == null ? null : String(brand).trim().slice(0,150),
          partNumber: partNumber == null ? null : String(partNumber).trim().slice(0,150),
          aliases: Array.isArray(aliases) ? aliases.slice(0,30).map(v=>String(v).trim().slice(0,150)).filter(Boolean) : [],
        },
      });

      res.json({ ok: true, item });
    } catch (e) {
      if (isUniqueError(e)) {
        return res.status(400).json({ ok: false, error: itemUniqueErrorMessage(e) });
      }
      res.status(500).json({ ok: false, error: String(e.message || e) });
    }
  }
);

/**
 * PATCH /inventory/items/:id
 */
router.patch(
  "/items/:id",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    try {
      const { id } = req.params;
      const { sku, name, unit, isSerialized, category, brand, partNumber, aliases } = req.body || {};
      const existing = await prisma.item.findUnique({
        where: { id },
        include: { stocks: { select: { qty: true } }, _count: { select: { stockUnits: true, movements: true } } },
      });
      if (!existing) return res.status(404).json({ ok: false, error: "Barang tidak ditemukan" });
      const nextSerialized = isSerialized !== undefined ? Boolean(isSerialized) : existing.isSerialized;
      const nextCategory = category !== undefined && ["GENERAL_SPAREPART", "TIRE", "BATTERY", "OIL", "OTHER"].includes(category)
        ? category
        : existing.category;
      if (nextCategory === "TIRE" && !nextSerialized) {
        return res.status(400).json({ ok: false, error: "Item kategori Ban wajib menggunakan pelacakan serialized" });
      }
      if (nextCategory === "OIL" && nextSerialized) {
        return res.status(400).json({ ok: false, error: "Item kategori Oli harus berupa barang non-serialized" });
      }
      const hasStockHistory = existing._count.stockUnits > 0 || existing._count.movements > 0 || existing.stocks.some((stock) => Number(stock.qty) !== 0);
      if (nextSerialized !== existing.isSerialized && hasStockHistory) {
        return res.status(400).json({ ok: false, error: "Tipe serialized tidak dapat diubah karena barang sudah memiliki stok atau riwayat pergerakan" });
      }
      const cleanSku = sku !== undefined ? String(sku).trim() : undefined;
      const cleanName = name !== undefined ? String(name).trim() : undefined;
      const cleanUnit = unit !== undefined ? String(unit).trim() : undefined;
      if (req.user?.role === "SPAREPART_ADMIN" && cleanName !== undefined && cleanName !== existing.name) {
        return res.status(403).json({ ok: false, error: "Admin Sparepart tidak dapat mengubah nama barang" });
      }
      if (cleanSku !== undefined && !cleanSku) return res.status(400).json({ ok: false, error: "SKU wajib diisi" });
      if (cleanName !== undefined && !cleanName) return res.status(400).json({ ok: false, error: "Nama barang wajib diisi" });
      if (cleanUnit !== undefined && !cleanUnit) return res.status(400).json({ ok: false, error: "Satuan wajib diisi" });
      const duplicateField = await getDuplicateItemField({
        sku: cleanSku ?? existing.sku,
        name: cleanName ?? existing.name,
        excludeId: id,
      });
      if (duplicateField) return res.status(400).json({ ok: false, error: `${duplicateField} sudah digunakan barang lain` });
      const item = await prisma.item.update({
        where: { id },
        data: {
          sku: cleanSku,
          name: cleanName,
          unit: cleanUnit,
          isSerialized: nextSerialized,
          category: nextCategory,
          brand: brand === undefined ? undefined : String(brand || "").trim().slice(0,150),
          partNumber: partNumber === undefined ? undefined : String(partNumber || "").trim().slice(0,150),
          aliases: aliases === undefined ? undefined : Array.isArray(aliases) ? aliases.slice(0,30).map(v=>String(v).trim().slice(0,150)).filter(Boolean) : [],
        },
      });
      res.json({ ok: true, item });
    } catch (e) {
      if (isUniqueError(e)) return res.status(400).json({ ok: false, error: `${itemUniqueErrorMessage(e)} untuk barang lain` });
      res.status(500).json({ ok: false, error: String(e.message || e) });
    }
  }
);

async function hydrateEmergencyDispatches(rows) {
  const ids = (key) => [...new Set(rows.map((row) => row[key]).filter(Boolean))];
  const [trucks, items, units, locations] = await Promise.all([
    prisma.truck.findMany({ where: { id: { in: [...new Set([...ids("targetTruckId"), ...ids("carrierTruckId")])] } }, select: { id: true, plateNumber: true, brand: true, model: true } }),
    prisma.item.findMany({ where: { id: { in: ids("itemId") } } }),
    prisma.stockUnit.findMany({ where: { id: { in: [...new Set([...ids("stockUnitId"), ...ids("oldStockUnitId")])] } }, include: { item: true } }),
    prisma.inventoryLocation.findMany({ where: { id: { in: ids("fromLocationId") } } }),
  ]);
  const map = (values) => new Map(values.map((value) => [value.id, value]));
  const truckMap = map(trucks), itemMap = map(items), unitMap = map(units), locationMap = map(locations);
  return rows.map((row) => ({ ...row, targetTruck: truckMap.get(row.targetTruckId), carrierTruck: truckMap.get(row.carrierTruckId), item: itemMap.get(row.itemId), stockUnit: unitMap.get(row.stockUnitId), oldStockUnit: unitMap.get(row.oldStockUnitId), fromLocation: locationMap.get(row.fromLocationId) }));
}

router.get("/emergency-dispatches", authRequired, requireRole(...inventoryAccess), async (_req, res) => {
  const rows = await prisma.emergencyPartDispatch.findMany({ orderBy: { sentAt: "desc" }, take: 200 });
  res.json({ items: await hydrateEmergencyDispatches(rows) });
});

router.post("/emergency-dispatches", authRequired, requireRole(...inventoryAccess), async (req, res) => {
  try {
    const { targetTruckId, carrierTruckId, itemId, stockUnitId, fromLocationId, damageProofUrl, damageProofFileName, damageProofMimeType, note } = req.body || {};
    const qty = Number(req.body?.qty || 0);
    if (!targetTruckId || !carrierTruckId || !itemId || !fromLocationId) throw new Error("Truk tujuan, truk pembawa, barang, dan lokasi stok wajib dipilih");
    if (targetTruckId === carrierTruckId) throw new Error("Truk pembawa harus berbeda dari truk yang rusak");
    if (!damageProofUrl || !/^(image|video)\//.test(String(damageProofMimeType || ""))) throw new Error("Bukti kerusakan foto atau video wajib diunggah");
    if (!Number.isFinite(qty) || qty <= 0) throw new Error("Jumlah barang tidak valid");
    const [targetTruck, carrierTruck, item] = await Promise.all([prisma.truck.findUnique({ where: { id: targetTruckId } }), prisma.truck.findUnique({ where: { id: carrierTruckId } }), prisma.item.findUnique({ where: { id: itemId } })]);
    if (!targetTruck || !carrierTruck || !item) throw new Error("Data armada atau barang tidak ditemukan");
    if (item.isSerialized && !stockUnitId) throw new Error("Pilih unit serial yang akan dikirim");
    const created = await prisma.$transaction(async (tx) => {
      await ensureStockRow(tx, itemId, fromLocationId);
      const stock = await tx.inventoryStock.findUnique({ where: { itemId_locationId: { itemId, locationId: fromLocationId } } });
      const requestedQty = item.isSerialized ? 1 : qty;
      if (Number(stock?.qty || 0) < requestedQty) throw new Error(`Stok tidak cukup. Tersedia ${Number(stock?.qty || 0)}`);
      let unit = null;
      if (item.isSerialized) {
        unit = await tx.stockUnit.findUnique({ where: { id: stockUnitId } });
        if (!unit || unit.itemId !== itemId || unit.locationId !== fromLocationId || unit.status !== "IN_STOCK") throw new Error("Unit serial tidak tersedia di lokasi ini");
        await tx.stockUnit.update({ where: { id: stockUnitId }, data: { status: "IN_TRANSIT", locationId: null } });
        if (unit.inventoryBatchId) await tx.inventoryBatch.updateMany({ where: { id: unit.inventoryBatchId, remainingQty: { gte: 1 } }, data: { remainingQty: { decrement: 1 } } });
      } else {
        let remaining = requestedQty;
        const batches = await tx.inventoryBatch.findMany({ where: { itemId, locationId: fromLocationId, remainingQty: { gt: 0 } }, orderBy: [{ receivedAt: "asc" }, { createdAt: "asc" }] });
        for (const batch of batches) { if (remaining <= 0) break; const used = Math.min(remaining, Number(batch.remainingQty || 0)); await tx.inventoryBatch.update({ where: { id: batch.id }, data: { remainingQty: { decrement: used } } }); remaining -= used; }
      }
      await tx.inventoryStock.update({ where: { itemId_locationId: { itemId, locationId: fromLocationId } }, data: { qty: { decrement: requestedQty } } });
      const dispatch = await tx.emergencyPartDispatch.create({ data: { targetTruckId, carrierTruckId, itemId, stockUnitId: item.isSerialized ? stockUnitId : null, fromLocationId, qty: requestedQty, damageProofUrl, damageProofFileName: damageProofFileName || null, damageProofMimeType, note: note || null, createdById: req.user.id } });
      await tx.stockMovement.create({ data: { type: "OUT", itemId, qty: requestedQty, stockUnitId: item.isSerialized ? stockUnitId : null, fromLocationId, createdById: req.user.id, note: `Pengiriman darurat ${dispatch.id} · ${targetTruck.plateNumber} via ${carrierTruck.plateNumber}` } });
      return dispatch;
    });
    res.status(201).json({ item: (await hydrateEmergencyDispatches([created]))[0] });
  } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

router.post("/emergency-dispatches/:id/install", authRequired, requireRole(...inventoryAccess), async (req, res) => {
  try {
    const { installProofUrl, installProofFileName, installProofMimeType, oldStockUnitId, oldPartDisposition, note } = req.body || {};
    if (!installProofUrl || !/^(image|video)\//.test(String(installProofMimeType || ""))) throw new Error("Bukti pemasangan foto atau video wajib diunggah");
    const updated = await prisma.$transaction(async (tx) => {
      const dispatch = await tx.emergencyPartDispatch.findUnique({ where: { id: req.params.id } });
      if (!dispatch || dispatch.status !== "IN_TRANSIT") throw new Error("Pengiriman tidak ditemukan atau sudah diproses");
      const item = await tx.item.findUnique({ where: { id: dispatch.itemId } });
      const now = new Date();
      if (oldStockUnitId) {
        const active = await tx.truckSparePartAssignment.findFirst({ where: { truckId: dispatch.targetTruckId, stockUnitId: oldStockUnitId, removedAt: null } });
        if (!active) throw new Error("Sparepart lama tidak sedang terpasang pada truk tujuan");
        await tx.truckSparePartAssignment.update({ where: { id: active.id }, data: { removedAt: now, note: [active.note, `Diganti melalui pengiriman darurat ${dispatch.id}`].filter(Boolean).join(" · ") } });
        const disposition = oldPartDisposition || "SCRAPPED";
        const nextStatus = disposition === "REPAIRING" ? "REPAIRING" : disposition === "LOST" ? "LOST" : "SCRAPPED";
        await tx.stockUnit.update({ where: { id: oldStockUnitId }, data: { status: nextStatus, locationId: null, ...(nextStatus === "SCRAPPED" ? { scrappedAt: now } : {}) } });
        await tx.stockMovement.create({ data: { type: "ADJUST", itemId: item.id, qty: 1, stockUnitId: oldStockUnitId, createdById: req.user.id, note: `Unit lama ${disposition} · pengiriman darurat ${dispatch.id}` } });
      }
      if (item.isSerialized) {
        const unit = await tx.stockUnit.findUnique({ where: { id: dispatch.stockUnitId } });
        if (!unit || unit.status !== "IN_TRANSIT") throw new Error("Unit kiriman tidak lagi berstatus dalam perjalanan");
        await tx.truckSparePartAssignment.create({ data: { truckId: dispatch.targetTruckId, stockUnitId: unit.id, installedAt: now, installCost: unit.purchasePrice ?? 0, currency: unit.currency || "IDR", note: `Pemasangan darurat ${dispatch.id}${note ? ` · ${note}` : ""}`, createdById: req.user.id } });
        await tx.stockUnit.update({ where: { id: unit.id }, data: { status: "ASSIGNED", locationId: null } });
      }
      return tx.emergencyPartDispatch.update({ where: { id: dispatch.id }, data: { status: "INSTALLED", installedAt: now, installedById: req.user.id, installProofUrl, installProofFileName: installProofFileName || null, installProofMimeType, oldStockUnitId: oldStockUnitId || null, oldPartDisposition: oldStockUnitId ? (oldPartDisposition || "SCRAPPED") : null, note: [dispatch.note, note].filter(Boolean).join(" · ") || null } });
    });
    res.json({ item: (await hydrateEmergencyDispatches([updated]))[0] });
  } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

////////////////////////////////////////////////////
// LOCATIONS
////////////////////////////////////////////////////

/**
 * GET /inventory/locations
 */
router.get(
  "/locations",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const locations = await prisma.inventoryLocation.findMany({
      orderBy: { name: "asc" },
    });
    res.json({ ok: true, locations });
  }
);

/**
 * POST /inventory/locations
 * body: { name }
 */
router.post(
  "/locations",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    try {
      const { name } = req.body || {};
      if (!name) return res.status(400).json({ ok: false, error: "name is required" });

      const location = await prisma.inventoryLocation.create({
        data: { name: String(name).trim() },
      });
      res.json({ ok: true, location });
    } catch (e) {
      if (isUniqueError(e)) {
        return res.status(400).json({ ok: false, error: "Location name already exists" });
      }
      res.status(500).json({ ok: false, error: String(e.message || e) });
    }
  }
);

////////////////////////////////////////////////////
// STOCK (qty per location) + MOVEMENTS
////////////////////////////////////////////////////

/**
 * GET /inventory/stocks?itemId=&locationId=
 */
router.get(
  "/stocks",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const itemId = req.query.itemId ? String(req.query.itemId) : undefined;
    const locationId = req.query.locationId ? String(req.query.locationId) : undefined;

    const where = {
      ...(itemId ? { itemId } : {}),
      ...(locationId ? { locationId } : {}),
    };

    const stocks = await prisma.inventoryStock.findMany({
      where,
      include: { item: true, location: true },
      orderBy: [{ locationId: "asc" }, { itemId: "asc" }],
    });

    res.json({ ok: true, stocks });
  }
);

/**
 * GET /inventory/movements?itemId=&type=&from=YYYY-MM-DD&to=YYYY-MM-DD&q=&page=1&limit=20
 */
router.get(
  "/movements",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const itemId = req.query.itemId ? String(req.query.itemId) : undefined;
    const type = req.query.type ? String(req.query.type) : undefined;
    const q = String(req.query.q || "").trim();
    const from = req.query.from ? new Date(`${String(req.query.from)}T00:00:00.000`) : undefined;
    const to = req.query.to ? new Date(`${String(req.query.to)}T23:59:59.999`) : undefined;
    const page = Math.max(1, parseInt(req.query.page || "1", 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || "20", 10) || 20));
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
      return res.status(400).json({ ok: false, error: "Format tanggal tidak valid" });
    }

    const where = {
        ...(itemId ? { itemId } : {}),
        ...(type ? { type } : {}),
        ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
        ...(q ? { OR: [
          { note: { contains: q, mode: "insensitive" } },
          { item: { sku: { contains: q, mode: "insensitive" } } },
          { item: { name: { contains: q, mode: "insensitive" } } },
          { stockUnit: { serialNumber: { contains: q, mode: "insensitive" } } },
          { stockUnit: { barcode: { contains: q, mode: "insensitive" } } },
        ] } : {}),
    };
    const [total, movements] = await prisma.$transaction([
      prisma.stockMovement.count({ where }),
      prisma.stockMovement.findMany({
      where,
      include: {
          item: true,
          createdBy: true,
          fromLocation: true,
          toLocation: true,
          fromTruck: true,
          toTruck: true,
          maintenance: { include: { truck: true } },
          stockUnit: {
            include: {
              assignments: {
                orderBy: { installedAt: "desc" },
                take: 1, // ✅ latest assignment = usage start
                include: { truck: true },
              },
            },
          },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * limit,
      take: limit,
    })]);

    if (itemId && req.query.returnOptions === "true") {
      const direct = await directReturnOptions(prisma, movements);
      for (const m of movements) {
        if (direct.has(m.id)) m.returnableQty = direct.get(m.id).available;
      }
      const candidates = movements.filter(m => m.type === "OUT" && m.fromLocationId &&
        ["OPEN", "DONE"].includes(m.maintenance?.status) &&
        (!m.toTruckId || m.toTruckId === m.maintenance.truckId));
      const bulk = candidates.filter(m => !m.stockUnitId && !m.item.isSerialized &&
        (m.item.category !== "OIL" || m.toTruckId === m.maintenance.truckId));
      if (bulk.length) {
        // Prior returns can be on another page of the item's history.
        const [returns, stocks] = await Promise.all([
          prisma.stockMovement.findMany({
            where: { itemId, maintenanceId: { in: bulk.map(m => m.maintenanceId) }, OR: [
              { type: "IN", note: { startsWith: "RETURN_OF:" } },
              { type: "ADJUST", note: { startsWith: "NON_SERIAL_REPAIR_OF:" } },
            ] },
            select: { note: true, qty: true },
          }),
          prisma.truckPartStock.findMany({
            where: { itemId, truckId: { in: bulk.map(m => m.maintenance.truckId) } },
            select: { truckId: true, qty: true },
          }),
        ]);
        for (const m of bulk) {
          const prior = returns.filter(r => r.note.split(/[ :]/)[1] === m.id).reduce((n, r) => n + r.qty, 0);
          const stock = stocks.find(row => row.truckId === m.maintenance.truckId);
          m.returnableQty = Math.max(0, Math.min(m.qty - prior, stock?.qty || 0));
        }
      }
      for (const m of candidates) {
        const assignment = m.stockUnit?.assignments[0];
        if (m.stockUnit?.status === "ASSIGNED" && assignment && !assignment.removedAt &&
            assignment.maintenanceId === m.maintenanceId && assignment.truckId === m.maintenance.truckId) {
          m.returnAssignmentId = assignment.id;
          m.returnableQty = 1;
        }
      }
    }

    res.json({ ok: true, movements, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
  }
);

router.get(
  "/batches",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const itemId = req.query.itemId ? String(req.query.itemId) : undefined;
    const locationId = req.query.locationId ? String(req.query.locationId) : undefined;
    const q = String(req.query.q || "").trim();
    const page = Math.max(1, parseInt(req.query.page || "1", 10) || 1);
    const limit = Math.min(20, Math.max(1, parseInt(req.query.limit || "20", 10) || 20));
    const where = {
      ...(itemId ? { itemId } : {}),
      ...(locationId ? { locationId } : {}),
      ...(q ? { OR: [
        { item: { sku: { contains: q, mode: "insensitive" } } },
        { item: { name: { contains: q, mode: "insensitive" } } },
        { purchaseOrderItem: { purchaseOrder: { number: { contains: q, mode: "insensitive" } } } },
        { purchaseOrderItem: { purchaseOrder: { supplier: { name: { contains: q, mode: "insensitive" } } } } },
      ] } : {}),
    };
    const [total, batches] = await Promise.all([
      prisma.inventoryBatch.count({ where }),
      prisma.inventoryBatch.findMany({
      where,
      include: {
        item: true,
        location: true,
        goodsReceipt: true,
        purchaseOrderItem: { include: { purchaseOrder: { include: { supplier: true } } } },
      },
      orderBy: [{ receivedAt: "desc" }, { createdAt: "desc" }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    ]);
    res.json({ ok: true, batches, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
  }
);


/**
 * POST /inventory/receive
 * Non-serialized OR serialized (bulk).
 * body:
 * {
 *   itemId,
 *   locationId,
 *   qty,                 // required for non-serialized
 *   note,
 *   // for serialized:
 *   units: [{ serialNumber, barcode?, purchasePrice, purchasedAt? }]
 * }
 */
router.post(
  "/receive",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const createdById = req.user?.id || null;
    const { itemId, locationId, qty, note, units, totalPurchasePrice } = req.body || {};

    if (!itemId || !locationId) {
      return res.status(400).json({ ok: false, error: "itemId and locationId are required" });
    }

    try {
      const item = await prisma.item.findUnique({ where: { id: itemId } });
      if (!item) throw new Error("Item not found");

      const location = await prisma.inventoryLocation.findUnique({ where: { id: locationId } });
      if (!location) throw new Error("Location not found");

      // ============================
      // SERIALIZED
      // ============================
      if (item.isSerialized) {
        let list = Array.isArray(units) ? units : [];
        const requestedQty = Number(qty || 0);
        if (list.length === 0 && Number.isInteger(requestedQty) && requestedQty > 0) {
          list = Array.from({ length: requestedQty }, () => ({}));
        }
        const totalRaw = req.body?.totalPurchasePrice;

        if (list.length === 0) throw new Error("Serialized item requires units[]");

        const hasUnitPrices = list.some((u) => u?.purchasePrice != null);
        const hasTotalPrice = totalRaw != null && String(totalRaw).trim() !== "";
        const parsedTotalPrice = hasTotalPrice ? Number(totalRaw) : null;

        if (hasTotalPrice && (!Number.isFinite(parsedTotalPrice) || parsedTotalPrice < 0)) {
          throw new Error("totalPurchasePrice must be zero or more");
        }

        if (!hasUnitPrices && !hasTotalPrice) {
          throw new Error("Provide purchasePrice per unit OR totalPurchasePrice");
        }
        if (hasUnitPrices && hasTotalPrice) {
          throw new Error("Use either per-unit price OR totalPurchasePrice, not both");
        }

        const unitCount = list.length;
        const dividedPrice = hasTotalPrice ? Math.floor(parsedTotalPrice / unitCount) : null;

        const data = list.map((u) => {
          const serial = u?.serialNumber ? String(u.serialNumber).trim() : null;

          const price = hasUnitPrices ? parseInt(u.purchasePrice, 10) : dividedPrice;
          if (!Number.isFinite(price) || price < 0) throw new Error("Invalid purchase price calculation");

          return {
            itemId,
            locationId,
            serialNumber: serial,
            barcode: u?.barcode ? String(u.barcode).trim() : null,
            purchasePrice: price,
            purchasedAt: u?.purchasedAt ? new Date(u.purchasedAt) : null,
            currency: "IDR",
            status: "IN_STOCK",
          };
        });

        const receivedQty = data.length;

        const createdBatchId = await prisma.$transaction(async (tx) => {
          await tx.inventoryStock.upsert({ where: { itemId_locationId: { itemId, locationId } }, update: {}, create: { itemId, locationId, qty: 0 } });
          const averageUnitPrice = roundUnitPrice(data.reduce((sum, unit) => sum + unit.purchasePrice, 0) / receivedQty);
          const batch = await tx.inventoryBatch.create({ data: { itemId, locationId, receivedQty, remainingQty: receivedQty, receivedAt: new Date(), unitPrice: averageUnitPrice } });
          await tx.stockUnit.createMany({ data: data.map((unit) => ({ ...unit, inventoryBatchId: batch.id })) });
          await tx.inventoryStock.update({
            where: { itemId_locationId: { itemId, locationId } },
            data: { qty: { increment: receivedQty } },
          });
          await tx.stockMovement.create({
            data: {
              type: "IN",
              itemId,
              qty: receivedQty,
              note: note ? String(note) : null,
              createdById,
              toLocationId: locationId,
            },
          });
          return batch.id;
        });

        // fetch created units back (optional, but matches your old response)
        const serials = data.map((d) => d.serialNumber).filter(Boolean);
        const createdUnits = await prisma.stockUnit.findMany({
          where: { itemId, ...(serials.length ? { serialNumber: { in: serials } } : { inventoryBatchId: createdBatchId }) },
          orderBy: { createdAt: "desc" },
        });

        return res.json({ ok: true, createdUnits, receivedQty });
      }

      // ============================
      // NON-SERIALIZED
      // ============================
      const receivedQty = Number(qty || 0);
      if (!Number.isFinite(receivedQty) || receivedQty <= 0) {
        throw new Error("qty must be > 0 for non-serialized items");
      }
      const totalPrice = totalPurchasePrice == null || totalPurchasePrice === "" ? null : Number(totalPurchasePrice);
      if (totalPrice != null && (!Number.isFinite(totalPrice) || totalPrice < 0)) {
        throw new Error("totalPurchasePrice must be a valid positive amount");
      }
      const unitPrice = totalPrice == null ? null : roundUnitPrice(totalPrice / receivedQty);

      const movement = await prisma.$transaction(async (tx) => {
        await tx.inventoryStock.upsert({ where: { itemId_locationId: { itemId, locationId } }, update: {}, create: { itemId, locationId, qty: 0 } });
        await tx.inventoryBatch.create({ data: { itemId, locationId, receivedQty, remainingQty: receivedQty, receivedAt: new Date(), unitPrice } });
        await tx.inventoryStock.update({
          where: { itemId_locationId: { itemId, locationId } },
          data: { qty: { increment: receivedQty } },
        });
        return tx.stockMovement.create({
          data: {
            type: "IN",
            itemId,
            qty: receivedQty,
            unitPrice,
            totalCost: totalPrice == null ? null : Math.round(totalPrice),
            note: note ? String(note) : null,
            createdById,
            toLocationId: locationId,
          },
        });
      });

      res.json({ ok: true, movement, receivedQty });
    } catch (e) {
      // unique violations: serialNumber/barcode
      if (isUniqueError(e)) {
        return res.status(400).json({ ok: false, error: "serialNumber/barcode already exists (must be unique)" });
      }
      res.status(400).json({ ok: false, error: String(e?.message || e) });
    }
  }
);



/**
 * POST /inventory/adjust
 * body: { itemId, locationId, qtyDelta, note }
 * qtyDelta can be + or -
 */
router.post(
  "/adjust",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const createdById = req.user?.id || null;
    const { itemId, locationId, qtyDelta, note } = req.body || {};

    if (!itemId || !locationId) {
      return res.status(400).json({ ok: false, error: "itemId and locationId are required" });
    }

    const delta = num(qtyDelta, 0);
    if (delta === 0) return res.status(400).json({ ok: false, error: "qtyDelta cannot be 0" });

    try {
      const result = await prisma.$transaction(async (tx) => {
        await ensureStockRow(tx, itemId, locationId);

        // prevent negative stock
        const current = await tx.inventoryStock.findUnique({
          where: { itemId_locationId: { itemId, locationId } },
        });
        const newQty = (current?.qty || 0) + delta;
        if (newQty < 0) throw new Error("Insufficient stock for this adjustment");

        await tx.inventoryStock.update({
          where: { itemId_locationId: { itemId, locationId } },
          data: { qty: newQty },
        });

        const movement = await tx.stockMovement.create({
          data: {
            type: "ADJUST",
            itemId,
            qty: delta,
            note: note ? String(note) : null,
            createdById,
            fromLocationId: delta < 0 ? locationId : null,
            toLocationId: delta > 0 ? locationId : null,
          },
        });

        return { movement, newQty };
      });

      res.json({ ok: true, ...result });
    } catch (e) {
      res.status(400).json({ ok: false, error: String(e.message || e) });
    }
  }
);

/**
 * POST /inventory/transfer
 * body: { itemId, fromLocationId, toLocationId, qty, note }
 * For serialized items: you should transfer by unitId (below endpoint).
 */
router.post(
  "/transfer",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const createdById = req.user?.id || null;
    const { itemId, fromLocationId, toLocationId, qty, note } = req.body || {};
    const moveQty = num(qty, 0);

    if (!itemId || !fromLocationId || !toLocationId) {
      return res
        .status(400)
        .json({ ok: false, error: "itemId, fromLocationId, toLocationId are required" });
    }
    if (fromLocationId === toLocationId) {
      return res.status(400).json({ ok: false, error: "from and to locations must differ" });
    }
    if (moveQty <= 0) return res.status(400).json({ ok: false, error: "qty must be > 0" });

    try {
      const result = await prisma.$transaction(async (tx) => {
        const item = await tx.item.findUnique({ where: { id: itemId } });
        if (!item) throw new Error("Item not found");
        if (item.isSerialized) {
          throw new Error("Serialized items must transfer by unitId (use /units/:unitId/transfer)");
        }

        await ensureStockRow(tx, itemId, fromLocationId);
        await ensureStockRow(tx, itemId, toLocationId);

        const from = await tx.inventoryStock.findUnique({
          where: { itemId_locationId: { itemId, locationId: fromLocationId } },
        });
        if ((from?.qty || 0) < moveQty) throw new Error("Insufficient stock at from location");

        await tx.inventoryStock.update({
          where: { itemId_locationId: { itemId, locationId: fromLocationId } },
          data: { qty: { decrement: moveQty } },
        });
        await tx.inventoryStock.update({
          where: { itemId_locationId: { itemId, locationId: toLocationId } },
          data: { qty: { increment: moveQty } },
        });

        const movement = await tx.stockMovement.create({
          data: {
            type: "TRANSFER",
            itemId,
            qty: moveQty,
            note: note ? String(note) : null,
            createdById,
            fromLocationId,
            toLocationId,
          },
        });

        return { movement };
      });

      res.json({ ok: true, ...result });
    } catch (e) {
      res.status(400).json({ ok: false, error: String(e.message || e) });
    }
  }
);

////////////////////////////////////////////////////
// SERIALIZED UNITS (only if you added StockUnit + Assignment models)
////////////////////////////////////////////////////

/**
 * GET /inventory/units?status=&itemId=&locationId=&q=
 */
router.get(
  "/units",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const status = req.query.status ? String(req.query.status) : undefined;
    const itemId = req.query.itemId ? String(req.query.itemId) : undefined;
    const locationId = req.query.locationId ? String(req.query.locationId) : undefined;
    const q = String(req.query.q || "").trim();
    const page = Math.max(1, parseInt(req.query.page || "1", 10) || 1);
    const requestedLimit = parseInt(req.query.limit, 10);
    const limit = Number.isFinite(requestedLimit) ? Math.min(100, Math.max(1, requestedLimit)) : undefined;

    const where = {
      ...(status ? { status } : {}),
      ...(itemId ? { itemId } : {}),
      ...(locationId ? { locationId } : {}),
      ...(q
        ? {
            OR: [
              { serialNumber: { contains: q, mode: "insensitive" } },
              { barcode: { contains: q, mode: "insensitive" } },
              { item: { sku: { contains: q, mode: "insensitive" } } },
              { item: { name: { contains: q, mode: "insensitive" } } },
              {
                assignments: {
                  some: {
                    removedAt: null,
                    truck: { plateNumber: { contains: q, mode: "insensitive" } },
                  },
                },
              },
            ],
          }
        : {}),
    };

    const [total, units] = await prisma.$transaction([
      prisma.stockUnit.count({ where }),
      prisma.stockUnit.findMany({
        where,
        include: {
          item: true,
          location: true,
          inventoryBatch: {
            include: {
              goodsReceipt: true,
              purchaseOrderItem: { include: { purchaseOrder: { include: { supplier: true } } } },
            },
          },
          assignments: {
            where: { removedAt: null },
            include: { truck: true },
          },
          tireRetreads: {
            include: { supplier: true, fromItem: true, toItem: true },
            orderBy: { sentAt: "desc" },
          },
        },
        orderBy: { createdAt: "desc" },
        ...(limit ? { skip: (page - 1) * limit, take: limit } : {}),
      }),
    ]);

    res.json({ ok: true, units, pagination: { page, limit: limit || total || 1, total, totalPages: limit ? Math.max(1, Math.ceil(total / limit)) : 1 } });
  }
);

/** Options used by the tire-retread forms (not limited by inventory pagination). */
router.get(
  "/retread-options",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (_req, res) => {
    const [items, suppliers, locations] = await prisma.$transaction([
      prisma.item.findMany({ where: { isSerialized: true, category: "TIRE" }, orderBy: { name: "asc" } }),
      prisma.supplier.findMany({ orderBy: { name: "asc" } }),
      prisma.inventoryLocation.findMany({ orderBy: { name: "asc" } }),
    ]);
    res.json({ ok: true, items, suppliers, locations });
  }
);

/** Remove an assigned tire (or take one from stock) and send it to a retread vendor. */
router.post(
  "/units/:unitId/retread",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const createdById = req.user?.id || null;
    const { unitId } = req.params;
    const { toItemId, supplierId, cost, sentAt, notes, maintenanceId } = req.body || {};
    const retreadCost = Number(cost);

    if (!toItemId) return res.status(400).json({ ok: false, error: "Item Ban Masak wajib dipilih" });
    if (!Number.isInteger(retreadCost) || retreadCost < 0) {
      return res.status(400).json({ ok: false, error: "Biaya masak harus berupa angka bulat dan tidak boleh negatif" });
    }

    try {
      const result = await prisma.$transaction(async (tx) => {
        const dispatchedAt = sentAt ? new Date(sentAt) : new Date();
        if (Number.isNaN(dispatchedAt.getTime())) throw new Error("Tanggal kirim tidak valid");
        const unit = await tx.stockUnit.findUnique({
          where: { id: unitId },
          include: {
            item: true,
            assignments: { where: { removedAt: null }, take: 1, include: { truck: true } },
          },
        });
        if (!unit) throw new Error("Unit tidak ditemukan");
        if (!unit.item.isSerialized) throw new Error("Hanya barang berserial yang dapat diproses");
        if (unit.item.category !== "TIRE") throw new Error("Hanya item kategori Ban yang dapat diproses masak ban");
        if (!['IN_STOCK', 'ASSIGNED'].includes(unit.status)) {
          throw new Error("Unit harus sedang terpasang di truk atau berada di stok");
        }
        if (unit.status === "IN_STOCK" && !unit.locationId) throw new Error("Lokasi unit tidak tercatat");
        const targetItem = await tx.item.findUnique({ where: { id: toItemId } });
        if (!targetItem?.isSerialized || targetItem.category !== "TIRE") throw new Error("Item tujuan harus merupakan item Ban berserial");
        assertRetreadTarget(unit.item, targetItem);
        if (supplierId) {
          const supplier = await tx.supplier.findUnique({ where: { id: supplierId } });
          if (!supplier) throw new Error("Vendor tidak ditemukan");
        }
        const openRetread = await tx.tireRetread.findFirst({ where: { stockUnitId: unitId, status: "SENT" } });
        if (openRetread) throw new Error("Unit ini masih dalam proses masak");

        const activeAssignment = unit.assignments[0] || null;
        if (unit.status === "ASSIGNED") {
          if (!activeAssignment) throw new Error("Data pemasangan aktif pada truk tidak ditemukan");
          if (maintenanceId) {
            const maintenance = await tx.truckMaintenance.findUnique({ where: { id: maintenanceId } });
            if (!maintenance || maintenance.status !== "OPEN") throw new Error("Pekerjaan servis aktif tidak ditemukan");
            if (maintenance.truckId !== activeAssignment.truckId) throw new Error("Ban tidak terpasang pada truk servis ini");
          }
          await tx.truckSparePartAssignment.update({
            where: { id: activeAssignment.id },
            data: {
              removedAt: dispatchedAt,
              note: notes ? `Dilepas untuk masak ban: ${String(notes)}` : "Dilepas untuk masak ban",
            },
          });
        } else {
          const stock = await tx.inventoryStock.findUnique({
            where: { itemId_locationId: { itemId: unit.itemId, locationId: unit.locationId } },
          });
          if ((stock?.qty || 0) < 1) throw new Error("Stok unit pada lokasi asal tidak mencukupi");
          await tx.inventoryStock.update({
            where: { itemId_locationId: { itemId: unit.itemId, locationId: unit.locationId } },
            data: { qty: { decrement: 1 } },
          });
          if (unit.inventoryBatchId) {
            await tx.inventoryBatch.updateMany({
              where: { id: unit.inventoryBatchId, remainingQty: { gte: 1 } },
              data: { remainingQty: { decrement: 1 } },
            });
          }
        }

        const retread = await tx.tireRetread.create({
          data: {
            stockUnitId: unit.id,
            fromItemId: unit.itemId,
            toItemId,
            supplierId: supplierId || null,
            cost: retreadCost,
            sentAt: dispatchedAt,
            notes: notes ? String(notes) : null,
            createdById,
          },
          include: { supplier: true, fromItem: true, toItem: true },
        });
        await tx.stockUnit.update({ where: { id: unit.id }, data: { status: "RETREADING", locationId: null } });
        await tx.stockMovement.create({
          data: {
            type: "OUT",
            itemId: unit.itemId,
            qty: 1,
            note: `${activeAssignment?.truck?.plateNumber ? `Dilepas dari ${activeAssignment.truck.plateNumber} dan d` : "D"}ikirim untuk masak ban${retread.supplier?.name ? ` ke ${retread.supplier.name}` : ""}`,
            createdById,
            fromLocationId: unit.locationId,
            maintenanceId: maintenanceId || null,
            stockUnitId: unit.id,
          },
        });
        return retread;
      });
      res.json({ ok: true, retread: result });
    } catch (e) {
      res.status(400).json({ ok: false, error: String(e.message || e) });
    }
  }
);

/** Complete a retread and return the same serial-numbered unit as the target item. */
router.post(
  "/units/:unitId/retread/complete",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const createdById = req.user?.id || null;
    const { unitId } = req.params;
    const { locationId, completedAt } = req.body || {};
    if (!locationId) return res.status(400).json({ ok: false, error: "Lokasi penerimaan wajib dipilih" });

    try {
      const result = await prisma.$transaction(async (tx) => {
        const unit = await tx.stockUnit.findUnique({ where: { id: unitId } });
        if (!unit) throw new Error("Unit tidak ditemukan");
        if (unit.status !== "RETREADING") throw new Error("Unit tidak sedang dalam proses masak");
        const retread = await tx.tireRetread.findFirst({
          where: { stockUnitId: unitId, status: "SENT" },
          orderBy: { sentAt: "desc" },
          include: { supplier: true, toItem: true },
        });
        if (!retread) throw new Error("Data proses masak aktif tidak ditemukan");
        const location = await tx.inventoryLocation.findUnique({ where: { id: locationId } });
        if (!location) throw new Error("Lokasi penerimaan tidak ditemukan");
        const finishedAt = completedAt ? new Date(completedAt) : new Date();
        if (Number.isNaN(finishedAt.getTime())) throw new Error("Tanggal selesai tidak valid");

        await ensureStockRow(tx, retread.toItemId, locationId);
        await tx.inventoryStock.update({
          where: { itemId_locationId: { itemId: retread.toItemId, locationId } },
          data: { qty: { increment: 1 } },
        });
        const updatedUnit = await tx.stockUnit.update({
          where: { id: unitId },
          data: {
            itemId: retread.toItemId,
            locationId,
            status: "IN_STOCK",
            purchasePrice: retread.cost,
            retreadCount: { increment: 1 },
            lastRetreadAt: finishedAt,
            totalRetreadCost: { increment: retread.cost },
          },
          include: { item: true, location: true },
        });
        await tx.tireRetread.update({
          where: { id: retread.id },
          data: { status: "COMPLETED", completedAt: finishedAt },
        });
        await tx.stockMovement.create({
          data: {
            type: "IN",
            itemId: retread.toItemId,
            qty: 1,
            note: `Ban selesai dimasak${retread.supplier?.name ? ` oleh ${retread.supplier.name}` : ""}`,
            createdById,
            toLocationId: locationId,
            stockUnitId: unitId,
          },
        });
        return updatedUnit;
      });
      res.json({ ok: true, unit: result });
    } catch (e) {
      res.status(400).json({ ok: false, error: String(e.message || e) });
    }
  }
);

/** Receive several completed retreads directly, without Purchase Request / PO. */
router.post(
  "/retreads/complete-batch",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const createdById = req.user?.id || null;
    const locationId = String(req.body?.locationId || "").trim();
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const completedAt = req.body?.completedAt ? new Date(req.body.completedAt) : new Date();
    if (!items.length) return res.status(400).json({ ok: false, error: "Pilih minimal satu ban masak" });
    if (Number.isNaN(completedAt.getTime())) return res.status(400).json({ ok: false, error: "Tanggal selesai tidak valid" });
    const unitIds = items.map(row => String(row?.unitId || "").trim());
    if (unitIds.some(id => !id) || new Set(unitIds).size !== unitIds.length) return res.status(400).json({ ok: false, error: "Daftar ban masak tidak valid atau duplikat" });
    const itemResults = new Map(items.map(row => {
      const outcome = String(row?.outcome || "RECEIVED").toUpperCase();
      return [String(row.unitId), { outcome, unitPrice: Number(row.unitPrice), scrapReason: String(row?.scrapReason || "").trim() }];
    }));
    if ([...itemResults.values()].some(row => !["RECEIVED", "SCRAPPED"].includes(row.outcome))) return res.status(400).json({ ok: false, error: "Hasil ban masak tidak valid" });
    if ([...itemResults.values()].some(row => row.outcome === "RECEIVED" && (!Number.isInteger(row.unitPrice) || row.unitPrice < 0))) return res.status(400).json({ ok: false, error: "Harga masak setiap ban yang berhasil wajib berupa angka nol atau lebih" });
    if ([...itemResults.values()].some(row => row.outcome === "SCRAPPED" && !row.scrapReason)) return res.status(400).json({ ok: false, error: "Alasan scrap wajib diisi untuk ban yang tidak dapat dimasak" });
    if ([...itemResults.values()].some(row => row.outcome === "RECEIVED") && !locationId) return res.status(400).json({ ok: false, error: "Lokasi penerimaan wajib dipilih untuk ban yang berhasil dimasak" });

    try {
      const received = await prisma.$transaction(async tx => {
        if (locationId) {
          const location = await tx.inventoryLocation.findUnique({ where: { id: locationId } });
          if (!location) throw new Error("Lokasi penerimaan tidak ditemukan");
        }
        const results = [];
        for (const unitId of unitIds) {
          const unit = await tx.stockUnit.findUnique({ where: { id: unitId } });
          if (!unit || unit.status !== "RETREADING") throw new Error("Salah satu ban tidak lagi dalam proses masak");
          const retread = await tx.tireRetread.findFirst({
            where: { stockUnitId: unitId, status: "SENT" },
            orderBy: { sentAt: "desc" },
            include: { supplier: true, toItem: true, purchaseRequestItems: { where: { request: { status: { notIn: ["REJECTED", "CANCELLED"] } } }, select: { id: true } } },
          });
          if (!retread) throw new Error("Data proses masak aktif tidak ditemukan");
          if (retread.purchaseRequestItems.length) throw new Error(`${unit.serialNumber || unit.id} sudah terhubung ke Permintaan Pembelian lama dan harus diselesaikan melalui alur tersebut`);
          const result = itemResults.get(unitId);
          if (result.outcome === "SCRAPPED") {
            const note = `Tidak dapat dimasak / SCRAP: ${result.scrapReason}`;
            const updatedUnit = await tx.stockUnit.update({
              where: { id: unitId },
              data: { status: "SCRAPPED", locationId: null, scrappedAt: completedAt },
              include: { item: true, location: true },
            });
            await tx.tireRetread.update({
              where: { id: retread.id },
              data: { status: "COMPLETED", completedAt, cost: 0, notes: [retread.notes, note].filter(Boolean).join(" · ") },
            });
            await tx.stockMovement.create({
              data: { type: "ADJUST", itemId: unit.itemId, qty: 1, note, createdById, stockUnitId: unitId },
            });
            results.push(updatedUnit);
            continue;
          }
          const unitPrice = result.unitPrice;
          await ensureStockRow(tx, retread.toItemId, locationId);
          await tx.inventoryStock.update({ where: { itemId_locationId: { itemId: retread.toItemId, locationId } }, data: { qty: { increment: 1 } } });
          const updatedUnit = await tx.stockUnit.update({
            where: { id: unitId },
            data: { itemId: retread.toItemId, locationId, status: "IN_STOCK", purchasePrice: unitPrice, retreadCount: { increment: 1 }, lastRetreadAt: completedAt, totalRetreadCost: { increment: unitPrice } },
            include: { item: true, location: true },
          });
          await tx.tireRetread.update({ where: { id: retread.id }, data: { status: "COMPLETED", completedAt, cost: unitPrice } });
          await tx.stockMovement.create({ data: { type: "IN", itemId: retread.toItemId, qty: 1, unitPrice, totalCost: unitPrice == null ? null : Math.round(unitPrice), note: `Ban selesai dimasak${retread.supplier?.name ? ` oleh ${retread.supplier.name}` : ""}`, createdById, toLocationId: locationId, stockUnitId: unitId } });
          results.push(updatedUnit);
        }
        return results;
      }, { timeout: 30000 });
      res.json({ ok: true, units: received });
    } catch (e) {
      res.status(400).json({ ok: false, error: String(e.message || e) });
    }
  }
);

/** Remove an installed tire or recover a scrapped tire and reclassify the same serialized unit as its SECOND item. */
router.post(
  "/units/:unitId/second",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const createdById = req.user?.id || null;
    const { unitId } = req.params;
    const { locationId, maintenanceId, notes } = req.body || {};
    if (!locationId) return res.status(400).json({ ok: false, error: "Lokasi stok Ban Second wajib dipilih" });
    const recover = req.body?.recoverScrapped === true;
    if (recover && req.user.role !== "OWNER") return res.status(403).json({ ok: false, error: "Hanya Owner dapat membatalkan scrap" });
    if (!recover && !maintenanceId) return res.status(400).json({ ok: false, error: "Servis aktif wajib dipilih" });

    try {
      const result = await prisma.$transaction(async (tx) => {
        const unit = await tx.stockUnit.findUnique({
          where: { id: unitId },
          include: {
            item: true,
            assignments: { where: { removedAt: null }, take: 1, include: { truck: true } },
          },
        });
        if (!unit) throw new Error("Unit tidak ditemukan");
        if (!recover && unit.status !== "ASSIGNED") throw new Error("Ban tidak sedang terpasang pada truk");
        if (!unit.item.isSerialized || unit.item.category !== "TIRE") throw new Error("Hanya Ban berserial yang dapat dijadikan Ban Second");
        if (!recover && unit.item.sku.endsWith("_SECOND")) throw new Error("Unit ini sudah merupakan Ban Second");

        const assignment = unit.assignments[0];
        if (recover) {
          if (unit.status !== "SCRAPPED" || assignment || unit.locationId) throw new Error("Ban harus berstatus SCRAPPED tanpa lokasi atau pemasangan aktif");
        } else {
          if (!assignment) throw new Error("Data pemasangan aktif tidak ditemukan");
          const maintenance = await tx.truckMaintenance.findUnique({ where: { id: maintenanceId } });
          if (!maintenance || maintenance.status !== "OPEN") throw new Error("Pekerjaan servis aktif tidak ditemukan");
          if (maintenance.truckId !== assignment.truckId) throw new Error("Ban tidak terpasang pada truk servis ini");
        }

        const secondSku = unit.item.sku.endsWith("_SECOND") ? unit.item.sku : `${unit.item.sku}_SECOND`;
        const secondItem = await tx.item.findUnique({ where: { sku: secondSku } });
        if (!secondItem) throw new Error(`Item tujuan ${secondSku} belum tersedia. Buat item tersebut terlebih dahulu.`);
        if (!secondItem.isSerialized || secondItem.category !== "TIRE") throw new Error(`Item ${secondSku} harus berupa Ban berserial`);
        const location = await tx.inventoryLocation.findUnique({ where: { id: locationId } });
        if (!location) throw new Error("Lokasi stok tidak ditemukan");

        const removedAt = new Date();
        if (!recover) await tx.truckSparePartAssignment.update({
          where: { id: assignment.id },
          data: {
            removedAt,
            maintenanceId,
            note: [assignment.note, `Dilepas dan dipindahkan ke ${secondSku}`, notes ? String(notes).trim() : null].filter(Boolean).join(" · "),
          },
        });
        await ensureStockRow(tx, secondItem.id, locationId);
        await tx.inventoryStock.update({
          where: { itemId_locationId: { itemId: secondItem.id, locationId } },
          data: { qty: { increment: 1 } },
        });
        const updatedUnit = await tx.stockUnit.update({
          where: { id: unitId, status: unit.status, itemId: unit.itemId },
          data: { itemId: secondItem.id, locationId, inventoryBatchId: null, status: "IN_STOCK", scrappedAt: null },
          include: { item: true, location: true },
        });
        await tx.stockMovement.create({
          data: {
            type: "IN",
            itemId: secondItem.id,
            qty: 1,
            note: recover ? `Koreksi SCRAPPED: ${unit.item.sku} → ${secondSku}` : `Ban dilepas dari ${assignment.truck.plateNumber} dan dijadikan ${secondSku}${notes ? ` · ${String(notes).trim()}` : ""}`,
            createdById,
            toLocationId: locationId,
            maintenanceId: recover ? null : maintenanceId,
            stockUnitId: unitId,
          },
        });
        return updatedUnit;
      });
      res.json({ ok: true, unit: result });
    } catch (e) {
      res.status(400).json({ ok: false, error: String(e.message || e) });
    }
  }
);

/**
 * POST /inventory/units/:unitId/transfer
 * body: { toLocationId, note }
 */
router.post(
  "/units/:unitId/transfer",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const createdById = req.user?.id || null;
    const { unitId } = req.params;
    const { toLocationId, note } = req.body || {};

    if (!toLocationId) return res.status(400).json({ ok: false, error: "toLocationId required" });

    try {
      const result = await prisma.$transaction(async (tx) => {
        const unit = await tx.stockUnit.findUnique({
          where: { id: unitId },
          include: { item: true },
        });
        if (!unit) throw new Error("Unit not found");
        if (unit.status !== "IN_STOCK") throw new Error("Only IN_STOCK units can be transferred");

        const fromLocationId = unit.locationId;
        if (!fromLocationId) throw new Error("Unit has no fromLocationId");
        if (fromLocationId === toLocationId) throw new Error("Same location");

        await ensureStockRow(tx, unit.itemId, fromLocationId);
        await ensureStockRow(tx, unit.itemId, toLocationId);

        // move qty counters
        await tx.inventoryStock.update({
          where: { itemId_locationId: { itemId: unit.itemId, locationId: fromLocationId } },
          data: { qty: { decrement: 1 } },
        });
        await tx.inventoryStock.update({
          where: { itemId_locationId: { itemId: unit.itemId, locationId: toLocationId } },
          data: { qty: { increment: 1 } },
        });

        // update unit location
        const updatedUnit = await tx.stockUnit.update({
          where: { id: unitId },
          data: { locationId: toLocationId },
        });

        // movement log
        const movement = await tx.stockMovement.create({
          data: {
            type: "TRANSFER",
            itemId: unit.itemId,
            qty: 1,
            note: note ? String(note) : null,
            createdById,
            fromLocationId,
            toLocationId,
            stockUnitId: unitId,
          },
        });

        return { unit: updatedUnit, movement };
      });

      res.json({ ok: true, ...result });
    } catch (e) {
      res.status(400).json({ ok: false, error: String(e.message || e) });
    }
  }
);

/**
 * POST /inventory/units/:unitId/assign
 * Assign serialized unit to a truck (disappears from inventory).
 * body: { truckId, installedAt?, note?, maintenanceId?, fromLocationId? }
 *
 * fromLocationId optional; if not provided we'll use unit.locationId
 */
router.post(
  "/units/:unitId/assign",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const createdById = req.user?.id || null;
    const { unitId } = req.params;
    const { truckId, installedAt, note, maintenanceId, fromLocationId, serialNumber } = req.body || {};

    if (!truckId) return res.status(400).json({ ok: false, error: "truckId is required" });

    try {
      const result = await prisma.$transaction(async (tx) => {
        const unit = await tx.stockUnit.findUnique({
          where: { id: unitId },
          include: { item: true },
        });
        if (!unit) throw new Error("Unit not found");
        if (unit.status !== "IN_STOCK") throw new Error("Unit is not available (must be IN_STOCK)");
        const finalSerial = unit.serialNumber || String(serialNumber || "").trim();
        if (!finalSerial) throw new Error("Nomor seri wajib diisi saat unit akan dipasang");
        if (!unit.serialNumber) {
          const duplicate = await tx.stockUnit.findFirst({ where: { serialNumber: finalSerial, id: { not: unitId } }, select: { id: true } });
          if (duplicate) throw new Error("Nomor seri sudah digunakan oleh unit lain");
          await tx.stockUnit.update({ where: { id: unitId }, data: { serialNumber: finalSerial } });
        }

        const truck = await tx.truck.findUnique({ where: { id: truckId } });
        if (!truck) throw new Error("Truck not found");

        // prevent double-assign
        const open = await tx.truckSparePartAssignment.findFirst({
          where: { stockUnitId: unitId, removedAt: null },
        });
        if (open) throw new Error("This unit is already assigned");

        const fromLoc = fromLocationId || unit.locationId;
        if (!fromLoc) throw new Error("Unit has no location (cannot decrement stock)");

        await ensureStockRow(tx, unit.itemId, fromLoc);

        const stock = await tx.inventoryStock.findUnique({
          where: { itemId_locationId: { itemId: unit.itemId, locationId: fromLoc } },
        });
        if ((stock?.qty || 0) < 1) throw new Error("Stock qty is insufficient at this location");

        // decrement qty in warehouse
        await tx.inventoryStock.update({
          where: { itemId_locationId: { itemId: unit.itemId, locationId: fromLoc } },
          data: { qty: { decrement: 1 } },
        });
        if (unit.inventoryBatchId) {
          await tx.inventoryBatch.updateMany({
            where: { id: unit.inventoryBatchId, remainingQty: { gte: 1 } },
            data: { remainingQty: { decrement: 1 } },
          });
        }

        // Missing prices (for example migrated or second-hand tires) are free.
        const unitPrice = Number.isFinite(Number(unit.purchasePrice)) ? Math.max(0, Number(unit.purchasePrice)) : 0;
        const assignment = await tx.truckSparePartAssignment.create({
          data: {
            truckId,
            stockUnitId: unitId,
            installedAt: installedAt ? new Date(installedAt) : new Date(),
            removedAt: null,
            note: note ? String(note) : null,
            createdById,
            maintenanceId: maintenanceId || null,

            // ✅ NEW: snapshot cost at install time
            installCost: unitPrice,
            currency: unit.currency ?? "IDR",
          },
          include: {
            truck: true,
            stockUnit: { include: { item: true } },
          },
        });


        // update unit status + remove location
        const updatedUnit = await tx.stockUnit.update({
          where: { id: unitId },
          data: { status: "ASSIGNED", locationId: null },
        });

        // OUT movement
        const movement = await tx.stockMovement.create({
          data: {
            type: "OUT",
            itemId: unit.itemId,
            qty: 1,
            note: note ? String(note) : "Assigned to truck",
            createdById,
            fromLocationId: fromLoc,
            toLocationId: null,
            maintenanceId: maintenanceId || null,
            stockUnitId: unitId,
          },
        });

        return { assignment, unit: updatedUnit, movement };
      });

      res.json({ ok: true, ...result });
    } catch (e) {
      res.status(400).json({ ok: false, error: String(e.message || e) });
    }
  }
);

/**
 * POST /inventory/units/:unitId/remove
 * Remove from truck (close assignment) and optionally return to stock or scrap.
 * body: { removedAt?, statusAfter: "IN_STOCK"|"SCRAPPED"|"LOST", toLocationId?, note?, maintenanceId? }
 *
 * If statusAfter = IN_STOCK, toLocationId is required (where it goes back).
 */
router.post(
  "/units/:unitId/remove",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const createdById = req.user?.id || null;
    const { unitId } = req.params;
    const { removedAt, statusAfter, toLocationId, note, maintenanceId } = req.body || {};

    const after = statusAfter || "IN_STOCK";
    if (after === "IN_STOCK" && !toLocationId) {
      return res
        .status(400)
        .json({ ok: false, error: "toLocationId is required when returning to stock" });
    }

    try {
      const result = await prisma.$transaction(async (tx) => {
        const unit = await tx.stockUnit.findUnique({
          where: { id: unitId },
          include: { item: true },
        });
        if (!unit) throw new Error("Unit not found");

        // find open assignment
        const open = await tx.truckSparePartAssignment.findFirst({
          where: { stockUnitId: unitId, removedAt: null },
        });
        if (!open) throw new Error("No open assignment found for this unit");

        // close assignment
        const closed = await tx.truckSparePartAssignment.update({
          where: { id: open.id },
          data: {
            removedAt: removedAt ? new Date(removedAt) : new Date(),
            note: note ? String(note) : open.note,
            maintenanceId: maintenanceId || open.maintenanceId,
          },
          include: { truck: true },
        });

        let updatedUnit;

        if (after === "IN_STOCK") {
          await ensureStockRow(tx, unit.itemId, toLocationId);

          // increment qty back to warehouse
          await tx.inventoryStock.update({
            where: { itemId_locationId: { itemId: unit.itemId, locationId: toLocationId } },
            data: { qty: { increment: 1 } },
          });
          if (unit.inventoryBatchId) {
            await tx.inventoryBatch.update({
              where: { id: unit.inventoryBatchId },
              data: { remainingQty: { increment: 1 } },
            });
          }

          updatedUnit = await tx.stockUnit.update({
            where: { id: unitId },
            data: { status: "IN_STOCK", locationId: toLocationId },
          });

          // movement log (ADJUST or IN — choose IN because it returns)
          await tx.stockMovement.create({
            data: {
              type: "IN",
              itemId: unit.itemId,
              qty: 1,
              note: note ? String(note) : "Returned from truck",
              createdById,
              toLocationId,
              maintenanceId: maintenanceId || null,
              stockUnitId: unitId,
            },
          });
        } else {
          // SCRAPPED/LOST
          updatedUnit = await tx.stockUnit.update({
            where: { id: unitId },
            data: { status: after, locationId: null },
          });

          await tx.stockMovement.create({
            data: {
              type: "ADJUST",
              itemId: unit.itemId,
              qty: 0,
              note: note ? String(note) : `Unit marked ${after}`,
              createdById,
              stockUnitId: unitId,
              maintenanceId: maintenanceId || null,
            },
          });
        }

        return { assignment: closed, unit: updatedUnit };
      });

      res.json({ ok: true, ...result });
    } catch (e) {
      res.status(400).json({ ok: false, error: String(e.message || e) });
    }
  }
);

////////////////////////////////////////////////////
// REPORTS: WHERE IS THIS SPAREPART USED? (history)
////////////////////////////////////////////////////

/**
 * GET /inventory/units/:unitId/history
 */
router.get(
  "/units/:unitId/history",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const { unitId } = req.params;

    const history = await prisma.truckSparePartAssignment.findMany({
      where: { stockUnitId: unitId },
      include: {
        truck: true,
        maintenance: { include: { truck: true } },
        createdBy: true,
        stockUnit: { include: { item: true } },
      },
      orderBy: { installedAt: "desc" },
    });

    res.json({ ok: true, history });
  }
);

/**
 * GET /inventory/trucks/:truckId/spareparts?currentOnly=1
 */
router.get(
  "/trucks/:truckId/spareparts",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const { truckId } = req.params;
    const currentOnly = String(req.query.currentOnly || "") === "1";

    const rows = await prisma.truckSparePartAssignment.findMany({
      where: {
        truckId,
        ...(currentOnly ? { removedAt: null } : {}),
      },
      include: {
        stockUnit: { include: { item: true } },
        createdBy: true,
        maintenance: true,
      },
      orderBy: { installedAt: "desc" },
    });

    res.json({ ok: true, rows });
  }
);

router.post("/consume/:id/return", authRequired, requireRole(...inventoryAccess), async (req, res) => {
  const reason = String(req.body?.reason || "").trim();
  try {
    const returned = await prisma.$transaction(
      tx => returnDirectStock(tx, req.params.id, Number(req.body?.qty), reason, req.user.id),
      { isolationLevel: "Serializable", timeout: 30000 }
    );
    res.json({ ok: true, returned });
  } catch (error) {
    if (error.code === "P2034") return res.status(409).json({ error: "Saldo berubah. Muat ulang riwayat barang." });
    res.status(400).json({ error: error.message || "Gagal mengembalikan stok." });
  }
});

router.post(
  "/consume",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const createdById = req.user?.id || null;
    const { itemId, locationId, qty, note, destinationType, truckId } = req.body || {};
    const destination = String(destinationType || "OPERATIONAL").toUpperCase();

    if (!itemId || !locationId) {
      return res.status(400).json({ ok: false, error: "itemId and locationId are required" });
    }

    const useQty = num(qty, 0);
    if (useQty <= 0) {
      return res.status(400).json({ ok: false, error: "qty must be > 0" });
    }
    if (!["OPERATIONAL", "TRUCK"].includes(destination)) return res.status(400).json({ ok: false, error: "Tujuan penggunaan stok tidak valid" });
    if (destination === "TRUCK" && !truckId) return res.status(400).json({ ok: false, error: "Pilih mobil tujuan" });

    try {
      const result = await prisma.$transaction(async (tx) => {
        const item = await tx.item.findUnique({ where: { id: itemId } });
        if (!item) throw new Error("Item not found");
        if (item.isSerialized) throw new Error("consume is only for NON-serialized items");

        const location = await tx.inventoryLocation.findUnique({ where: { id: locationId } });
        if (!location) throw new Error("Location not found");
        const targetTruck = destination === "TRUCK" ? await tx.truck.findUnique({ where: { id: String(truckId) }, select: { id: true, plateNumber: true } }) : null;
        if (destination === "TRUCK" && !targetTruck) throw new Error("Mobil tujuan tidak ditemukan");

        await ensureStockRow(tx, itemId, locationId);

        const stock = await tx.inventoryStock.findUnique({
          where: { itemId_locationId: { itemId, locationId } },
        });

        const available = stock?.qty || 0;
        if (available < useQty) {
          throw new Error(`Insufficient stock at this location. Available: ${available}`);
        }

        // decrement qty
        const updated = await tx.inventoryStock.update({
          where: { itemId_locationId: { itemId, locationId } },
          data: { qty: { decrement: useQty } },
        });

        const costing = await consumeBatchesFifo(tx, itemId, locationId, useQty);
        if (costing.totalCost == null) throw new Error("Harga batch stok belum lengkap. Lengkapi harga penerimaan sebelum stok digunakan agar Accounting tidak kehilangan nilai.");
        const unitPrice = costing.unitPrice;

        if (targetTruck) {
          const existingTruckStock = await tx.truckPartStock.findUnique({ where: { truckId_itemId: { truckId: targetTruck.id, itemId } } });
          const oldQty = Number(existingTruckStock?.qty || 0);
          const oldValue = existingTruckStock?.unitPrice == null ? 0 : oldQty * Number(existingTruckStock.unitPrice);
          const nextUnitPrice = existingTruckStock?.unitPrice == null && oldQty > 0 ? null : roundUnitPrice((oldValue + useQty * unitPrice) / (oldQty + useQty));
          await tx.truckPartStock.upsert({
            where: { truckId_itemId: { truckId: targetTruck.id, itemId } },
            create: { truckId: targetTruck.id, itemId, qty: useQty, unitPrice },
            update: { qty: { increment: useQty }, unitPrice: nextUnitPrice },
          });
        }

        // movement log (use CONSUME or OUT; pick one and keep consistent)
        const movement = await tx.stockMovement.create({
          data: {
            type: "OUT", // ✅ if your enum doesn't have this, change to "OUT" instead
            itemId,
            qty: useQty,
            unitPrice,
            totalCost: costing.totalCost,
            note: note ? String(note) : targetTruck ? `Stok langsung untuk ${targetTruck.plateNumber}` : "Pemakaian operasional umum / kantor",
            createdById,
            fromLocationId: locationId,
            toLocationId: null,
            toTruckId: targetTruck?.id || null,
          },
        });
        if (costing.allocations.length) await tx.stockMovementBatchAllocation.createMany({ data: costing.allocations.map(allocation => ({ ...allocation, movementId: movement.id })) });
        if (Number(costing.totalCost || 0) > 0) await postJournal(tx, {
          date: movement.createdAt,
          description: targetTruck ? `Pemakaian ${item.name} untuk ${targetTruck.plateNumber}` : `Pemakaian ${item.name} untuk operasional umum / kantor`,
          sourceType: "INVENTORY_USAGE",
          sourceId: movement.id,
          createdById,
          lines: [{ code: SYSTEM_ACCOUNTS.EXPENSE, debit: costing.totalCost }, { code: SYSTEM_ACCOUNTS.INVENTORY, credit: costing.totalCost }],
        });

        return {
          movement,
          newQtyAtLocation: updated.qty,
          usedQty: useQty,
          unitPrice,
          totalCost: costing.totalCost,
          accountingPosted: Number(costing.totalCost || 0) > 0,
          destination: targetTruck ? { type: "TRUCK", truck: targetTruck } : { type: "OPERATIONAL" },
        };
      });

      res.json({ ok: true, ...result });
    } catch (e) {
      res.status(400).json({ ok: false, error: String(e.message || e) });
    }
  }
);

// POST /inventory/units/:id/scrap
// POST /inventory/units/:id/scrap
router.post(
  "/units/:id/scrap",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    const unitId = req.params.id;
    const { note } = req.body || {};
    const userId = req.user?.id; // from auth middleware

    try {
      const result = await prisma.$transaction(async (tx) => {
        const unit = await tx.stockUnit.findUnique({
          where: { id: unitId },
          include: {
            assignments: {
              where: { removedAt: null },
              orderBy: { installedAt: "desc" },
              take: 1,
              include: { truck: true },
            },
          },
        });

        if (!unit) throw new Error("Unit not found");
        if (unit.status === "SCRAPPED") throw new Error("Unit already scrapped");

        const activeAssign = unit.assignments?.[0] || null;

        // ✅ 1) If currently installed on a truck, mark it removed
        if (activeAssign) {
          await tx.truckSparePartAssignment.update({
            where: { id: activeAssign.id },
            data: { removedAt: new Date() },
          });
        }

        const oldLocationId = unit.locationId;

        // ✅ 2) If unit was still IN_STOCK at a location, decrease InventoryStock qty by 1
        // (only makes sense if you keep InventoryStock for serialized items)
        if (unit.status === "IN_STOCK" && oldLocationId) {
          await tx.inventoryStock.update({
            where: {
              itemId_locationId: { itemId: unit.itemId, locationId: oldLocationId },
            },
            data: { qty: { decrement: 1 } },
          });
        }

        // ✅ 3) Mark unit SCRAPPED (retired)
        const updatedUnit = await tx.stockUnit.update({
          where: { id: unitId },
          data: {
            status: "SCRAPPED",
            locationId: null, // scrapped units are not in a warehouse location
            scrappedAt: new Date(), // ✅ ADD THIS
          },
        });

        // ✅ 4) Create movement (your enum has no SCRAP, so use OUT + note)
        await tx.stockMovement.create({
          data: {
            type: "OUT",
            itemId: unit.itemId,
            qty: 1,
            note: `SCRAP: ${note || "Unit retired / unusable"}`,
            createdById: userId || null,
            fromLocationId: oldLocationId || null,
            toLocationId: null,
            stockUnitId: unit.id,
          },
        });

        return { unit: updatedUnit, wasAssignedToTruck: !!activeAssign, truck: activeAssign?.truck || null };
      });

      res.json({ ok: true, ...result });
    } catch (e) {
      res.status(400).json({ ok: false, error: String(e?.message || e) });
    }
  }
);

// PATCH /inventory/units/:id  (update barcode)
router.patch(
  "/units/:id",
  authRequired,
  requireRole("OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"),
  async (req, res) => {
    try {
      const unitId = req.params.id;
      const barcodeRaw = req.body?.barcode;

      const barcode = String(barcodeRaw || "").trim();
      if (!barcode) return res.status(400).json({ error: "Barcode is required" });

      // (optional) limit length to avoid weird scans
      if (barcode.length > 64) return res.status(400).json({ error: "Barcode too long" });

      const updated = await prisma.stockUnit.update({
        where: { id: unitId },
        data: { barcode },
      });

      res.json({ ok: true, unit: updated });
    } catch (e) {
      // Prisma unique barcode constraint -> show nicer error
      if (e?.code === "P2002") {
        return res.status(400).json({ error: "Barcode already used by another unit" });
      }
      res.status(400).json({ error: String(e?.message || e) });
    }
  }
);



module.exports = router;
