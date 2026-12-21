// Arsip Dokumen API. Owner + Admin can view, upload and edit; only the Owner
// can delete (soft delete, restorable) or remove folders.
const express = require("express");
const { z } = require("zod");
const { prisma } = require("../prisma");
const { authRequired } = require("../middleware/authRequired");
const { requireRole } = require("../middleware/requireRole");
const A = require("../services/documentArchive");

const router = express.Router();
router.use(authRequired, requireRole("OWNER", "ADMIN"));
const ownerOnly = requireRole("OWNER");

const PAGE_SIZE = 30;
const TYPE_KEYS = Object.keys(A.TYPES);
const fileIdFrom = (f) => (typeof f === "string" ? f : f?.storedFileId || String(f?.url || "").match(/\/api\/uploads\/([^/?#]+)/)?.[1] || null);
const day = (s) => (s ? new Date(`${s}T00:00:00+07:00`) : null);
const fail = (res, status, error) => res.status(status).json({ error });
const zodMessage = (e) => e.issues?.[0]?.message || "Data tidak valid";

const docInclude = {
  folder: { select: { id: true, name: true } },
  customer: { select: { id: true, name: true } },
  invoice: { select: { id: true, number: true, customerName: true } },
  createdBy: { select: { id: true, name: true } },
  files: { orderBy: { sortOrder: "asc" }, select: { id: true, storedFileId: true, fileName: true, mimeType: true, size: true, sortOrder: true } },
  emails: { orderBy: { createdAt: "desc" }, take: 10, select: { id: true, recipients: true, subject: true, sentByName: true, createdAt: true } },
};
const shape = (d) => ({ ...d, files: (d.files || []).map((f) => ({ ...f, url: `/api/uploads/${f.storedFileId}` })) });

const docBody = z.object({
  title: z.string().trim().min(1, "Judul wajib diisi").max(160),
  type: z.enum(TYPE_KEYS).default("LAINNYA"),
  number: z.string().trim().max(80).optional().nullable(),
  documentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Tanggal tidak valid").optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
  folderId: z.string().max(40).optional().nullable(),
  customerId: z.string().max(40).optional().nullable(),
  invoiceId: z.string().max(40).optional().nullable(),
  files: z.array(z.any()).max(40).optional(),
});

async function resolveLinks(data) {
  if (data.folderId && !(await prisma.archiveFolder.findUnique({ where: { id: data.folderId } }))) throw Object.assign(new Error("Folder tidak ditemukan"), { status: 400 });
  if (data.customerId && !(await prisma.customer.findUnique({ where: { id: data.customerId } }))) throw Object.assign(new Error("Pelanggan tidak ditemukan"), { status: 400 });
  if (data.invoiceId) {
    const inv = await prisma.invoice.findUnique({ where: { id: data.invoiceId }, select: { id: true, customerId: true } });
    if (!inv) throw Object.assign(new Error("Invoice tidak ditemukan"), { status: 400 });
    // Linking an invoice also links its customer when none was chosen.
    if (!data.customerId && inv.customerId) data.customerId = inv.customerId;
  }
}

async function storedFiles(list) {
  const ids = [...new Set((list || []).map(fileIdFrom).filter(Boolean))];
  if (!ids.length) return [];
  const found = await prisma.storedFile.findMany({ where: { id: { in: ids } }, select: { id: true, fileName: true, mimeType: true, size: true } });
  if (found.length !== ids.length) throw Object.assign(new Error("Sebagian file belum terunggah. Coba unggah ulang."), { status: 400 });
  const byId = new Map(found.map((f) => [f.id, f]));
  return ids.map((id) => byId.get(id));
}

const fields = (d) => ({
  title: d.title, type: d.type, number: d.number || null, notes: d.notes || null,
  documentDate: d.documentDate ? day(d.documentDate) : null, tags: d.tags || [],
  folderId: d.folderId || null, customerId: d.customerId || null, invoiceId: d.invoiceId || null,
});

// ---------------------------------------------------------------- folders
router.get("/folders", async (_req, res) => {
  const [folders, counts, total, unfiled, trash] = await Promise.all([
    prisma.archiveFolder.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.archiveDocument.groupBy({ by: ["folderId"], where: { deletedAt: null }, _count: { _all: true } }),
    prisma.archiveDocument.count({ where: { deletedAt: null } }),
    prisma.archiveDocument.count({ where: { deletedAt: null, folderId: null } }),
    prisma.archiveDocument.count({ where: { deletedAt: { not: null } } }),
  ]);
  const byFolder = new Map(counts.map((c) => [c.folderId, c._count._all]));
  res.json({ folders: folders.map((f) => ({ ...f, count: byFolder.get(f.id) || 0 })), total, unfiled, trash, types: A.TYPES, emailConfigured: A.emailConfigured() });
});

const folderBody = z.object({ name: z.string().trim().min(1, "Nama folder wajib diisi").max(60) });
router.post("/folders", async (req, res) => {
  const parsed = folderBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, zodMessage(parsed.error));
  const exists = await prisma.archiveFolder.findFirst({ where: { name: { equals: parsed.data.name, mode: "insensitive" } } });
  if (exists) return fail(res, 409, "Folder dengan nama itu sudah ada");
  res.status(201).json(await prisma.archiveFolder.create({ data: { name: parsed.data.name, createdById: req.user.id }, select: { id: true, name: true } }));
});

router.patch("/folders/:id", async (req, res) => {
  const parsed = folderBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, zodMessage(parsed.error));
  const folder = await prisma.archiveFolder.findUnique({ where: { id: req.params.id } });
  if (!folder) return fail(res, 404, "Folder tidak ditemukan");
  const clash = await prisma.archiveFolder.findFirst({ where: { name: { equals: parsed.data.name, mode: "insensitive" }, id: { not: folder.id } } });
  if (clash) return fail(res, 409, "Folder dengan nama itu sudah ada");
  res.json(await prisma.archiveFolder.update({ where: { id: folder.id }, data: { name: parsed.data.name }, select: { id: true, name: true } }));
});

// Removing a folder keeps its documents (they move to "Tanpa folder").
router.delete("/folders/:id", ownerOnly, async (req, res) => {
  const folder = await prisma.archiveFolder.findUnique({ where: { id: req.params.id } });
  if (!folder) return fail(res, 404, "Folder tidak ditemukan");
  await prisma.archiveDocument.updateMany({ where: { folderId: folder.id }, data: { folderId: null } });
  await prisma.archiveFolder.delete({ where: { id: folder.id } });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- lookups
router.get("/lookup", async (req, res) => {
  const q = String(req.query.q || "").trim().slice(0, 60);
  const contains = { contains: q, mode: "insensitive" };
  const [customers, invoices] = await Promise.all([
    prisma.customer.findMany({ where: q ? { name: contains } : {}, orderBy: { name: "asc" }, take: 8, select: { id: true, name: true } }),
    prisma.invoice.findMany({ where: q ? { OR: [{ number: contains }, { customerName: contains }] } : {}, orderBy: { issuedAt: "desc" }, take: 8, select: { id: true, number: true, customerName: true, customerId: true, issuedAt: true } }),
  ]);
  res.json({ customers, invoices });
});

// ---------------------------------------------------------------- documents
router.get("/documents", async (req, res) => {
  const q = String(req.query.q || "").trim().slice(0, 80);
  const page = Math.max(1, Number(req.query.page) || 1);
  const trash = req.query.trash === "1";
  if (trash && req.user.role !== "OWNER") return fail(res, 403, "Hanya pemilik yang bisa membuka Sampah");
  const and = [{ deletedAt: trash ? { not: null } : null }];
  if (req.query.folderId === "none") and.push({ folderId: null });
  else if (req.query.folderId) and.push({ folderId: String(req.query.folderId) });
  if (req.query.type && TYPE_KEYS.includes(req.query.type)) and.push({ type: req.query.type });
  if (req.query.customerId) and.push({ customerId: String(req.query.customerId) });
  if (req.query.invoiceId) and.push({ invoiceId: String(req.query.invoiceId) });
  if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.from || "")) and.push({ documentDate: { gte: day(req.query.from) } });
  if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.to || "")) and.push({ documentDate: { lt: new Date(day(req.query.to).getTime() + 86400000) } });
  if (q) {
    const c = { contains: q, mode: "insensitive" };
    and.push({ OR: [
      { title: c }, { number: c }, { notes: c }, { tags: { has: q.toLowerCase() } },
      { customer: { name: c } }, { invoice: { number: c } }, { invoice: { customerName: c } },
      { files: { some: { fileName: c } } },
    ] });
  }
  const where = { AND: and };
  const [items, total] = await Promise.all([
    prisma.archiveDocument.findMany({ where, include: docInclude, orderBy: [{ documentDate: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
    prisma.archiveDocument.count({ where }),
  ]);
  res.json({ items: items.map(shape), total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) });
});

async function loadDoc(req, res, { allowDeleted = false } = {}) {
  const doc = await prisma.archiveDocument.findUnique({ where: { id: req.params.id }, include: docInclude });
  if (!doc || (doc.deletedAt && !(allowDeleted && req.user.role === "OWNER"))) { fail(res, 404, "Dokumen tidak ditemukan"); return null; }
  return doc;
}

router.get("/documents/:id", async (req, res) => {
  const doc = await loadDoc(req, res, { allowDeleted: true });
  if (doc) res.json(shape(doc));
});

router.post("/documents", async (req, res) => {
  try {
    const parsed = docBody.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, zodMessage(parsed.error));
    const data = { ...parsed.data, tags: (parsed.data.tags || []).map((t) => t.toLowerCase()) };
    await resolveLinks(data);
    const files = await storedFiles(data.files);
    if (!files.length) return fail(res, 400, "Tambahkan minimal satu foto atau PDF");
    const doc = await prisma.archiveDocument.create({
      data: { ...fields(data), createdById: req.user.id, files: { create: files.map((f, i) => ({ storedFileId: f.id, fileName: f.fileName, mimeType: f.mimeType, size: f.size, sortOrder: i })) } },
      include: docInclude,
    });
    res.status(201).json(shape(doc));
  } catch (e) {
    fail(res, e.status || 500, e.status ? e.message : "Gagal menyimpan dokumen");
  }
});

// Edit details; `files` (when given) is the full new list, in order — new
// uploads are added, removed ones are detached (the stored file is kept).
router.patch("/documents/:id", async (req, res) => {
  try {
    const doc = await loadDoc(req, res);
    if (!doc) return undefined;
    const parsed = docBody.safeParse({ ...shape(doc), documentDate: doc.documentDate ? new Date(doc.documentDate.getTime() + 7 * 3600e3).toISOString().slice(0, 10) : null, files: undefined, ...req.body });
    if (!parsed.success) return fail(res, 400, zodMessage(parsed.error));
    const data = { ...parsed.data, tags: (parsed.data.tags || []).map((t) => t.toLowerCase()) };
    await resolveLinks(data);
    let fileOps = {};
    if (Array.isArray(req.body.files)) {
      const files = await storedFiles(req.body.files);
      if (!files.length) return fail(res, 400, "Dokumen harus punya minimal satu foto atau PDF");
      fileOps = { files: { deleteMany: {}, create: files.map((f, i) => ({ storedFileId: f.id, fileName: f.fileName, mimeType: f.mimeType, size: f.size, sortOrder: i })) } };
    }
    const updated = await prisma.archiveDocument.update({ where: { id: doc.id }, data: { ...fields(data), ...fileOps }, include: docInclude });
    res.json(shape(updated));
  } catch (e) {
    fail(res, e.status || 500, e.status ? e.message : "Gagal menyimpan perubahan");
  }
});

router.delete("/documents/:id", ownerOnly, async (req, res) => {
  const doc = await loadDoc(req, res);
  if (!doc) return;
  await prisma.archiveDocument.update({ where: { id: doc.id }, data: { deletedAt: new Date(), deletedById: req.user.id } });
  res.json({ ok: true });
});

router.post("/documents/:id/restore", ownerOnly, async (req, res) => {
  const doc = await loadDoc(req, res, { allowDeleted: true });
  if (!doc) return;
  await prisma.archiveDocument.update({ where: { id: doc.id }, data: { deletedAt: null, deletedById: null } });
  res.json({ ok: true });
});

// One PDF of all photos (or the original PDF when the document is a single PDF).
router.get("/documents/:id/pdf", async (req, res) => {
  try {
    const doc = await loadDoc(req, res, { allowDeleted: true });
    if (!doc) return undefined;
    const built = await A.buildDocumentPdf(doc, { withInfo: req.query.info === "1" });
    if (!built.pdf) return fail(res, 400, "Dokumen ini hanya berisi beberapa file PDF. Unduh masing-masing file PDF-nya.");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `${req.query.inline === "1" ? "inline" : "attachment"}; filename="${built.fileName}"`);
    return res.send(built.pdf);
  } catch (e) {
    console.error("Archive PDF failed", e);
    return fail(res, 500, "Gagal membuat PDF");
  }
});

const emailBody = z.object({
  to: z.union([z.string(), z.array(z.string())]),
  cc: z.union([z.string(), z.array(z.string())]).optional(),
  subject: z.string().trim().max(200).optional(),
  message: z.string().trim().max(4000).optional(),
  withInfo: z.boolean().optional(),
});
router.post("/documents/:id/email", async (req, res) => {
  try {
    const parsed = emailBody.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, zodMessage(parsed.error));
    const to = A.parseRecipients(parsed.data.to);
    const cc = A.parseRecipients(parsed.data.cc || []);
    if (!to.recipients.length) return fail(res, 400, "Isi alamat email penerima");
    if (to.invalid.length || cc.invalid.length) return fail(res, 400, `Alamat email tidak valid: ${[...to.invalid, ...cc.invalid].join(", ")}`);
    if (to.recipients.length + cc.recipients.length > 10) return fail(res, 400, "Maksimal 10 penerima");
    const doc = await loadDoc(req, res);
    if (!doc) return undefined;
    const sent = await A.emailDocument(doc, { to: to.recipients, cc: cc.recipients, subject: parsed.data.subject, message: parsed.data.message, withInfo: parsed.data.withInfo, sender: req.user.name });
    await prisma.archiveDocumentEmail.create({ data: { documentId: doc.id, recipients: [...to.recipients, ...cc.recipients], subject: sent.subject, sentById: req.user.id, sentByName: req.user.name || null, providerId: sent.id } });
    return res.json({ ok: true, ...sent });
  } catch (e) {
    if (!e.status) console.error("Archive email failed", e);
    return fail(res, e.status || 500, e.status ? e.message : "Gagal mengirim email");
  }
});

module.exports = router;
