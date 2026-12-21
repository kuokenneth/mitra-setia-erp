// Arsip Dokumen: access rules, create/search/edit, linking to piutang,
// soft delete + restore, PDF building and email sending (no DB, no network).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const express = require("express");
const { createFakePrisma } = require("./helpers/fakePrisma");

process.env.JWT_SECRET = "test-secret";
process.env.RESEND_API_KEY = "re_test";
process.env.EMAIL_FROM = "ERP <erp@mitrasetia.test>";

const users = [
  { id: "u-owner", name: "Pak Owner", email: "o@x", role: "OWNER", isActive: true, status: "ACTIVE" },
  { id: "u-admin", name: "Admin Kantor", email: "a@x", role: "ADMIN", isActive: true, status: "ACTIVE" },
  { id: "u-staff", name: "Staf", email: "s@x", role: "STAFF", isActive: true, status: "ACTIVE" },
  { id: "u-driver", name: "Supir", email: "d@x", role: "DRIVER", isActive: true, status: "ACTIVE" },
];
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);
const PDF = Buffer.from("%PDF-1.4 original surat jalan");
const db = createFakePrisma({
  user: users,
  customer: [{ id: "cust-mal", name: "PT MAL" }, { id: "cust-sgr", name: "PT Sinar Gemilang" }],
  invoice: [{ id: "inv-1", number: "INV-2612-0007", customerName: "PT MAL", customerId: "cust-mal", issuedAt: new Date("2026-12-10") }],
  storedFile: [
    { id: "file-photo-1", fileName: "BA-hal1.jpg", mimeType: "image/jpeg", size: 12, storageProvider: "DATABASE", data: JPEG },
    { id: "file-photo-2", fileName: "BA-hal2.jpg", mimeType: "image/jpeg", size: 12, storageProvider: "DATABASE", data: JPEG },
    { id: "file-pdf-1", fileName: "surat-jalan.pdf", mimeType: "application/pdf", size: PDF.length, storageProvider: "DATABASE", data: PDF },
  ],
  archiveFolder: [], archiveDocument: [], archiveDocumentFile: [], archiveDocumentEmail: [],
}, {
  relations: {
    archiveDocument: {
      folder: { model: "archiveFolder", fk: "folderId" },
      customer: { model: "customer", fk: "customerId" },
      invoice: { model: "invoice", fk: "invoiceId" },
      createdBy: { model: "user", fk: "createdById" },
      files: { model: "archiveDocumentFile", fk: "documentId", many: true },
      emails: { model: "archiveDocumentEmail", fk: "documentId", many: true },
    },
  },
});
require.cache[path.resolve(__dirname, "../src/prisma.js")] = { id: "prisma", filename: "prisma", loaded: true, exports: { prisma: db } };
// Test files live in the database table; cloud storage (R2) is not touched.
require.cache[path.resolve(__dirname, "../src/services/r2Storage.js")] = { id: "r2", filename: "r2", loaded: true, exports: { getObject: async () => { throw new Error("R2 not used in tests"); }, isR2Configured: () => false } };

// PDF rendering runs Chromium in production; here we capture the HTML instead.
const A = require("../src/services/documentArchive");
const rendered = [];
const realBuild = A.buildDocumentPdf;
A.buildDocumentPdf = (doc, opts = {}) => realBuild(doc, { ...opts, render: async (html) => { rendered.push(html); return Buffer.from("%PDF-1.7 rendered"); } });
const router = require("../src/routes/archive");

const emails = [];
const realFetch = global.fetch;
global.fetch = async (url, init) => {
  if (String(url).startsWith("https://api.resend.com/")) { emails.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: "email_123" }), { status: 200 }); }
  return realFetch(url, init);
};

let base;
const app = express();
app.use(express.json({ limit: "2mb" }));
app.use("/archive", router);
const server = http.createServer(app);
test.before(() => new Promise((r) => server.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
test.after(() => { server.close(); global.fetch = realFetch; A.buildDocumentPdf = realBuild; });

const token = (id) => jwt.sign({ id }, process.env.JWT_SECRET);
async function api(method, url, userId, body) {
  const res = await realFetch(`${base}${url}`, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token(userId)}` }, body: body ? JSON.stringify(body) : undefined });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null; try { json = JSON.parse(buf.toString()); } catch { /* binary */ }
  return { status: res.status, json, buf, headers: res.headers };
}

let docId;
let folderId;

test("staff can access documents but cannot manage folders", async () => {
  assert.equal((await api("GET", "/archive/folders", "u-owner")).status, 200);
  assert.equal((await api("GET", "/archive/folders", "u-admin")).status, 200);
  assert.equal((await api("GET", "/archive/folders", "u-staff")).status, 200);
  assert.equal((await api("GET", "/archive/documents", "u-staff")).status, 200);
  for (const [method,path] of [["POST","folders"],["PATCH","folders/f"],["DELETE","folders/f"],["POST","documents/d/restore"]]) {
    assert.equal((await api(method, "/archive/" + path, "u-staff")).status, 403);
  }
  assert.equal((await api("GET", "/archive/documents", "u-driver")).status, 403);
});

test("folders: create, unique names (case-insensitive), rename", async () => {
  const f = await api("POST", "/archive/folders", "u-admin", { name: "Berita Acara 2026" });
  assert.equal(f.status, 201);
  folderId = f.json.id;
  assert.equal((await api("POST", "/archive/folders", "u-admin", { name: "berita acara 2026" })).status, 409);
  assert.equal((await api("POST", "/archive/folders", "u-admin", { name: "  " })).status, 400);
  await api("POST", "/archive/folders", "u-owner", { name: "Kontrak" });
  const renamed = await api("PATCH", `/archive/folders/${folderId}`, "u-admin", { name: "Berita Acara Bongkar 2026" });
  assert.equal(renamed.json.name, "Berita Acara Bongkar 2026");
});

test("create a document from uploaded photos; linking an invoice also links its customer", async () => {
  const bad = await api("POST", "/archive/documents", "u-admin", { title: "BA tanpa file", files: [] });
  assert.equal(bad.status, 400);
  const missing = await api("POST", "/archive/documents", "u-admin", { title: "x", files: [{ url: "/api/uploads/does-not-exist" }] });
  assert.match(missing.json.error, /belum terunggah/);

  const res = await api("POST", "/archive/documents", "u-admin", {
    title: "Berita Acara Bongkar Pupuk", type: "BERITA_ACARA", number: "BA/MAL/XII/045", documentDate: "2026-12-12",
    notes: "Bongkar 40 ton di gudang Aek Nabara", tags: ["Pupuk", "MAL"], folderId, invoiceId: "inv-1",
    files: [{ url: "/api/uploads/file-photo-1" }, { url: "/api/uploads/file-photo-2" }],
  });
  assert.equal(res.status, 201);
  docId = res.json.id;
  assert.equal((await api("GET", "/archive/documents/" + docId, "u-staff")).status, 200);
  assert.equal(res.json.customer.name, "PT MAL", "customer taken from the invoice");
  assert.equal(res.json.invoice.number, "INV-2612-0007");
  assert.deepEqual(res.json.files.map((f) => f.fileName), ["BA-hal1.jpg", "BA-hal2.jpg"]);
  assert.equal(res.json.files[0].url, "/api/uploads/file-photo-1");
  assert.deepEqual(res.json.tags, ["pupuk", "mal"]);
  assert.equal(res.json.createdBy.name, "Admin Kantor");

  await api("POST", "/archive/documents", "u-owner", { title: "Surat Jalan SJ-88", type: "SURAT_JALAN", customerId: "cust-sgr", files: ["file-pdf-1"] });
});

test("search finds documents by title, number, customer, invoice, file name and tag; filters by folder/type/invoice", async () => {
  const find = async (qs) => (await api("GET", `/archive/documents?${qs}`, "u-admin")).json;
  assert.equal((await find("q=bongkar")).total, 1);
  assert.equal((await find("q=BA%2FMAL")).total, 1, "by document number");
  assert.equal((await find("q=sinar")).items[0].title, "Surat Jalan SJ-88", "by customer name");
  assert.equal((await find("q=INV-2612")).total, 1, "by invoice number");
  assert.equal((await find("q=hal2")).total, 1, "by file name");
  assert.equal((await find("q=pupuk")).total, 1, "by tag");
  assert.equal((await find("q=tidak-ada")).total, 0);
  assert.equal((await find(`folderId=${folderId}`)).total, 1);
  assert.equal((await find("folderId=none")).total, 1);
  assert.equal((await find("type=SURAT_JALAN")).total, 1);
  assert.equal((await find("invoiceId=inv-1")).items[0].id, docId, "linked documents appear on the invoice");
  assert.equal((await find("from=2026-12-12&to=2026-12-12")).total, 1, "date range is inclusive");
  const folders = (await api("GET", "/archive/folders", "u-admin")).json;
  assert.equal(folders.total, 2);
  assert.equal(folders.folders.find((f) => f.id === folderId).count, 1);
  assert.equal(folders.emailConfigured, true);
});

test("edit details and reorder/remove files", async () => {
  const res = await api("PATCH", `/archive/documents/${docId}`, "u-admin", { notes: "Sudah ditandatangani", files: ["file-photo-2", "file-photo-1"] });
  assert.equal(res.status, 200);
  assert.equal(res.json.notes, "Sudah ditandatangani");
  assert.equal(res.json.title, "Berita Acara Bongkar Pupuk", "untouched fields are kept");
  assert.deepEqual(res.json.files.map((f) => f.storedFileId), ["file-photo-2", "file-photo-1"]);
  assert.equal(res.json.documentDate.slice(0, 10), "2026-12-11", "stored as Jakarta midnight (UTC)");
  const empty = await api("PATCH", `/archive/documents/${docId}`, "u-admin", { files: [] });
  assert.equal(empty.status, 400, "a document always keeps at least one file");
});

test("PDF: photos are combined (one per page); a single-PDF document returns the original", async () => {
  rendered.length = 0;
  const res = await api("GET", `/archive/documents/${docId}/pdf?info=1`, "u-admin");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/pdf");
  assert.match(res.headers.get("content-disposition"), /attachment; filename="Berita-Acara-Bongkar-Pupuk-BAMALXII045\.pdf"/);
  assert.equal((rendered[0].match(/<img /g) || []).length, 2);
  assert.match(rendered[0], /BA\/MAL\/XII\/045/);
  assert.match(rendered[0], /PT MAL/);
  rendered.length = 0;
  await api("GET", `/archive/documents/${docId}/pdf`, "u-admin");
  assert.ok(!rendered[0].includes("CV. MITRA SETIA"), "clean PDF without the info block by default");

  const sj = (await api("GET", "/archive/documents?q=SJ-88", "u-admin")).json.items[0];
  const original = await api("GET", `/archive/documents/${sj.id}/pdf`, "u-admin");
  assert.equal(original.buf.toString(), PDF.toString());
});

test("email: validates recipients, attaches the PDF, records history", async () => {
  assert.equal((await api("POST", `/archive/documents/${docId}/email`, "u-admin", { to: "bukan-email" })).status, 400);
  assert.equal((await api("POST", `/archive/documents/${docId}/email`, "u-admin", { to: "" })).status, 400);
  const res = await api("POST", `/archive/documents/${docId}/email`, "u-admin", { to: "finance@ptmal.co.id, ap@ptmal.co.id", cc: "owner@mitrasetia.id", message: "Berikut berita acara bongkar untuk INV-2612-0007." });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const sent = emails.at(-1);
  assert.deepEqual(sent.to, ["finance@ptmal.co.id", "ap@ptmal.co.id"]);
  assert.deepEqual(sent.cc, ["owner@mitrasetia.id"]);
  assert.equal(sent.attachments.length, 1);
  assert.equal(sent.attachments[0].content_type, "application/pdf");
  assert.equal(Buffer.from(sent.attachments[0].content, "base64").toString(), "%PDF-1.7 rendered");
  assert.match(sent.subject, /Berita Acara Bongkar Pupuk - BA\/MAL\/XII\/045/);
  assert.match(sent.text, /Admin Kantor/);
  const doc = (await api("GET", `/archive/documents/${docId}`, "u-admin")).json;
  assert.equal(doc.emails.length, 1);
  assert.deepEqual(doc.emails[0].recipients, ["finance@ptmal.co.id", "ap@ptmal.co.id", "owner@mitrasetia.id"]);
});

test("document deletion is soft, and restorable; deleting a folder keeps its documents", async () => {
  assert.equal((await api("DELETE", `/archive/documents/${docId}`, "u-admin")).status, 403);
  assert.equal((await api("DELETE", `/archive/documents/${docId}`, "u-owner")).status, 200);
  assert.equal((await api("GET", "/archive/documents?q=bongkar", "u-owner")).json.total, 0);
  assert.equal((await api("GET", "/archive/documents?trash=1", "u-admin")).status, 403, "only the owner sees the trash");
  assert.equal((await api("GET", "/archive/documents?trash=1", "u-owner")).json.total, 1);
  assert.ok(db.tables.storedFile.some((f) => f.id === "file-photo-1"), "files are never destroyed");
  assert.equal((await api("POST", `/archive/documents/${docId}/restore`, "u-owner")).status, 200);
  assert.equal((await api("GET", "/archive/documents?q=bongkar", "u-owner")).json.total, 1);

  assert.equal((await api("DELETE", `/archive/folders/${folderId}`, "u-admin")).status, 403);
  assert.equal((await api("DELETE", `/archive/folders/${folderId}`, "u-owner")).status, 200);
  const doc = (await api("GET", `/archive/documents/${docId}`, "u-owner")).json;
  assert.equal(doc.folderId, null, "document moved to 'Tanpa folder', not deleted");
});

test("lookup lists customers and invoices for linking", async () => {
  const r = await api("GET", "/archive/lookup?q=mal", "u-admin");
  assert.deepEqual(r.json.customers.map((c) => c.name), ["PT MAL"]);
  assert.equal(r.json.invoices[0].number, "INV-2612-0007");
});

test("staff can create, edit, email and trash documents while restore stays owner-only", async () => {
  const created = await api("POST", "/archive/documents", "u-staff", {
    title: "Surat jalan", files: [{ url: "/api/uploads/file-photo-1" }],
  });
  assert.equal(created.status, 201);
  const path = "/archive/documents/" + created.json.id;
  assert.equal((await api("PATCH", path, "u-staff", { title: "Surat jalan baru" })).status, 200);
  assert.equal((await api("POST", path + "/email", "u-staff", { to: "finance@example.com" })).status, 200);
  assert.match(emails.at(-1).text, /Staf/);
  assert.equal((await api("DELETE", path, "u-staff")).status, 200);
  assert.equal((await api("GET", path, "u-staff")).status, 404);
  assert.equal((await api("POST", path + "/restore", "u-staff")).status, 403);
  assert.equal((await api("POST", path + "/restore", "u-owner")).status, 200);
});
