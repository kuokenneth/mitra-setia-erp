const path = require("node:path");
const fs = require("node:fs/promises");
require("dotenv").config({ path: path.join(__dirname, "../.env") });
const { prisma } = require("../src/prisma");

const number = "GR-2026-28/12-0001";
const fileName = "PHOTO-2026-12-28-15-26-48.jpg";
async function main() {
  const source = process.argv[2] || path.join(require("node:os").homedir(), "Downloads", fileName);
  if (path.basename(source) !== fileName) throw new Error("Nama foto pengganti tidak sesuai");
  const data = await fs.readFile(source);
  if (data.length > 5000000 || data.subarray(0,3).toString("hex") !== "ffd8ff" ||
      data.subarray(-2).toString("hex") !== "ffd9") throw new Error("Periksa file JPEG");
  const where = {
    number, deliveryNote: "B35/12",
    deliveryNoteFileName: "17984409004254387389209624995020.jpg",
    purchaseOrder: { number: "PO-2026-28/12-0001", supplier: { name: "HARAPAN MAKMUR" } },
  };
  const id = await prisma.$transaction(async tx => {
    const receipt = await tx.goodsReceipt.findFirst({ where });
    if (!receipt?.deliveryNoteProofUrl) throw new Error("Data bukti lama tidak cocok atau sudah diganti");
    const file = await tx.storedFile.create({ data: { fileName, data, mimeType: "image/jpeg", size: data.length } });
    const result = await tx.goodsReceipt.updateMany({
      where: { ...where, id: receipt.id, deliveryNoteProofUrl: receipt.deliveryNoteProofUrl },
      data: { deliveryNoteProofUrl: "/api/uploads/" + file.id, deliveryNoteFileName: fileName,
        deliveryNoteMimeType: file.mimeType, deliveryNoteSize: data.length },
    });
    if (result.count !== 1) throw new Error("Data berubah, koreksi dibatalkan");
    return file.id;
  });
  const receipt = await prisma.goodsReceipt.findUnique({ where: { number } });
  const saved = await prisma.storedFile.findUnique({ where: { id } });
  if (receipt.deliveryNoteProofUrl !== "/api/uploads/" + id || !Buffer.from(saved.data).equals(data))
    throw new Error("Koreksi tersimpan tetapi verifikasi gagal");
  console.log(number, "Foto terverifikasi", fileName);
}
main().catch(error => { console.error(error.code || error.message); process.exitCode = 1; })
  .finally(() => prisma.$disconnect().catch(() => {}));
