const express = require("express");
const { z } = require("zod");
const { prisma } = require("../prisma");
const { authRequired } = require("../middleware/authRequired");
const intake = require("../services/expenseIntake");
const { readProof } = require("../services/notificationProof");
const short = z.string().trim().max(180).default("");
const amount = z.number().int().min(0).max(2147483647);
const formSchema = z.object({
  expenseDate: short,
  total: amount,
  bankName: short,
  accountNumber: short,
  accountName: short,
  reference: short,
  split: z.boolean().default(false),
  rows: z
    .array(
      z.object({
        plate: short,
        truckId: short,
        tripId: short,
        category: short,
        clientName: short,
        amount,
        notes: z.string().trim().max(3000),
        reason: z.string().trim().max(500),
      }),
    )
    .min(1)
    .max(60),
});
function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { publicStatus: status });
}
const stale = "Draft sudah berubah. Muat ulang sebelum melanjutkan.";
async function claim(repo, id, version, data) {
  const updated = await repo.updateMany({
    where: { id, status: "OPEN", version },
    data: { ...data, version: { increment: 1 } },
  });
  check(updated.count === 1, stale, 409);
}
async function confirm(tx, draft, form, userId, { parseExpenseDate, categories, journalPayment }) {
  const proofs = draft.sources.flatMap((s) => s.proofs);
  const proof = proofs[0];
  check(proof, "Lampirkan bukti transfer terlebih dahulu.");
  const expenseDate = parseExpenseDate(form.expenseDate);
  check(expenseDate, "Tanggal pengeluaran tidak valid.");
  check(
    form.bankName && form.accountName && /^\d{5,30}$/.test(form.accountNumber),
    "Lengkapi bank, nama penerima dan nomor rekening.",
  );
  check(
    form.total > 0 && form.rows.reduce((sum, row) => sum + row.amount, 0) === form.total,
    "Total alokasi harus sama dengan bukti transfer.",
  );
  const keys = proofs.map((p) => "file:" + p.hash);
  const references = [form.reference, ...draft.sources.map((s) => s.receipt?.reference)].filter(Boolean);
  for (const ref of references) keys.push("ref:" + ref.toUpperCase().replace(/\s/g, ""));
  check(new Set(proofs.map((p) => p.hash)).size === proofs.length, "Bukti yang sama terlampir dua kali.");
  for (const key of new Set(keys)) {
    check(
      !(await tx.whatsappPaymentKey.findUnique({ where: { key } })),
      "Bukti atau ID transaksi sudah digunakan.",
      409,
    );
    await tx.whatsappPaymentKey.create({ data: { key, draftId: draft.id } });
  }
  const ids = [];
  for (const row of form.rows) {
    const { truckId, tripId, reason, category, clientName, notes, amount } = row;
    check(amount > 0 && reason, "Lengkapi nominal dan keterangan setiap baris.");
    check(
      categories.includes(category) && !["EMPLOYEE_RECEIVABLE", "FINANCE_DEBT_PAYMENT"].includes(category),
      "Gunakan form khusus untuk piutang atau leasing.",
    );
    check(!row.plate || truckId, "Pilih mobil untuk nomor polisi yang terbaca.");
    if (truckId)
      check(
        await tx.truck.findUnique({ where: { id: truckId }, select: { id: true } }),
        "Armada tidak ditemukan.",
      );
    if (tripId)
      check(
        truckId &&
          (await tx.trip.findFirst({
            where: { id: tripId, truckId, status: { not: "CANCELLED" } },
            select: { id: true },
          })),
        "Trip tidak sesuai dengan mobil atau telah dibatalkan.",
      );
    const paid = await tx.expense.create({
      data: {
        paymentMethod: "BANK_TRANSFER",
        status: "PAID",
        createdById: userId,
        proofUploadedById: userId,
        expenseDate,
        paidAt: expenseDate,
        amount,
        category,
        reason,
        clientName: clientName || null,
        notes: notes || null,
        bankName: form.bankName,
        accountNumber: form.accountNumber,
        accountName: form.accountName,
        tripId: tripId || null,
        truckId: tripId ? null : truckId || null,
        proofUrl: proof.url,
        proofMimeType: proof.mimeType,
        proofFileName: proof.fileName,
        proofSize: proof.size,
      },
    });
    await journalPayment(tx, paid, userId);
    ids.push(paid.id);
  }
  await tx.whatsappExpenseDraft.update({ where: { id: draft.id }, data: { expenseIds: ids } });
}
module.exports = function draftRoutes(options) {
  const router = express.Router();
  router.use(authRequired, (req, res, next) => {
    const u = req.user;
    if (["OWNER", "ADMIN"].includes(u.role) || (u.role === "STAFF" && u.canReviewWhatsappExpenses)) return next();
    res.status(403).json({ error: "Khusus admin keuangan." });
  });
  router.get("/", async (req, res) => {
    const status = ["REJECTED", "CONFIRMED"].includes(req.query.status) ? req.query.status : "OPEN";
    const [items, trucks] = await Promise.all([
      prisma.whatsappExpenseDraft.findMany({
        where: { status },
        orderBy: { createdAt: "desc" },
        ...(status === "OPEN" ? {} : { take: 100 }),
      }),
      prisma.truck.findMany({ select: { id: true, plateNumber: true }, orderBy: { plateNumber: "asc" } }),
    ]);
    res.json({
      items,
      trucks,
      ai: intake.configured(),
      group: !!(process.env.WHATSAPP_EXPENSE_GROUP_ID && process.env.WHATSAPP_EXPENSE_SENDERS),
    });
  });
  router.get("/trips/:truckId", async (req, res) => {
    const items = await prisma.trip.findMany({
      where: { truckId: req.params.truckId, status: { not: "CANCELLED" } },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        tripNo: true,
        plannedDepartAt: true,
        dispatchedAt: true,
        fromText: true,
        toText: true,
        status: true,
        driverUser: { select: { name: true } },
        order: { select: { customerName: true, fromText: true, toText: true } },
      },
    });
    res.json({ items });
  });
  router.post("/", async (req, res) => {
    const { text, files } = z
      .object({
        text: z.string().trim().max(8000),
        files: z.array(z.string().regex(/^\/api\/uploads\/[\w-]+$/)).max(6),
      })
      .parse(req.body);
    check(text || files.length, "Masukkan chat atau foto.");
    const proofs = [];
    for (const url of files) {
      const fileData = await readProof({ url, mimeType: "image/jpeg" });
      check(fileData?.file.mimeType.startsWith("image/"), "Foto bukti tidak ditemukan.");
      const { file, content } = fileData;
      proofs.push({
        url,
        fileName: file.fileName,
        mimeType: file.mimeType,
        size: file.size,
        hash: intake.hash(content),
      });
    }
    const source = await intake.makeSource({
      text,
      proofs,
      name: req.user.name || "Admin",
      sender: req.user.id,
      at: new Date().toISOString(),
    });
    res.status(201).json(await intake.createDraft(source, "manual"));
  });
  router.post("/:id", async (req, res) => {
    const { action, version, form, other, verified, mergedId } = z
      .object({
        action: z.enum(["save", "reject", "confirm", "merge", "detach"]),
        version: z.number().int().nonnegative(),
        form: formSchema,
        other: z.object({ id: short, version: z.number().int() }).optional(),
        verified: z.boolean().optional(),
        mergedId: short,
      })
      .parse(req.body);
    const id = req.params.id;
    const result = await prisma.$transaction(async (tx) => {
      const repo = tx.whatsappExpenseDraft;
      const status = action === "confirm" ? "CONFIRMED" : action === "reject" ? "REJECTED" : "OPEN";
      await claim(repo, id, version, { status, form, reviewedBy: req.user.id });
      const draft = await repo.findUnique({ where: { id } });
      if (action === "merge") {
        check(other && other.id !== id, "Pilih pesan lain.");
        await claim(repo, other.id, other.version, { status: "MERGED", reviewedBy: req.user.id });
        const extra = await repo.findUnique({ where: { id: other.id } });
        const sources = [...draft.sources, ...extra.sources.map((source) => ({ ...source, mergedId: extra.id }))];
        check(sources.length <= 30, "Terlalu banyak pesan dalam satu draft.");
        const merged = intake.mergeForms(form, extra.form);
        if (!draft.sources.some((s) => s.proofs.length) && extra.sources.some((s) => s.proofs.length))
          merged.expenseDate = extra.form.expenseDate;
        await repo.update({ where: { id }, data: { sources, form: merged } });
      }
      if (action === "detach") {
        check(mergedId && draft.sources.some((s) => s.mergedId === mergedId), "Lampiran tidak ditemukan.");
        const restored = await repo.updateMany({
          where: { id: mergedId, status: "MERGED" },
          data: { status: "OPEN", version: { increment: 1 } },
        });
        check(restored.count === 1, stale, 409);
        await repo.update({
          where: { id },
          data: { sources: draft.sources.filter((s) => s.mergedId !== mergedId) },
        });
      }
      if (action === "confirm") {
        check(verified, "Periksa bukti dan nominal terlebih dahulu.");
        await confirm(tx, draft, form, req.user.id, options);
      }
      return repo.findUnique({ where: { id } });
    });
    res.json(result);
  });
  router.use((err, req, res, next) => {
    if (err instanceof z.ZodError)
      return res.status(400).json({ error: "Periksa isian draft dan nominal bulat per mobil." });
    if (err.publicStatus) return res.status(err.publicStatus).json({ error: err.message });
    if (err.code === "P2002")
      return res.status(409).json({ error: "Referensi ganda. Periksa bukti atau muat ulang." });
    console.error("WhatsApp draft", err.code || err.name);
    res.status(500).json({ error: "Draft gagal diproses. Periksa koneksi dan konfigurasi jurnal." });
  });
  return router;
};
