// backend/src/routes/uploads.js
const express = require("express");
const multer = require("multer");
const { randomUUID } = require("crypto");
const jwt = require("jsonwebtoken");
const { authRequired } = require("../middleware/authRequired");
const { prisma } = require("../prisma");
const { deleteObject, getObject, isR2Configured, putObject } = require("../services/r2Storage");

const router = express.Router();

const allowedTypes = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);

function hasValidSignature(file) {
  const b = file.buffer;
  if (!b || b.length < 12) return false;
  if (file.mimetype === "application/pdf") return b.subarray(0, 5).toString("ascii") === "%PDF-";
  if (file.mimetype === "image/jpeg") return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (file.mimetype === "image/png") return b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (file.mimetype === "image/webp") return b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP";
  return false;
}

const upload = multer({
  // Proofs are kept behind authenticated download routes, never public URLs.
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = allowedTypes.has(String(file.mimetype || "").toLowerCase());
    cb(allowed ? null : new Error("Hanya PDF, JPG, PNG, dan WEBP yang diperbolehkan"), allowed);
  },
});

// Time-limited image endpoint used by email clients. The signed token keeps
// private R2 objects inaccessible without a valid email URL.
router.get("/email/:token", async (req, res) => {
  try {
    const payload = jwt.verify(req.params.token, process.env.JWT_SECRET);
    if (payload?.type !== "email-proof" || !payload.fileId) return res.status(403).send("Tautan bukti tidak valid");
    const file = await prisma.storedFile.findUnique({ where: { id: payload.fileId } });
    if (!file || !String(file.mimeType || "").startsWith("image/")) return res.status(404).send("Bukti foto tidak ditemukan");
    res.setHeader("Content-Type", file.mimeType);
    res.setHeader("Content-Length", String(file.size));
    res.setHeader("Content-Disposition", "inline");
    res.setHeader("Cache-Control", "private, max-age=604800, immutable");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    if (file.storageProvider === "R2" && file.storageKey) {
      const object = await getObject(file.storageKey);
      if (!object.Body) return res.status(404).send("Isi bukti tidak ditemukan");
      return object.Body.pipe(res);
    }
    if (!file.data) return res.status(404).send("Isi bukti tidak ditemukan");
    return res.send(Buffer.from(file.data));
  } catch {
    return res.status(403).send("Tautan bukti sudah kedaluwarsa atau tidak valid");
  }
});

// Public read endpoint. IDs are unguessable CUIDs and the response is inline so
// image/PDF proofs can be opened directly from a new browser tab.
router.get("/:id", authRequired, async (req, res) => {
  try {
    const file = await prisma.storedFile.findUnique({ where: { id: req.params.id } });
    if (!file) return res.status(404).send("Bukti tidak ditemukan");
    const safeName = String(file.fileName || "bukti").replace(/[\r\n"\\]/g, "_");
    res.setHeader("Content-Type", file.mimeType || "application/octet-stream");
    res.setHeader("Content-Length", String(file.size));
    res.setHeader("Content-Disposition", `inline; filename="${safeName}"`);
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    if (file.storageProvider === "R2" && file.storageKey) {
      const object = await getObject(file.storageKey);
      if (!object.Body) return res.status(404).send("Isi bukti tidak ditemukan");
      object.Body.on("error", error => {
        console.error("R2 download stream failed", error);
        if (!res.headersSent) res.status(502).end("Gagal mengambil bukti dari penyimpanan");
        else res.destroy(error);
      });
      return object.Body.pipe(res);
    }
    if (!file.data) return res.status(404).send("Isi bukti tidak ditemukan");
    return res.send(Buffer.from(file.data));
  } catch (e) {
    console.error("File download failed", e);
    res.status(400).send(e.message || "Gagal membuka bukti");
  }
});

router.post("/", authRequired, (req, res, next) => {
  upload.array("files", 10)(req, res, (error) => {
    if (!error) return next();
    const message = error.code === "LIMIT_FILE_SIZE"
      ? "Ukuran setiap file maksimal 15 MB"
      : error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE"
        ? "Maksimal 10 file dalam sekali upload"
        : error.message || "Upload gagal";
    return res.status(400).json({ error: message });
  });
}, async (req, res) => {
  try {
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: "Pilih minimal satu file PDF atau gambar" });
    if (files.some((file) => !hasValidSignature(file))) {
      return res.status(400).json({ error: "Isi file tidak sesuai dengan format PDF atau gambar yang dipilih" });
    }
    const useR2 = isR2Configured();
    const out = await Promise.all(files.map(f => storeProof(f, useR2)));
    res.json({ items: out, storage: useR2 ? "r2" : "database" });
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Upload failed" });
  }
});

async function storeProof(f, useR2 = isR2Configured()) {
  if (!allowedTypes.has(f.mimetype) || !hasValidSignature(f) || f.size > 15 * 1024 * 1024) throw new Error("Bukti tidak valid");
  const fileName = f.originalname || "bukti";
  const mimeType = f.mimetype || "application/octet-stream";
  if (!useR2) {
    const stored = await prisma.storedFile.create({ data: { fileName, mimeType, size: f.size, data: f.buffer } });
    return { url: `/api/uploads/${stored.id}`, fileName: stored.fileName, mimeType: stored.mimeType, size: stored.size };
  }
  const now = new Date();
  const key = `proofs/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${randomUUID()}`;
  await putObject({ key, body: f.buffer, contentType: mimeType, metadata: { originalname: encodeURIComponent(fileName) } });
  let stored;
  try {
    stored = await prisma.storedFile.create({ data: { fileName, mimeType, size: f.size, storageProvider: "R2", storageKey: key, data: null } });
  } catch (error) {
    await deleteObject(key).catch(cleanupError => console.error("R2 cleanup failed", cleanupError));
    throw error;
  }
  return { url: `/api/uploads/${stored.id}`, fileName: stored.fileName, mimeType: stored.mimeType, size: stored.size };
}

module.exports = router;
module.exports.storeProof = storeProof;
