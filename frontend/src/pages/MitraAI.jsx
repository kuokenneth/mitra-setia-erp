import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { LuSparkles } from "react-icons/lu";
import { FiCheck, FiEdit2, FiMenu, FiMessageSquare, FiPlus, FiSearch, FiSettings, FiTrash2, FiX } from "react-icons/fi";
import MitraChat from "../mitra/MitraChat";
import useMitraChat from "../mitra/useMitraChat";
import { useMitra } from "../mitra/mitraContext";
import { mitraApi } from "../mitra/mitraApi";
import { timeAgo } from "../mitra/format";
import { confirmDialog } from "../ui/dialogService";
import "../mitra/mitra.css";

function History({ activeId, onSelect, onNew, onClose }) {
  const { listVersion, refreshList, setConversationId } = useMitra();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    mitraApi.list().then((d) => alive && setItems(d.items)).catch((e) => alive && setError(e.message)).finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [listVersion]);

  const shown = useMemo(() => items.filter((c) => c.title.toLowerCase().includes(q.trim().toLowerCase())), [items, q]);
  const rename = async (id, title) => {
    setEditing(null);
    if (!title.trim()) return;
    try { await mitraApi.rename(id, title); refreshList(); } catch (e) { setError(e.message); }
  };
  const remove = async (c) => {
    if (!(await confirmDialog({ title: "Hapus percakapan?", message: `"${c.title}" akan dihapus permanen. Data ERP tidak terpengaruh.`, confirmLabel: "Hapus", destructive: true }))) return;
    try { await mitraApi.remove(c.id); if (c.id === activeId) setConversationId(null); refreshList(); } catch (e) { setError(e.message); }
  };

  return (
    <aside className="mitra-history" aria-label="Riwayat percakapan">
      <div className="mitra-history-head">
        <button type="button" className="mitra-new" onClick={onNew}><FiPlus aria-hidden="true" /> Percakapan baru</button>
        {onClose && <button type="button" className="mitra-icon" onClick={onClose} aria-label="Tutup riwayat"><FiX /></button>}
      </div>
      <label className="mitra-history-search"><FiSearch aria-hidden="true" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari percakapan" aria-label="Cari percakapan" /></label>
      {error && <p className="mitra-warn">{error}</p>}
      <ul>
        {loading && <li className="mitra-history-empty">Memuat…</li>}
        {!loading && !shown.length && <li className="mitra-history-empty">{q ? "Tidak ada yang cocok." : "Belum ada percakapan."}</li>}
        {shown.map((c) => (
          <li key={c.id} className={c.id === activeId ? "is-active" : undefined}>
            {editing === c.id ? (
              <form className="mitra-rename" onSubmit={(e) => { e.preventDefault(); rename(c.id, e.currentTarget.elements.title.value); }}>
                <input name="title" defaultValue={c.title} maxLength={60} autoFocus aria-label="Judul percakapan" onKeyDown={(e) => e.key === "Escape" && setEditing(null)} />
                <button type="submit" className="mitra-icon" aria-label="Simpan judul"><FiCheck /></button>
              </form>
            ) : (
              <>
                <button type="button" className="mitra-history-item" onClick={() => onSelect(c.id)}>
                  <FiMessageSquare aria-hidden="true" /><span><strong>{c.title}</strong><small>{timeAgo(c.updatedAt)}</small></span>
                </button>
                <span className="mitra-history-tools">
                  <button type="button" className="mitra-icon" onClick={() => setEditing(c.id)} aria-label={`Ganti nama ${c.title}`}><FiEdit2 /></button>
                  <button type="button" className="mitra-icon is-danger" onClick={() => remove(c)} aria-label={`Hapus ${c.title}`}><FiTrash2 /></button>
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
    </aside>
  );
}

export default function MitraAI() {
  const { access, conversationId, setConversationId } = useMitra();
  const chat = useMitraChat();
  const [drawer, setDrawer] = useState(false);

  if (access.loading) return <div className="mitra-page"><p className="mitra-loading">Memuat Mitra AI…</p></div>;
  if (!access.allowed) {
    return (
      <div className="mitra-page is-locked">
        <div className="mitra-locked"><LuSparkles aria-hidden="true" /><h1>Mitra AI belum tersedia untuk akun Anda</h1><p>{access.enabled === false ? "Mitra AI sedang dinonaktifkan oleh pemilik." : "Saat ini Mitra AI hanya aktif untuk peran yang diizinkan pemilik."}</p></div>
      </div>
    );
  }
  const select = (id) => { setConversationId(id); setDrawer(false); };
  const startNew = () => { chat.reset(); setDrawer(false); };
  const header = (
    <header className="mitra-page-head">
      <button type="button" className="mitra-icon mitra-history-toggle" onClick={() => setDrawer(true)} aria-label="Riwayat percakapan"><FiMenu /></button>
      <span className="mitra-avatar" aria-hidden="true"><LuSparkles /></span>
      <div className="mitra-page-title"><h1>{chat.title || "Mitra AI"}</h1><small>Asisten data ERP · hanya baca</small></div>
      <button type="button" className="mitra-icon mitra-new-mobile" onClick={startNew} aria-label="Percakapan baru"><FiPlus /></button>
      {access.canManage && <Link to="/mitra-ai/settings" className="mitra-icon" aria-label="Pengaturan Mitra AI" title="Pengaturan Mitra AI"><FiSettings /></Link>}
    </header>
  );
  return (
    <div className="mitra-page">
      <div className="mitra-layout">
        <History activeId={conversationId} onSelect={select} onNew={startNew} />
        {drawer && (
          <div className="mitra-drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setDrawer(false)}>
            <History activeId={conversationId} onSelect={select} onNew={startNew} onClose={() => setDrawer(false)} />
          </div>
        )}
        <MitraChat chat={chat} header={header} />
      </div>
    </div>
  );
}
