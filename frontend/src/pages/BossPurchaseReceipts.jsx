import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router-dom";
import { FiCamera, FiPackage, FiPlus, FiUploadCloud, FiX } from "react-icons/fi";
import { api, openPrintDocument, uploadFiles } from "../api";
import { openProtectedFile } from "../components/ProtectedFile";
import { useLiveRefresh } from "../liveUpdates";
import { confirmDialog } from "../ui/dialogService";

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
const money = value => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);
const newLine = () => ({ key: crypto.randomUUID(), itemId: "", itemQuery: "", qty: "", unitPrice: "", discount: "", serials: "" });
const lineTotal = (qty, price, discountBps) => {
  const gross = Math.round(Number(qty) * Number(price));
  return gross - Math.round(gross * discountBps / 10000);
};

export default function BossPurchaseReceipts({ user, data, onApproved, pendingOrdersTarget, orderQuery, onSubmitted }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const reviewId = searchParams.get("reviewBossPurchase");
  const owner = user?.role === "OWNER";
  const allowed = owner || ["ADMIN", "SPAREPART_ADMIN"].includes(user?.role);
  const fileInput = useRef(null);
  const [open, setOpen] = useState(false);
  const [selectedEntryId, setSelectedEntryId] = useState(null);
  const [editing, setEditing] = useState(false);
  const [entries, setEntries] = useState([]);
  const [form, setForm] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");

  async function load({ background = false } = {}) {
    if (!background) setLoading(true);
    try {
      setEntries((await api("/purchasing/boss-purchases")).entries);
    } finally {
      if (!background) setLoading(false);
    }
  }

  useEffect(() => {
    if (allowed) load().catch(() => {});
  }, [allowed, user?.id]);

  useEffect(() => {
    if (!owner || !reviewId) return;
    setSelectedEntryId(reviewId);
    setEditing(false);
    setOpen(true);
    setSearchParams(current => {
      const next = new URLSearchParams(current);
      next.delete("reviewBossPurchase");
      return next;
    }, { replace: true });
  }, [owner, reviewId, setSearchParams]);

  useLiveRefresh(options => { if (!busy) load(options).catch(() => {}); }, { enabled: allowed });

  function show(entryId = null) {
    setSelectedEntryId(entryId);
    setOpen(true);
    setEditing(false);
    setError("");
    setFeedback("");
    load().catch(err => setError(err.message));
  }

  function start() {
    setOpen(true);
    setSelectedEntryId(null);
    setForm({ locationId: data.locations[0]?.id || "", supplierId: "", receivedDate: today(), deliveryNote: "", notes: "", photo: null, items: [newLine()] });
    setError("");
    setEditing(true);
  }

  function changeLine(key, patch) {
    setForm(current => ({ ...current, items: current.items.map(item => item.key === key ? { ...item, ...patch } : item) }));
  }

  function openPhotoPicker(useCamera) {
    const input = fileInput.current;
    if (!input) return;
    if (useCamera) input.setAttribute("capture", "environment");
    else input.removeAttribute("capture");
    input.click();
  }

  function selectPhoto(event) {
    const photo = event.target.files?.[0];
    if (photo) setForm(current => ({ ...current, photo }));
    event.target.value = "";
  }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (!["image/jpeg", "image/png", "image/webp"].includes(form.photo?.type)) throw new Error("Lampirkan foto surat terima JPG, PNG, atau WEBP");
      if (form.items.some(line => !line.itemId)) throw new Error("Pilih barang di setiap baris.");
      const items = form.items.map(({ itemId, qty, unitPrice, discount, serials }) => ({
        itemId, qty: Number(qty), unitPrice: Number(unitPrice), discountBps: Math.round(Number(discount) * 100),
        serials: serials.split("\n").map(value => value.trim()).filter(Boolean),
      }));
      const [proof] = await uploadFiles([form.photo]);
      const { photo, ...fields } = form;
      const { entry } = await api("/purchasing/boss-purchases", { method: "POST", body: JSON.stringify({ ...fields, items, proof }) });
      setEntries(current => [entry, ...current.filter(row => row.id !== entry.id)]);
      setOpen(false);
      onSubmitted();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function review(entry, decision) {
    const approving = decision === "approve";
    if (busy || !await confirmDialog(approving ? "Setujui pesanan ini dan masukkan barang ke stok?" : "Tolak pengajuan pesanan ini?")) return;
    setBusy(true);
    setError("");
    try {
      const { receipt } = await api(`/purchasing/boss-purchases/${entry.id}/review`, { method: "PATCH", body: JSON.stringify({ decision }) });
      setEntries(current => current.map(item => item.id === entry.id
        ? { ...item, receipt, receiptId: receipt?.id || null, rejectedAt: receipt ? null : new Date().toISOString() }
        : item));
      setFeedback(receipt ? `Barang masuk stok. No. GR ${receipt.number}.` : "Pengajuan ditolak.");
      if (receipt) await onApproved();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!allowed) return null;
  const pendingEntries = entries.filter(entry => !entry.receiptId && !entry.rejectedAt);
  const pending = pendingEntries.length;
  const query = orderQuery.trim().toLocaleLowerCase("id-ID");
  const matchingEntries = pendingEntries.filter(({ payload }) => [
    payload.supplierName, payload.deliveryNote, ...payload.items.flatMap(line => [line.name, line.sku]),
  ].filter(Boolean).join(" ").toLocaleLowerCase("id-ID").includes(query));
  const dialogEntries = selectedEntryId ? entries.filter(entry => entry.id === selectedEntryId) : entries;
  return <>
    <button type="button" className="p-direct-order" onClick={start}><FiPackage /> Pesanan Bos{pending > 0 && ` (${pending})`}</button>
    {pendingOrdersTarget && matchingEntries.length > 0 && createPortal(
      matchingEntries.map(({ id, payload }) => <article key={id} className="po-card boss-pending-order">
        <div>
          <span className="status WAITING_APPROVAL">Menunggu Persetujuan Owner</span>
          <h3>Pesanan Bos · {payload.deliveryNote}</h3>
          <p>{payload.supplierName} · {payload.locationName}</p>
        </div>
        <div className="po-items">{payload.items.map(line => <span key={line.itemId}>{line.name}<b>{line.qty} {line.unit}</b></span>)}</div>
        <div className="po-actions"><button type="button" onClick={() => show(id)}>{owner ? "Tinjau pengajuan" : "Lihat pengajuan"}</button></div>
      </article>), pendingOrdersTarget)}
    {open && <div className="ms-dialog-overlay overlay boss-purchase-overlay" onMouseDown={() => !busy && setOpen(false)}>
      <form className="ms-dialog modal purchase-request-modal transaction-modal boss-purchase-modal" onSubmit={editing ? submit : event => event.preventDefault()} role="dialog" aria-modal="true" aria-label="Pesanan Bos" onMouseDown={event => event.stopPropagation()}>
        <header className="ms-dialog-head modal-heading">
          <h2>{editing ? "Catat Pesanan Bos" : "Pesanan Bos"}</h2>
          <button type="button" aria-label="Tutup" disabled={busy} onClick={() => setOpen(false)}><FiX /></button>
        </header>
        {editing ? <>
          <div className="po-form-body">
            <p>Stok bertambah setelah owner menyetujui pengajuan.</p>
            {error && <div className="form-error" role="alert">{error}</div>}
            <div className="grid2">
              <label>Supplier<select required value={form.supplierId} onChange={event => setForm({ ...form, supplierId: event.target.value })}>
                <option value="">Pilih supplier</option>{data.suppliers.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
              </select></label>
              <label>Gudang<select required value={form.locationId} onChange={event => setForm({ ...form, locationId: event.target.value })}>
                <option value="">Pilih gudang</option>{data.locations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}
              </select></label>
              <label>Tanggal terima<input required type="date" max={today()} value={form.receivedDate} onChange={event => setForm({ ...form, receivedDate: event.target.value })} /></label>
              <label>Nomor surat jalan / surat terima<input required value={form.deliveryNote} onChange={event => setForm({ ...form, deliveryNote: event.target.value })} /></label>
            </div>
            <section className="boss-purchase-proof" aria-label="Bukti foto surat terima">
              <strong>Bukti foto surat terima</strong>
              <input hidden ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" onChange={selectPhoto} />
              <div className="boss-purchase-proof-actions">
                <button type="button" className="secondary-btn" disabled={busy} onClick={() => openPhotoPicker(true)}><FiCamera aria-hidden="true" /> Ambil Foto</button>
                <button type="button" className="secondary-btn" disabled={busy} onClick={() => openPhotoPicker(false)}><FiUploadCloud aria-hidden="true" /> Pilih File</button>
              </div>
              <small aria-live="polite">{form.photo ? `Foto dipilih: ${form.photo.name}` : "Lampirkan foto JPG, PNG, atau WEBP sebelum mengajukan ke owner."}</small>
            </section>
            {form.items.map((line, index) => {
              const item = data.items.find(row => row.id === line.itemId);
              const terms = line.itemQuery.trim().toLocaleLowerCase("id-ID").split(/\s+/).filter(Boolean);
              const matches = data.items.filter(row => {
                if (form.items.some(selected => selected.itemId === row.id)) return false;
                const text = `${row.name || ""} ${row.sku || ""}`.toLocaleLowerCase("id-ID");
                return terms.every(term => text.includes(term));
              });
              return <section key={line.key} className="boss-purchase-line" aria-label={`Barang ${index + 1}`}>
                <strong>Barang {index + 1}</strong>
                <label>Cari barang
                  <input type="search" placeholder={item ? "Ketik untuk mencari barang pengganti" : "Ketik nama barang atau SKU"} value={line.itemQuery}
                    onChange={event => changeLine(line.key, { itemQuery: event.target.value })}
                    onKeyDown={event => {
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      if (terms.length && matches.length === 1) changeLine(line.key, { itemId: matches[0].id, itemQuery: "", serials: "" });
                    }} />
                </label>
                {terms.length > 0 && (matches.length ? <>
                  <ul className="boss-item-results" aria-label="Hasil pencarian barang">
                    {matches.slice(0, 12).map(row => <li key={row.id}>
                      <button type="button" onClick={() => changeLine(line.key, { itemId: row.id, itemQuery: "", serials: "" })}>
                        <strong>{[row.sku, row.name].filter(Boolean).join(" — ")}{row.unit && <> <span>({row.unit})</span></>}</strong>
                      </button>
                    </li>)}
                  </ul>
                  {matches.length > 12 && <small>12 dari {matches.length} hasil. Ketik lebih spesifik untuk mempersempit pilihan.</small>}
                </> : <small role="status">Barang tidak ditemukan.</small>)}
                {item && <div className="boss-item-choice" aria-live="polite">
                  <span><small>Barang dipilih</small><strong>{item.name}</strong><small>{item.sku} · {item.unit}</small></span>
                </div>}
                <div className="grid2">
                  <label>Jumlah {item?.unit}<input required type="number" step={item?.isSerialized ? 1 : 0.01} min={item?.isSerialized ? 1 : 0.01} value={line.qty} onChange={event => changeLine(line.key, { qty: event.target.value })} /></label>
                  <label>Harga satuan<input required type="number" step="0.01" min="0.01" value={line.unitPrice} onChange={event => changeLine(line.key, { unitPrice: event.target.value })} /></label>
                  <label>Diskon (%)<input type="number" step="0.01" min="0" max="100" value={line.discount} onChange={event => changeLine(line.key, { discount: event.target.value })} /></label>
                </div>
                {item?.isSerialized && <label>Nomor seri (opsional, satu per baris)<textarea value={line.serials} onChange={event => changeLine(line.key, { serials: event.target.value })} /></label>}
                <div className="boss-purchase-line-foot"><strong>{money(lineTotal(line.qty, line.unitPrice, Math.round(Number(line.discount) * 100)))}</strong>
                  {form.items.length > 1 && <button type="button" className="secondary-btn" onClick={() => setForm({ ...form, items: form.items.filter(row => row.key !== line.key) })}>Hapus barang</button>}
                </div>
              </section>;
            })}
            <button type="button" className="secondary-btn" onClick={() => setForm({ ...form, items: [...form.items, newLine()] })}><FiPlus /> Tambah barang</button>
            <label>Catatan<textarea value={form.notes} onChange={event => setForm({ ...form, notes: event.target.value })} /></label>
          </div>
          <footer className="ms-dialog-foot modal-actions"><button type="button" className="secondary-btn" disabled={busy} onClick={() => setOpen(false)}>Batal</button><button type="submit" className="primary" disabled={busy}>{busy ? "Mengirim…" : "Ajukan ke Owner"}</button></footer>
        </> : <>
          <div className="po-form-body">
            {error && <div className="form-error" role="alert">{error}</div>}
            {feedback && <p role="status">{feedback}</p>}
            {loading ? <p>Memuat pengajuan…</p> : !dialogEntries.length ? <p>Pengajuan Pesanan Bos tidak ditemukan.</p> : dialogEntries.map(entry => {
              const { payload } = entry;
              return <article className="boss-purchase-line" key={entry.id}>
                <strong>{payload.supplierName} · {payload.deliveryNote}</strong>
                <small>{payload.receivedDate} · {payload.locationName} · {entry.receipt?.number || (entry.rejectedAt ? "Ditolak" : "Menunggu owner")}</small>
                <ul>{payload.items.map(line => <li key={line.itemId}>{line.name} · {line.qty} {line.unit} × {money(line.unitPrice)} · diskon {line.discountBps / 100}% · {money(lineTotal(line.qty, line.unitPrice, line.discountBps))}{line.serials.length > 0 && ` · Seri ${line.serials.join(", ")}`}</li>)}</ul>
                <strong>Total setelah diskon {money(payload.items.reduce((sum, line) => sum + lineTotal(line.qty, line.unitPrice, line.discountBps), 0))}</strong>
                {payload.notes && <p>{payload.notes}</p>}
                <div className="boss-purchase-line-foot">
                  <button type="button" className="secondary-btn" onClick={() => openProtectedFile(payload.proof.url).catch(err => setError(err.message))}>Lihat surat terima</button>
                  {entry.receipt && <button type="button" className="secondary-btn" onClick={() => openPrintDocument(`/purchasing/receipts/${encodeURIComponent(entry.receipt.id)}/print`, null, { writeToPopup: true }).catch(err => setError(err.message))}>Cetak bukti penerimaan</button>}
                  {owner && !entry.receiptId && !entry.rejectedAt && <><button type="button" className="secondary-btn" disabled={busy} onClick={() => review(entry, "reject")}>Tolak</button><button type="button" className="primary" disabled={busy} onClick={() => review(entry, "approve")}>Setujui dan masukkan stok</button></>}
                </div>
              </article>;
            })}
          </div>
          <footer className="ms-dialog-foot modal-actions"><button type="button" className="secondary-btn" disabled={busy} onClick={() => setOpen(false)}>Tutup</button></footer>
        </>}
      </form>
    </div>}
  </>;
}
