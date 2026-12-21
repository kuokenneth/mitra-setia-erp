import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FiArchive, FiPlus } from "react-icons/fi";
import { useAuth } from "../AuthContext";
import { archiveApi, dateLabel, typeLabel } from "./archiveApi";
import "./archive.css";

/** "Dokumen arsip" block shown inside an invoice (piutang) — Owner/Admin only. */
export default function LinkedArchiveDocuments({ invoice }) {
  const { user } = useAuth();
  const allowed = user?.role === "OWNER" || user?.role === "ADMIN";
  const [docs, setDocs] = useState(null);
  useEffect(() => {
    if (!allowed || !invoice?.id) return undefined;
    let alive = true;
    archiveApi.list({ invoiceId: invoice.id }).then((d) => alive && setDocs(d.items)).catch(() => alive && setDocs([]));
    return () => { alive = false; };
  }, [allowed, invoice?.id]);
  if (!allowed || !invoice?.id) return null;
  const addHref = `/documents?${new URLSearchParams({ new: "1", invoiceId: invoice.id, invoiceNo: invoice.number || "", customer: invoice.customerName || "" })}`;
  return (
    <section className="ar-view-section arc-linked">
      <header><div><span>Arsip dokumen</span><h3>{docs == null ? "Memuat…" : docs.length ? `${docs.length} dokumen tersimpan` : "Belum ada berita acara / bukti tersimpan"}</h3></div>
        <Link className="arc-linked-add" to={addHref}><FiPlus aria-hidden="true" />Tambah</Link>
      </header>
      {docs?.length > 0 && (
        <ul>
          {docs.map((d) => (
            <li key={d.id}><Link to={`/documents?doc=${d.id}`}><FiArchive aria-hidden="true" /><span><b>{d.title}</b><small>{[typeLabel(d.type), d.number, dateLabel(d.documentDate)].filter(Boolean).join(" · ")} · {d.files.length} file</small></span></Link></li>
          ))}
        </ul>
      )}
    </section>
  );
}
