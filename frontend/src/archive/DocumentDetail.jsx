import { useState } from "react";
import { FiDownload, FiEdit2, FiExternalLink, FiFileText, FiMail, FiRotateCcw, FiSend, FiTrash2 } from "react-icons/fi";
import { Badge, Button, FormField, Input, Modal, PrimaryButton } from "../ui";
import { openProtectedFile, ProtectedImage } from "../components/ProtectedFile";
import { archiveApi, dateLabel, fetchDocumentPdf, isImageType, saveBlob, sizeLabel, typeLabel } from "./archiveApi";

export function EmailDialog({ open, onClose, doc, emailConfigured, onSent }) {
  const intro = `Dengan hormat,\n\nBersama email ini kami lampirkan ${doc.title}${doc.number ? ` (${doc.number})` : ""}${doc.invoice ? ` untuk invoice ${doc.invoice.number}` : ""}.\n\nTerima kasih.`;
  const [form, setForm] = useState({ to: "", cc: "", subject: `${doc.title}${doc.number ? ` - ${doc.number}` : ""} - CV. Mitra Setia`, message: intro, withInfo: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const send = async (e) => {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      const r = await archiveApi.email(doc.id, form);
      onSent?.(r);
    } catch (err) {
      setError(err.message || "Gagal mengirim email");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={busy ? undefined : onClose} dismissible={!busy} title="Kirim dokumen lewat email" description="Foto dijadikan satu file PDF dan dilampirkan. File PDF asli ikut dilampirkan."
      footer={<><Button onClick={onClose} disabled={busy}>Batal</Button><PrimaryButton type="submit" form="arc-email-form" icon={<FiSend />} loading={busy} disabled={!emailConfigured}>Kirim</PrimaryButton></>}>
      {!emailConfigured && <p className="arc-error">Pengiriman email belum diaktifkan di server (RESEND_API_KEY / EMAIL_FROM). Sementara itu, gunakan "Unduh PDF" lalu kirim dari email Anda.</p>}
      <form id="arc-email-form" className="arc-form" onSubmit={send}>
        <FormField label="Kepada" required hint="Pisahkan beberapa alamat dengan koma">{(id) => <Input id={id} type="text" inputMode="email" autoComplete="email" value={form.to} onChange={(e) => set("to", e.target.value)} placeholder="finance@pelanggan.co.id" autoFocus />}</FormField>
        <FormField label="CC (opsional)">{(id) => <Input id={id} type="text" inputMode="email" value={form.cc} onChange={(e) => set("cc", e.target.value)} />}</FormField>
        <FormField label="Subjek">{(id) => <Input id={id} value={form.subject} onChange={(e) => set("subject", e.target.value)} maxLength={200} />}</FormField>
        <FormField label="Pesan">{(id) => <textarea id={id} className="ui-textarea" rows={6} value={form.message} onChange={(e) => set("message", e.target.value)} maxLength={4000} />}</FormField>
        <label className="arc-check"><input type="checkbox" checked={form.withInfo} onChange={(e) => set("withInfo", e.target.checked)} /> Tambahkan halaman keterangan (judul, nomor, tanggal, pelanggan) di PDF</label>
        {error && <p className="arc-error" role="alert">{error}</p>}
      </form>
    </Modal>
  );
}

export default function DocumentDetail({ doc, open, onClose, onEdit, onChanged, isOwner, canDelete, emailConfigured, notify }) {
  const [busy, setBusy] = useState("");
  const [withInfo, setWithInfo] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [error, setError] = useState("");
  if (!doc) return null;
  const images = doc.files.filter((f) => isImageType(f.mimeType));
  const pdfs = doc.files.filter((f) => !isImageType(f.mimeType));
  const onlyPdfs = !images.length && pdfs.length > 1;

  const run = async (key, fn) => {
    setBusy(key); setError("");
    try { await fn(); } catch (e) { setError(e.message || "Gagal"); } finally { setBusy(""); }
  };
  const download = () => run("pdf", async () => { const { blob, name } = await fetchDocumentPdf(doc.id, { withInfo }); saveBlob(blob, name); });
  const view = () => run("view", async () => {
    const popup = window.open("", "_blank");
    try {
      const { blob } = await fetchDocumentPdf(doc.id, { withInfo });
      const url = URL.createObjectURL(blob);
      if (popup) popup.location.href = url; else window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { popup?.close(); throw e; }
  });
  const remove = () => run("delete", async () => {
    if (!window.confirm(`Hapus "${doc.title}"? Dokumen pindah ke Sampah dan masih bisa dipulihkan.`)) return;
    await archiveApi.remove(doc.id);
    notify?.("Dokumen dipindahkan ke Sampah");
    onChanged?.({ removed: true });
  });
  const restore = () => run("restore", async () => { await archiveApi.restore(doc.id); notify?.("Dokumen dipulihkan"); onChanged?.({ restored: true }); });

  return (
    <>
      <Modal open={open} onClose={onClose} size="lg" title={doc.title}
        description={[typeLabel(doc.type), doc.number, dateLabel(doc.documentDate)].filter(Boolean).join(" · ")}
        footer={doc.deletedAt ? (
          <>{isOwner && <PrimaryButton icon={<FiRotateCcw />} loading={busy === "restore"} onClick={restore}>Pulihkan</PrimaryButton>}<Button onClick={onClose}>Tutup</Button></>
        ) : (
          <>
            {canDelete && <Button variant="danger" icon={<FiTrash2 />} loading={busy === "delete"} onClick={remove} className="arc-foot-left">Hapus</Button>}
            {onEdit && <Button icon={<FiEdit2 />} onClick={onEdit}>Ubah</Button>}
            {onEdit && <Button icon={<FiMail />} onClick={() => setEmailOpen(true)}>Kirim Email</Button>}
            {onEdit && !onlyPdfs && <PrimaryButton icon={<FiDownload />} loading={busy === "pdf"} onClick={download}>Unduh PDF</PrimaryButton>}
          </>
        )}>
        <div className="arc-detail">
          {doc.deletedAt && <p className="arc-error">Dokumen ini ada di Sampah.</p>}
          <dl className="arc-facts">
            {doc.customer && <div><dt>Pelanggan</dt><dd>{doc.customer.name}</dd></div>}
            {doc.invoice && <div><dt>Invoice</dt><dd>{doc.invoice.number}</dd></div>}
            {doc.folder && <div><dt>Folder</dt><dd>{doc.folder.name}</dd></div>}
            <div><dt>Diunggah</dt><dd>{dateLabel(doc.createdAt)}{doc.createdBy ? ` oleh ${doc.createdBy.name}` : ""}</dd></div>
          </dl>
          {doc.notes && <p className="arc-notes">{doc.notes}</p>}
          {doc.tags?.length > 0 && <div className="arc-tags">{doc.tags.map((t) => <Badge key={t}>{t}</Badge>)}</div>}

          {images.length > 0 && (
            <section>
              <header className="arc-section-head"><h3>{images.length} foto</h3>
                {!doc.deletedAt && <span className="arc-pdf-opts"><label className="arc-check"><input type="checkbox" checked={withInfo} onChange={(e) => setWithInfo(e.target.checked)} /> Halaman keterangan</label><Button size="sm" icon={<FiExternalLink />} loading={busy === "view"} onClick={view}>Lihat PDF</Button></span>}
              </header>
              <div className="arc-gallery">{images.map((f, i) => <figure key={f.id}><ProtectedImage url={f.url} alt={f.fileName} style={{ width: "100%", height: "100%", objectFit: "cover" }} /><figcaption>{i + 1}</figcaption></figure>)}</div>
            </section>
          )}
          {pdfs.length > 0 && (
            <section>
              <header className="arc-section-head"><h3>{pdfs.length} file PDF</h3></header>
              <ul className="arc-pdfs">{pdfs.map((f) => <li key={f.id}><button type="button" onClick={() => openProtectedFile(f.url).catch((e) => setError(e.message))}><FiFileText aria-hidden="true" /><span><b>{f.fileName}</b><small>{sizeLabel(f.size)}</small></span><FiExternalLink aria-hidden="true" /></button></li>)}</ul>
            </section>
          )}
          {doc.emails?.length > 0 && (
            <section>
              <header className="arc-section-head"><h3>Riwayat email</h3></header>
              <ul className="arc-email-log">{doc.emails.map((m) => <li key={m.id}><FiMail aria-hidden="true" /><span><b>{m.recipients.join(", ")}</b><small>{dateLabel(m.createdAt)}{m.sentByName ? ` · oleh ${m.sentByName}` : ""}</small></span></li>)}</ul>
            </section>
          )}
          {error && <p className="arc-error" role="alert">{error}</p>}
        </div>
      </Modal>
      {emailOpen && <EmailDialog open onClose={() => setEmailOpen(false)} doc={doc} emailConfigured={emailConfigured} onSent={(r) => { setEmailOpen(false); notify?.(`Email terkirim (${r.attachments.length} lampiran)`); onChanged?.({}); }} />}
    </>
  );
}
