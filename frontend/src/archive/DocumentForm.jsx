import FolderDialog from "./FolderDialog";
import { useEffect, useMemo, useRef, useState } from "react";
import { FiArrowDown, FiArrowUp, FiCamera, FiFileText, FiLink, FiPlus, FiTrash2, FiUploadCloud, FiX } from "react-icons/fi";
import { Button, FormField, Input, Modal, PrimaryButton, SelectField } from "../ui";
import { ProtectedImage } from "../components/ProtectedFile";
import { archiveApi, dayValue, isImageType, isPdfType, sizeLabel, TYPE_OPTIONS, uploadLocalFiles } from "./archiveApi";

const ACCEPT = "image/jpeg,image/png,image/webp,application/pdf";
const MAX_FILE = 15 * 1024 * 1024;
let localSeq = 0;

function LinkPicker({ value, onChange }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [res, setRes] = useState({ customers: [], invoices: [] });
  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    const t = setTimeout(() => archiveApi.lookup(q).then((r) => alive && setRes(r)).catch(() => {}), 220);
    return () => { alive = false; clearTimeout(t); };
  }, [q, open]);
  const label = value.invoice ? `Invoice ${value.invoice.number || "terpilih"}${value.invoice.customerName ? ` · ${value.invoice.customerName}` : ""}` : value.customer ? `Pelanggan ${value.customer.name}` : "";
  if (label) {
    return (
      <div className="arc-link-chip"><FiLink aria-hidden="true" /><span>{label}</span>
        <button type="button" onClick={() => onChange({ customer: null, invoice: null })} aria-label="Hapus tautan"><FiX /></button>
      </div>
    );
  }
  return (
    <div className="arc-picker">
      <Input value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 160)} placeholder="Cari nama pelanggan atau nomor invoice…" aria-label="Tautkan ke pelanggan atau invoice" />
      {open && (res.customers.length > 0 || res.invoices.length > 0) && (
        <div className="arc-picker-menu" role="listbox">
          {res.invoices.length > 0 && <small>Invoice / piutang</small>}
          {res.invoices.map((inv) => <button type="button" key={inv.id} onMouseDown={() => onChange({ invoice: inv, customer: inv.customerId ? { id: inv.customerId, name: inv.customerName } : null })}><b>{inv.number}</b><span>{inv.customerName}</span></button>)}
          {res.customers.length > 0 && <small>Pelanggan</small>}
          {res.customers.map((c) => <button type="button" key={c.id} onMouseDown={() => onChange({ customer: c, invoice: null })}><b>{c.name}</b></button>)}
        </div>
      )}
    </div>
  );
}

function FileThumb({ f }) {
  if (f.file && isImageType(f.mimeType)) return <img src={f.preview} alt="" />;
  if (!f.file && isImageType(f.mimeType)) return <ProtectedImage url={f.url} alt={f.fileName} style={{ width: "100%", height: "100%", objectFit: "cover" }} />;
  return <span className="arc-pdf-thumb"><FiFileText aria-hidden="true" />PDF</span>;
}

/** Create or edit a document. `doc` = existing document (edit) or null (new); `preset` pre-fills links. */
export default function DocumentForm({ open, onClose, onSaved, doc, folders, defaultFolderId, preset, onCreateFolder }) {
  const editing = Boolean(doc?.id);
  const init = useMemo(() => ({
    title: doc?.title || "",
    type: doc?.type || preset?.type || "BERITA_ACARA",
    number: doc?.number || "",
    documentDate: doc?.documentDate ? dayValue(doc.documentDate) : new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10),
    folderId: doc ? (doc.folderId || "") : (defaultFolderId && defaultFolderId !== "none" ? defaultFolderId : ""),
    notes: doc?.notes || "",
    tags: (doc?.tags || []).join(", "),
    link: { customer: doc?.customer || preset?.customer || null, invoice: doc?.invoice || preset?.invoice || null },
    files: (doc?.files || []).map((f) => ({ key: f.storedFileId, storedFileId: f.storedFileId, fileName: f.fileName, mimeType: f.mimeType, size: f.size, url: f.url })),
  }), [doc, preset, defaultFolderId]);
  const [form, setForm] = useState(init);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const camera = useRef(null);
  const picker = useRef(null);
  useEffect(() => () => form.files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview)), [form.files]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const addFiles = (list) => {
    const rejected = [];
    const added = [];
    for (const file of Array.from(list || [])) {
      if (!/^(image\/(jpeg|png|webp)|application\/pdf)$/i.test(file.type)) { rejected.push(`${file.name} (format tidak didukung)`); continue; }
      if (file.size > MAX_FILE && !file.type.startsWith("image/")) { rejected.push(`${file.name} (lebih dari 15 MB)`); continue; }
      added.push({ key: `local-${++localSeq}`, file, fileName: file.name, mimeType: file.type, size: file.size, preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : null });
    }
    setError(rejected.length ? `Dilewati: ${rejected.join(", ")}. Gunakan foto JPG/PNG/WEBP atau PDF.` : "");
    setForm((f) => ({ ...f, files: [...f.files, ...added] }));
  };
  const move = (i, d) => setForm((f) => { const files = [...f.files]; const j = i + d; if (j < 0 || j >= files.length) return f; [files[i], files[j]] = [files[j], files[i]]; return { ...f, files }; });
  const removeFile = (i) => setForm((f) => { const files = [...f.files]; const [gone] = files.splice(i, 1); if (gone?.preview) URL.revokeObjectURL(gone.preview); return { ...f, files }; });

  const save = async (event) => {
    event.preventDefault();
    if (!form.title.trim()) return setError("Judul dokumen wajib diisi");
    if (!form.files.length) return setError("Tambahkan minimal satu foto atau PDF");
    setBusy(true); setError(""); setProgress(0);
    try {
      const local = form.files.filter((f) => f.file);
      const uploaded = local.length ? await uploadLocalFiles(local.map((f) => f.file), setProgress) : [];
      let u = 0;
      const files = form.files.map((f) => (f.file ? uploaded[u++].storedFileId : f.storedFileId));
      const body = {
        title: form.title.trim(), type: form.type, number: form.number.trim() || null, documentDate: form.documentDate || null,
        folderId: form.folderId || null, notes: form.notes.trim() || null,
        tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 12),
        customerId: form.link.customer?.id || null, invoiceId: form.link.invoice?.id || null, files,
      };
      const saved = editing ? await archiveApi.update(doc.id, body) : await archiveApi.create(body);
      onSaved?.(saved);
    } catch (e) {
      setError(e.message || "Gagal menyimpan dokumen");
    } finally {
      setBusy(false);
    }
  };

  const [creatingFolder, setCreatingFolder] = useState(false);
  const saveFolder = async name => {
    const folder = await onCreateFolder(name);
    set("folderId", folder.id);
  };

  return (
    <>
    <Modal open={open} onClose={busy ? undefined : onClose} dismissible={!busy && !creatingFolder} size="lg" title={editing ? "Ubah dokumen" : "Unggah dokumen"}
      description="Foto atau PDF disimpan di penyimpanan cloud perusahaan dan bisa dicari kapan saja."
      footer={<><Button onClick={onClose} disabled={busy}>Batal</Button><PrimaryButton type="submit" form="arc-doc-form" loading={busy}>{busy && progress < 100 ? `Mengunggah ${progress}%` : "Simpan"}</PrimaryButton></>}>
      <form id="arc-doc-form" className="arc-form" onSubmit={save}>
        <section className="arc-files">
          <div className="arc-file-actions">
            <button type="button" className="arc-add" onClick={() => camera.current?.click()}><FiCamera aria-hidden="true" /><span><b>Ambil foto</b><small>Kamera HP</small></span></button>
            <button type="button" className="arc-add" onClick={() => picker.current?.click()}><FiUploadCloud aria-hidden="true" /><span><b>Pilih file</b><small>Foto / PDF, bisa banyak</small></span></button>
            <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
            <input ref={picker} type="file" accept={ACCEPT} multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
          </div>
          {form.files.length > 0 && (
            <ol className="arc-file-list">
              {form.files.map((f, i) => (
                <li key={f.key}>
                  <span className="arc-thumb"><FileThumb f={f} /></span>
                  <span className="arc-file-meta"><b>{i + 1}. {f.fileName}</b><small>{isPdfType(f.mimeType) ? "PDF" : "Foto"} · {sizeLabel(f.size)}{f.file ? " · baru" : ""}</small></span>
                  <span className="arc-file-tools">
                    <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Naikkan"><FiArrowUp /></button>
                    <button type="button" onClick={() => move(i, 1)} disabled={i === form.files.length - 1} aria-label="Turunkan"><FiArrowDown /></button>
                    <button type="button" className="is-danger" onClick={() => removeFile(i)} aria-label={`Hapus ${f.fileName}`}><FiTrash2 /></button>
                  </span>
                </li>
              ))}
            </ol>
          )}
          {form.files.length > 1 && <p className="arc-hint">Urutan ini menjadi urutan halaman saat dijadikan PDF.</p>}
        </section>

        <div className="arc-grid">
          <FormField label="Judul dokumen" required className="arc-span-2">{(id) => <Input id={id} value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="mis. Berita Acara Bongkar PT MAL 12 Des" maxLength={160} autoFocus={!editing} />}</FormField>
          <FormField label="Jenis">{(id) => <SelectField id={id} value={form.type} onChange={(e) => set("type", e.target.value)}>{TYPE_OPTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</SelectField>}</FormField>
          <FormField label="Tanggal dokumen">{(id) => <Input id={id} type="date" value={form.documentDate} onChange={(e) => set("documentDate", e.target.value)} />}</FormField>
          <FormField label="Nomor surat / referensi">{(id) => <Input id={id} value={form.number} onChange={(e) => set("number", e.target.value)} placeholder="mis. BA/MAL/XII/045" maxLength={80} />}</FormField>
          <FormField label="Folder">{(id) => (
            <span className="arc-folder-select">
              <SelectField id={id} value={form.folderId} onChange={(e) => set("folderId", e.target.value)}>
                <option value="">Tanpa folder</option>
                {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </SelectField>
              {onCreateFolder && <Button type="button" icon={<FiPlus />} onClick={() => setCreatingFolder(true)} aria-label="Folder baru">Baru</Button>}
            </span>
          )}</FormField>
          <FormField label="Tautkan ke pelanggan / invoice piutang" hint="Dokumen akan muncul juga di rincian invoice tersebut." className="arc-span-2">{() => <LinkPicker value={form.link} onChange={(link) => set("link", link)} />}</FormField>
          <FormField label="Keterangan" className="arc-span-2">{(id) => <textarea id={id} className="ui-textarea" rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Catatan singkat (opsional)" maxLength={2000} />}</FormField>
          <FormField label="Label" hint="Pisahkan dengan koma, mis. pupuk, aek nabara" className="arc-span-2">{(id) => <Input id={id} value={form.tags} onChange={(e) => set("tags", e.target.value)} />}</FormField>
        </div>
        {error && <p className="arc-error" role="alert">{error}</p>}
      </form>
    </Modal>
    {creatingFolder && <FolderDialog onClose={() => setCreatingFolder(false)} onSave={saveFolder} />}
    </>
  );
}
