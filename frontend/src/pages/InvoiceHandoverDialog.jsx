import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FiCheck, FiPlus, FiPrinter, FiSearch, FiX } from "react-icons/fi";
import { openPrintDocument } from "../api";
import "./InvoiceHandoverDialog.css";

const money = new Intl.NumberFormat("id-ID", {
  style: "currency", currency: "IDR", maximumFractionDigits: 0,
});

export default function InvoiceHandoverDialog({ invoices, onClose }) {
  const dialog = useRef(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const eligible = invoices.filter(invoice => invoice.status !== "VOID" && invoice.total > 0);
  const chosen = selected.map(id => eligible.find(invoice => invoice.id === id)).filter(Boolean);
  const total = chosen.reduce((sum, invoice) => sum + invoice.total, 0);
  const needle = query.trim().toLowerCase();
  const matches = eligible.filter(invoice => [invoice.number, invoice.manualData?.receipt, invoice.customerName]
    .some(value => String(value ?? "").toLowerCase().includes(needle)));

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  function toggle(id) {
    setSelected(previous => previous.includes(id) ? previous.filter(value => value !== id) : [...previous, id]);
    setError("");
  }

  async function print() {
    if (busy || !chosen.length) return;
    setBusy(true);
    setError("");
    try {
      await openPrintDocument("/receivables/invoice-handover/print", null, {
        printData: { invoiceIds: chosen.map(invoice => invoice.id) },
      });
      onClose();
    } catch (err) {
      setError(err.message || "Gagal membuka tanda terima.");
      setBusy(false);
    }
  }

  return createPortal(<dialog ref={dialog} className="handover-dialog" aria-labelledby="handover-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header>
      <h2 id="handover-title">Tanda Terima</h2>
      <button type="button" className="handover-close" aria-label="Tutup" disabled={busy} onClick={onClose}><FiX /></button>
    </header>
    <label className="handover-search">
      <FiSearch aria-hidden="true" />
      <input autoFocus type="search" aria-label="Cari invoice untuk tanda terima" value={query}
        onChange={event => setQuery(event.target.value)} placeholder="Cari kwitansi, invoice, atau pelanggan" />
    </label>
    <div className="handover-list" role="group" aria-label="Pilih invoice">
      {matches.map(invoice => {
        const active = selected.includes(invoice.id);
        return <button type="button" key={invoice.id} className="handover-row" aria-pressed={active}
          disabled={busy || (!active && chosen.length >= 100)} onClick={() => toggle(invoice.id)}>
          <span className="handover-row-ref">
            <strong>{invoice.manualData?.receipt || invoice.number}</strong>
            <small>{invoice.customerName}</small>
          </span>
          <strong className="handover-amount">{money.format(invoice.total)}</strong>
          <span className="handover-row-icon" aria-hidden="true">{active ? <FiCheck /> : <FiPlus />}</span>
        </button>;
      })}
      {!matches.length && <p className="handover-empty">Tidak ada invoice yang cocok.</p>}
    </div>
    {error && <p className="handover-error" role="alert">{error}</p>}
    <footer>
      <div aria-live="polite">
        <strong>{chosen.length} invoice dipilih</strong>
        {chosen.length > 0 && <span>{money.format(total)}</span>}
      </div>
      {selected.length > 0 && <button type="button" className="handover-clear" disabled={busy}
        onClick={() => { setSelected([]); setError(""); }}>Hapus pilihan</button>}
      <button type="button" className="handover-print" disabled={!chosen.length || busy} onClick={print}>
        <FiPrinter aria-hidden="true" />{busy ? "Menyiapkan PDF…" : "Cetak PDF"}
      </button>
    </footer>
  </dialog>, document.body);
}
