import FolderDialog from "../archive/FolderDialog";
import { confirmDialog } from "../ui/dialogService";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { FiArchive, FiEdit2, FiFileText, FiFolder, FiFolderPlus, FiInbox, FiLink, FiMail, FiPaperclip, FiTrash2, FiUploadCloud, FiX } from "react-icons/fi";
import { Button, EmptyState, LoadingSkeleton, Page, PageHeader, Pagination, PrimaryButton, SearchInput, SelectField, StatCard, useToasts } from "../ui";
import ArchiveThumb from "../archive/ArchiveThumb";
import { useAuth } from "../AuthContext";
import DocumentForm from "../archive/DocumentForm";
import DocumentDetail from "../archive/DocumentDetail";
import { archiveApi, dateLabel, isImageType, TYPE_OPTIONS, typeLabel } from "../archive/archiveApi";
import "../archive/archive.css";

function DocCard({ doc, onOpen }) {
  const cover = doc.files.find((f) => isImageType(f.mimeType));
  return (
    <button type="button" className="arc-card" onClick={() => onOpen(doc)}>
      <span className="arc-card-cover">
        {cover ? <ArchiveThumb url={cover.url} /> : <span className="arc-card-pdf"><FiFileText aria-hidden="true" /><small>PDF</small></span>}
        <span className="arc-card-count"><FiPaperclip aria-hidden="true" />{doc.files.length}</span>
      </span>
      <span className="arc-card-body">
        <span className={`arc-type is-${doc.type.toLowerCase()}`}>{typeLabel(doc.type)}</span>
        <strong>{doc.title}</strong>
        <small>{[doc.number, dateLabel(doc.documentDate)].filter(Boolean).join(" · ") || "Tanpa nomor"}</small>
        {(doc.customer || doc.invoice) && <small className="arc-card-link"><FiLink aria-hidden="true" />{doc.invoice ? `${doc.invoice.number} · ` : ""}{doc.customer?.name || doc.invoice?.customerName}</small>}
        {doc.emails?.length > 0 && <small className="arc-card-sent"><FiMail aria-hidden="true" />Terkirim {dateLabel(doc.emails[0].createdAt)}</small>}
      </span>
    </button>
  );
}

export default function DocumentArchive() {
  const { user } = useAuth();
  const manageFolders = ["ADMIN", "OWNER"].includes(user?.role);
  const canEdit = manageFolders || user?.role === "STAFF";
  const isOwner = user?.role === "OWNER";
  const [params, setParams] = useSearchParams();
  const folderId = params.get("folder") || "";
  const trash = params.get("trash") === "1";
  const invoiceId = params.get("invoiceId") || "";
  const [q, setQ] = useState(params.get("q") || "");
  const [type, setType] = useState("");
  const [page, setPage] = useState(1);
  const [meta, setMeta] = useState(null);
  const [list, setList] = useState(null);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState(null);
  const [form, setForm] = useState(null); // { doc } | { preset }
  const [version, setVersion] = useState(0);
  const { push, node } = useToasts();

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => { archiveApi.folders().then(setMeta).catch((e) => setError(e.message)); }, [version]);
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      archiveApi.list({ q: q.trim(), type, page, folderId, invoiceId, trash: trash ? "1" : "" })
        .then((d) => alive && setList(d)).catch((e) => alive && setError(e.message));
    }, q ? 250 : 0);
    return () => { alive = false; clearTimeout(t); };
  }, [q, type, page, folderId, invoiceId, trash, version]);

  // Deep links: ?doc=<id> opens a document, ?new=1&invoiceId=… starts an upload linked to that invoice.
  useEffect(() => {
    const docParam = params.get("doc");
    if (docParam) archiveApi.get(docParam).then(setDetail).catch((e) => setError(e.message));
    if (canEdit && params.get("new") === "1") {
      const preset = {};
      if (invoiceId) preset.invoice = { id: invoiceId, number: params.get("invoiceNo") || "", customerName: params.get("customer") || "" };
      setForm({ preset });
    }
    if (docParam || params.get("new")) { const next = new URLSearchParams(params); next.delete("doc"); next.delete("new"); setParams(next, { replace: true }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const go = (patch) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) { if (v) next.set(k, v); else next.delete(k); }
    setParams(next);
    setPage(1);
  };
  const folders = useMemo(() => meta?.folders || [], [meta]);
  const createFolder = async (name) => { const f = await archiveApi.createFolder(name); reload(); return f; };
  const [folderEditor, setFolderEditor] = useState(null);
  const saveFolder = async name => {
    if (folderEditor.id) {
      await archiveApi.renameFolder(folderEditor.id, name);
      reload();
      push("Nama folder diganti");
    } else {
      const f = await createFolder(name);
      go({ folder: f.id, trash: "" });
      push("Folder dibuat");
    }
  };
  const deleteFolder = async (f) => {
    if (!(await confirmDialog({ title: "Hapus folder?", destructive: true, confirmLabel: "Hapus folder",
      message: `Dokumen di dalam “${f.name}” akan dipindahkan ke “Tanpa folder”.` }))) return;
    try { await archiveApi.deleteFolder(f.id); go({ folder: "" }); reload(); push("Folder dihapus"); } catch (e) { push(e.message, "danger"); }
  };
  const current = trash ? "Sampah" : folderId === "none" ? "Tanpa folder" : folders.find((f) => f.id === folderId)?.name || "Semua dokumen";
  const currentFolder = folders.find((f) => f.id === folderId);

  const nav = [
    { key: "", label: "Semua dokumen", icon: <FiArchive />, count: meta?.total, active: !folderId && !trash, onClick: () => go({ folder: "", trash: "" }) },
    { key: "none", label: "Tanpa folder", icon: <FiInbox />, count: meta?.unfiled, active: folderId === "none" && !trash, onClick: () => go({ folder: "none", trash: "" }) },
    ...(isOwner ? [{ key: "trash", label: "Sampah", icon: <FiTrash2 />, count: meta?.trash, active: trash, onClick: () => go({ folder: "", trash: "1" }) }] : []),
  ];

  return (
    <Page className="arc-page">
      <PageHeader title="Arsip Dokumen" description={canEdit ? "Kelola dokumen, unduh PDF, dan kirim salinan ke klien." : "Cari dan lihat dokumen perusahaan."}
        actions={canEdit && <>
          {manageFolders && <Button icon={<FiFolderPlus />} onClick={() => setFolderEditor({})}>Folder baru</Button>}
          {!trash && <PrimaryButton icon={<FiUploadCloud />} onClick={() => setForm({ preset: invoiceId && list?.items?.[0]?.invoice ? { invoice: list.items[0].invoice } : {} })}>Unggah dokumen</PrimaryButton>}
        </>} />
      {node}
      {folderEditor && <FolderDialog folder={folderEditor.id ? folderEditor : null}
        onClose={() => setFolderEditor(null)} onSave={saveFolder} />}
      {error && <p className="arc-error" role="alert">{error}</p>}
      <nav className="arc-summary" aria-label="Ringkasan arsip">
        {nav.map(n => (
          <StatCard key={n.key} label={n.label} icon={n.icon} value={n.count ?? "—"}
            tone={n.key === "trash" ? "danger" : n.key === "none" ? "info" : "success"}
            aria-pressed={n.active} onClick={n.onClick} />
        ))}
      </nav>
      <div className={folders.length ? "arc-layout" : "arc-full"}>
        {folders.length > 0 && <aside className="arc-nav" aria-label="Folder">
          <strong>Folder</strong>
          <ul>
            {folders.map(f => (
              <li key={f.id}>
                <button type="button" className={!trash && folderId === f.id ? "is-active" : undefined}
                  aria-current={!trash && folderId === f.id ? "page" : undefined}
                  onClick={() => go({ folder: f.id, trash: "" })}>
                  <FiFolder aria-hidden="true" /><span>{f.name}</span><small>{f.count}</small>
                </button>
              </li>
            ))}
          </ul>
        </aside>}
        <section className="arc-main">
          <div className="arc-heading">
            <h2>{current}</h2>
            {list && <small>{list.total} dokumen</small>}
            {invoiceId && <span className="arc-filter-chip"><FiLink aria-hidden="true" />Invoice {list?.items?.[0]?.invoice?.number || "terpilih"}<button type="button" onClick={() => go({ invoiceId: "" })} aria-label="Hapus filter invoice"><FiX /></button></span>}
            {manageFolders && currentFolder && <span className="arc-folder-tools"><Button size="sm" variant="ghost" icon={<FiEdit2 />} onClick={() => setFolderEditor(currentFolder)}>Ganti nama</Button>{isOwner && <Button size="sm" variant="ghost" icon={<FiTrash2 />} onClick={() => deleteFolder(currentFolder)}>Hapus folder</Button>}</span>}
          </div>

          <div className="arc-toolbar">
            <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Cari judul, nomor, pelanggan, invoice, label…" label="Cari dokumen" />
            <SelectField value={type} onChange={(e) => { setType(e.target.value); setPage(1); }} aria-label="Jenis dokumen">
              <option value="">Semua jenis</option>
              {TYPE_OPTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </SelectField>
          </div>
          {!list ? <LoadingSkeleton rows={4} label="Memuat dokumen" /> : !list.items.length ? (
            <EmptyState icon={q || type ? <FiFileText /> : trash ? <FiTrash2 /> : <FiFolder />} title={q || type ? "Tidak ada dokumen yang cocok" : trash ? "Sampah kosong" : "Belum ada dokumen"}
              description={q || type ? "Coba kata kunci lain atau hapus filter jenis." : trash ? "Dokumen yang dihapus akan muncul di sini dan bisa dipulihkan." : !canEdit ? "Belum ada dokumen untuk ditampilkan." : "Pilih “Unggah dokumen” untuk menyimpan foto atau PDF di sini."}
              action={q || type ? <Button onClick={() => { setQ(""); setType(""); setPage(1); }}>Reset pencarian</Button> : null} />
          ) : (
            <>
              <div className="arc-cards">{list.items.map((d) => <DocCard key={d.id} doc={d} onOpen={setDetail} />)}</div>
              {list.pages > 1 && <Pagination page={list.page} pageCount={list.pages} total={list.total} onPage={setPage} label="dokumen" />}
            </>
          )}
        </section>
      </div>

      {detail && !form && (
        <DocumentDetail open doc={detail} onClose={() => setDetail(null)} isOwner={isOwner} canDelete={isOwner || user?.role === "STAFF"} emailConfigured={meta?.emailConfigured} notify={push}
          onEdit={canEdit ? () => setForm({ doc: detail }) : undefined}
          onChanged={async (r) => { if (r.removed || r.restored) setDetail(null); else setDetail(await archiveApi.get(detail.id).catch(() => detail)); reload(); }} />
      )}
      {canEdit && form && (
        <DocumentForm open doc={form.doc || null} preset={form.preset} folders={folders} defaultFolderId={folderId} onCreateFolder={manageFolders ? createFolder : undefined}
          onClose={() => setForm(null)}
          onSaved={(saved) => { setForm(null); setDetail(saved); reload(); push(form.doc ? "Perubahan disimpan" : "Dokumen tersimpan di arsip"); }} />
      )}
    </Page>
  );
}
