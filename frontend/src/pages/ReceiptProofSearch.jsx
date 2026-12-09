import { useState } from "react";
import { FiSearch } from "react-icons/fi";
import { api } from "../api";
import PageHeader from "../components/PageHeader";
import { ProtectedImage } from "../components/ProtectedFile";
import "./ReceiptProofSearch.css";

const receiptDate = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeZone: "Asia/Jakarta",
});
const previewStyle = { display: "block", width: "100%", height: 240, objectFit: "contain" };

export default function ReceiptProofSearch() {
  const [fileName, setFileName] = useState("");
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function search(query, offset = 0) {
    setBusy(true);
    setError("");
    if (!offset) setResults(null);
    try {
      const { items, hasMore } = await api(`/purchasing/receipts/proof-search?${new URLSearchParams({ q: query, offset })}`);
      setResults(current => ({ query, items: offset ? [...current.items, ...items] : items, hasMore }));
    } catch (err) {
      setError(err.message || "Foto bukti gagal dicari.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="receipt-proof-search">
      <PageHeader title="Cari Foto Bukti" />
      <form className="receipt-proof-form" onSubmit={event => {
        event.preventDefault();
        const query = fileName.trim();
        if (query && !busy) search(query);
      }}>
        <label htmlFor="receipt-proof-name">
          Nama file bukti penerimaan
          <input id="receipt-proof-name" type="search" value={fileName} onChange={event => setFileName(event.target.value)}
            placeholder="Masukkan nama file atau sebagian namanya" maxLength={255} required />
        </label>
        <button type="submit" disabled={busy || !fileName.trim()}><FiSearch aria-hidden="true" /> Cari</button>
      </form>

      {busy && <p role="status">Mencari foto bukti…</p>}
      {error && <p className="receipt-proof-error" role="alert">{error}</p>}
      {results && <>
        <p role="status">{results.items.length
          ? `Hasil untuk “${results.query}”`
          : `Tidak ada foto bukti dengan nama file “${results.query}”.`}</p>
        <div className="receipt-proof-grid">
          {results.items.map(receipt => (
            <article className="receipt-proof-card" key={receipt.id}>
              <div className="receipt-proof-image">
                <ProtectedImage url={receipt.deliveryNoteProofUrl} alt={receipt.deliveryNoteFileName} style={previewStyle} />
              </div>
              <div className="receipt-proof-details">
                <strong>{receipt.deliveryNoteFileName}</strong>
                <span>{receipt.number} · {receipt.purchaseOrder.number}</span>
                <span>{receipt.purchaseOrder.supplier.name} · {receiptDate.format(new Date(receipt.receivedAt))}</span>
              </div>
            </article>
          ))}
        </div>
        {results.hasMore && (
          <button className="secondary" type="button" disabled={busy} onClick={() => search(results.query, results.items.length)}>
            Tampilkan lebih banyak
          </button>
        )}
      </>}
    </section>
  );
}
