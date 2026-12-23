const { prisma } = require("../src/prisma");

async function link(tx, apply) {
  const plateNumber = "BK 8986 XO";
  const number = "PO-2026-23/12-0004";
  const matches = await tx.stockMovement.findMany({
    where: {
      type: "OUT", qty: 1, stockUnitId: null, toTruck: { plateNumber },
      item: { sku: "RING_KOMPRESSOR" },
      note: `Pembelian langsung untuk ${plateNumber} · ${number}`,
      createdAt: { gte: new Date("2026-12-23T15:10:00+07:00"), lt: new Date("2026-12-23T15:11:00+07:00") },
      batchAllocations: { some: { batch: { goodsReceiptItem: {
        priceSource: "BOSS_PURCHASE_TRUCK", returnedQty: 0,
        purchaseOrderItem: { purchaseOrder: { number } },
      } } } },
    },
    take: 2,
  });
  if (matches.length !== 1) throw Error("Mutasi tidak ditemukan atau tidak unik.");
  const [row] = matches;
  if (row.maintenanceId) return "Mutasi sudah terhubung. Tidak ada perubahan.";
  const jobs = await tx.truckMaintenance.findMany({
    where: { truckId: row.toTruckId, status: "OPEN" }, take: 2,
  });
  if (jobs.length !== 1 || jobs[0].createdAt > row.createdAt) throw Error("Servis yang sesuai tidak dapat dipastikan.");
  const [job] = jobs;
  if (apply) {
    const result = await tx.stockMovement.updateMany({
      where: { id: row.id, maintenanceId: null, toTruckId: job.truckId },
      data: { maintenanceId: job.id },
    });
    if (result.count !== 1) throw Error("Mutasi berubah. Koreksi dibatalkan.");
  }
  return `${apply ? "Tertaut" : "Simulasi"}: ${number} · RING_KOMPRESSOR 1 SET · ${plateNumber} · ${job.number}`;
}

if (require.main === module) {
  prisma.$transaction(tx => link(tx, process.argv.includes("--apply")), { isolationLevel: "Serializable" })
    .then(console.log).catch(e => { console.error(e.errorCode || e.code || e.message); process.exitCode = 1; })
    .finally(() => prisma.$disconnect().catch(() => {}));
}
module.exports = link;
