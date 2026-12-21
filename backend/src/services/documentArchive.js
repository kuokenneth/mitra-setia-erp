// Arsip Dokumen helpers: read stored files, combine photos into one PDF,
// and email a document to a client through Resend.
const { prisma } = require("../prisma");
const { getObject } = require("./r2Storage");

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const MAX_EMAIL_BYTES = 30 * 1024 * 1024; // Resend allows 40 MB incl. base64 overhead
const TYPES = {
  BERITA_ACARA: "Berita Acara",
  SURAT_JALAN: "Surat Jalan",
  INVOICE: "Invoice / Tagihan",
  BUKTI_BAYAR: "Bukti Bayar",
  FAKTUR_PAJAK: "Faktur Pajak",
  KONTRAK: "Kontrak / Perjanjian",
  SURAT_LEGAL: "Surat Legal / Izin",
  LAINNYA: "Lainnya",
};

const clean = (v) => String(v || "").trim();
const esc = (v) => String(v ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;");
const isImage = (f) => /^image\/(jpeg|png|webp)$/i.test(f.mimeType || "");
const isPdf = (f) => /^application\/pdf$/i.test(f.mimeType || "");
const dateLabel = (d) => (d ? new Date(d).toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "long", year: "numeric" }) : "");
const safeFileName = (s, ext) => `${String(s || "dokumen").normalize("NFKD").replace(/[^\w\s.-]/g, "").trim().replace(/\s+/g, "-").slice(0, 80) || "dokumen"}.${ext}`;

async function streamToBuffer(stream) {
  if (typeof stream?.transformToByteArray === "function") return Buffer.from(await stream.transformToByteArray());
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** Bytes of a StoredFile, whether it lives in R2 or in the database. */
async function readStoredFile(storedFileId, db = prisma) {
  const file = await db.storedFile.findUnique({ where: { id: storedFileId } });
  if (!file) throw new Error("File tidak ditemukan di penyimpanan");
  if (file.storageProvider === "R2" && file.storageKey) {
    const object = await getObject(file.storageKey);
    if (!object.Body) throw new Error("Isi file tidak ditemukan di penyimpanan");
    return streamToBuffer(object.Body);
  }
  if (!file.data) throw new Error("Isi file tidak ditemukan");
  return Buffer.from(file.data);
}

/** Printable HTML: optional info block, then one photo per A4 page (fitted, EXIF-rotated). */
function photosHtml(doc, images, { withInfo }) {
  const info = withInfo ? `
    <section class="info">
      <div class="brand">CV. MITRA SETIA</div>
      <h1>${esc(doc.title)}</h1>
      <table>
        <tr><th>Jenis</th><td>${esc(TYPES[doc.type] || doc.type)}</td></tr>
        ${doc.number ? `<tr><th>Nomor</th><td>${esc(doc.number)}</td></tr>` : ""}
        ${doc.documentDate ? `<tr><th>Tanggal</th><td>${esc(dateLabel(doc.documentDate))}</td></tr>` : ""}
        ${doc.customer?.name ? `<tr><th>Pelanggan</th><td>${esc(doc.customer.name)}</td></tr>` : ""}
        ${doc.invoice?.number ? `<tr><th>Invoice</th><td>${esc(doc.invoice.number)}</td></tr>` : ""}
        ${doc.notes ? `<tr><th>Keterangan</th><td>${esc(doc.notes)}</td></tr>` : ""}
      </table>
    </section>` : "";
  const pages = images.map((img, i) => `
    <section class="photo${withInfo && i === 0 ? " with-info" : ""}">
      ${withInfo && i === 0 ? info : ""}
      <div class="frame"><img src="data:${img.mimeType};base64,${img.data.toString("base64")}" alt="" /></div>
    </section>`).join("");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    @page { size: A4; margin: 10mm; }
    * { box-sizing: border-box; }
    html, body { margin: 0; font-family: Arial, sans-serif; color: #17221b; }
    section.photo { height: 277mm; display: flex; flex-direction: column; page-break-after: always; break-after: page; }
    section.photo:last-child { page-break-after: auto; break-after: auto; }
    .frame { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; }
    .frame img { max-width: 100%; max-height: 100%; object-fit: contain; image-orientation: from-image; }
    .info { margin-bottom: 6mm; padding-bottom: 4mm; border-bottom: 2px solid #107948; }
    .brand { color: #107948; font-size: 9pt; font-weight: 700; letter-spacing: .08em; }
    h1 { margin: 2mm 0 3mm; font-size: 15pt; }
    table { border-collapse: collapse; font-size: 9.5pt; }
    th { text-align: left; color: #59665e; font-weight: 600; padding: 1mm 6mm 1mm 0; vertical-align: top; white-space: nowrap; }
    td { padding: 1mm 0; white-space: pre-line; }
  </style></head><body>${pages || info}</body></html>`;
}

async function renderPdf(html) {
  const puppeteer = require("puppeteer");
  const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox"] });
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setContent(html, { waitUntil: "load", timeout: 60000 });
    return Buffer.from(await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true }));
  } finally {
    await browser.close();
  }
}

/**
 * Build the downloadable PDF for a document.
 * - photos (JPG/PNG/WEBP) are combined into one PDF, one photo per page;
 * - a document that holds a single PDF and no photos returns that PDF as-is.
 * Returns { pdf, fileName, otherPdfs } — otherPdfs are original PDFs that are
 * not merged (sent as separate attachments / listed in the UI).
 */
async function buildDocumentPdf(doc, { withInfo = false, render = renderPdf, read = readStoredFile } = {}) {
  const files = [...(doc.files || [])].sort((a, b) => a.sortOrder - b.sortOrder);
  const images = files.filter(isImage);
  const pdfs = files.filter(isPdf);
  const fileName = safeFileName(doc.number ? `${doc.title} ${doc.number}` : doc.title, "pdf");
  if (!images.length && pdfs.length === 1 && !withInfo) {
    return { pdf: await read(pdfs[0].storedFileId), fileName, otherPdfs: [] };
  }
  if (!images.length && !withInfo) return { pdf: null, fileName, otherPdfs: pdfs };
  const loaded = [];
  for (const f of images) loaded.push({ mimeType: f.mimeType, data: await read(f.storedFileId) });
  return { pdf: await render(photosHtml(doc, loaded, { withInfo })), fileName, otherPdfs: pdfs };
}

function emailConfigured() {
  return Boolean(clean(process.env.RESEND_API_KEY)) && Boolean(clean(process.env.EMAIL_FROM));
}

const EMAIL_RE = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[a-z]{2,}$/i;
function parseRecipients(value) {
  const list = (Array.isArray(value) ? value : String(value || "").split(/[,;\s]+/)).map((v) => clean(v).toLowerCase()).filter(Boolean);
  const unique = [...new Set(list)];
  const invalid = unique.filter((v) => !EMAIL_RE.test(v));
  return { recipients: unique, invalid };
}

/** Send the document to a client. Attachments: combined PDF + original PDFs. */
async function emailDocument(doc, { to, cc = [], subject, message, withInfo = false, sender }, deps = {}) {
  if (!emailConfigured()) throw Object.assign(new Error("Pengiriman email belum dikonfigurasi di server (RESEND_API_KEY / EMAIL_FROM)."), { status: 503 });
  const read = deps.read || readStoredFile;
  const built = await module.exports.buildDocumentPdf(doc, { withInfo, render: deps.render, read });
  const attachments = [];
  if (built.pdf) attachments.push({ filename: built.fileName, content: built.pdf.toString("base64"), content_type: "application/pdf" });
  for (const f of built.otherPdfs) attachments.push({ filename: f.fileName, content: (await read(f.storedFileId)).toString("base64"), content_type: "application/pdf" });
  if (!attachments.length) throw Object.assign(new Error("Dokumen ini belum punya foto atau PDF untuk dikirim."), { status: 400 });
  const bytes = attachments.reduce((s, a) => s + Math.ceil((a.content.length * 3) / 4), 0);
  if (bytes > MAX_EMAIL_BYTES) throw Object.assign(new Error("Lampiran terlalu besar untuk email (maks. sekitar 30 MB). Kirim sebagian file saja."), { status: 400 });
  const text = clean(message) || `Terlampir ${doc.title}${doc.number ? ` (${doc.number})` : ""}.`;
  const payload = {
    from: clean(process.env.EMAIL_FROM),
    ...(clean(process.env.EMAIL_REPLY_TO) ? { reply_to: clean(process.env.EMAIL_REPLY_TO) } : {}),
    to, ...(cc.length ? { cc } : {}),
    subject: clean(subject) || `${doc.title}${doc.number ? ` - ${doc.number}` : ""} - CV. Mitra Setia`,
    text: `${text}\n\nSalam,\n${sender || "CV. Mitra Setia"}\nCV. Mitra Setia`,
    html: `<div style="font-family:Arial,sans-serif;max-width:620px;color:#17221b;line-height:1.6">
      <p style="white-space:pre-line;margin:0 0 16px">${esc(text)}</p>
      <p style="margin:0 0 4px">Salam,</p><p style="margin:0"><b>${esc(sender || "CV. Mitra Setia")}</b><br>CV. Mitra Setia</p>
      <p style="font-size:12px;color:#78857d;margin-top:20px">Lampiran: ${attachments.map((a) => esc(a.filename)).join(", ")}</p></div>`,
    attachments,
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await (deps.fetch || fetch)(RESEND_ENDPOINT, {
      method: "POST", signal: controller.signal,
      headers: { Authorization: `Bearer ${clean(process.env.RESEND_API_KEY)}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await response.text();
    if (!response.ok) throw Object.assign(new Error(`Email gagal dikirim (${response.status}): ${body.slice(0, 200)}`), { status: 502 });
    let id = null;
    try { id = JSON.parse(body).id || null; } catch { /* ignore */ }
    return { id, subject: payload.subject, attachments: attachments.map((a) => a.filename) };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { TYPES, isImage, isPdf, readStoredFile, photosHtml, buildDocumentPdf, emailDocument, emailConfigured, parseRecipients, safeFileName };
