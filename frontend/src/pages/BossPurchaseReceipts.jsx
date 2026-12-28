import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router-dom";
import { FiCamera, FiPackage, FiPlus, FiUploadCloud, FiX } from "react-icons/fi";
import { api, openPrintDocument, uploadFiles } from "../api";
import { prepareBossProof } from "./bossPurchaseProof";
import { ProtectedImage } from "../components/ProtectedFile";
import { useLiveRefresh } from "../liveUpdates";
import { confirmDialog } from "../ui/dialogService";

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
const money = value => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);
const destination = line => line.purpose === "OPERATIONAL" ? "Operasional umum" : line.shared ? "Dibagi ke barang" : line.plateNumber || (line.kind === "SERVICE" ? "Biaya umum" : "Persediaan umum");
const newLine = (kind = "GOODS") => ({ kind, shared: kind === "SERVICE", serviceName: "", truckId: "", key: crypto.randomUUID(), itemId: "", itemQuery: "", qty: kind === "SERVICE" ? "1" : "", unitPrice: "", discount: "", serials: "" });
const lineTotal = (qty, price, discountBps) => {
  const gross = Math.round(Number(qty) * Number(price));
  return gross - Math.round(gross * discountBps / 10000);
};

function ReceiptPhoto({ payload }) {
  if (!payload.proof?.url) return <small>Foto surat terima belum tersedia.</small>;
  return <div className="boss-receipt-photo">
    <small>Foto surat terima · Klik foto untuk memperbesar</small>
    <ProtectedImage url={payload.proof.url} alt={`Surat terima ${payload.supplierName} · ${payload.deliveryNote}`}
      style={{ display: "block", width: "100%", height: "clamp(160px, 30dvh, 280px)", objectFit: "contain" }} />
  </div>;
}

export default function BossPurchaseReceipts({ user, data, onApproved, pendingOrdersTarget, orderQuery, onSubmitted }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const reviewId = searchParams.get("reviewBossPurchase");
  const owner = user?.role === "OWNER";
  const allowed = owner || ["ADMIN", "SPAREPART_ADMIN"].includes(user?.role);
  const fileInput = useRef(null);
  const photoTask = useRef(null);
  const [stage, setStage] = useState("");
  const [open, setOpen] = useState(false);
  const [selectedEntryId, setSelectedEntryId] = useState(null);
  const [editing, setEditing] = useState(false);
  const [entries, setEntries] = useState([]);
  const [form, setForm] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [targets, setTargets] = useState({});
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
    photoTask.current = null;
    setOpen(true);
    setSelectedEntryId(null);
    setForm({ locationId: data.locations[0]?.id || "", supplierId: "", receivedDate: today(), deliveryNote: "", notes: "", photo: null, items: [] });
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
    if (photo) {
      photoTask.current = { prepared: prepareBossProof(photo) };
      setForm(current => ({ ...current, photo }));
    }
    event.target.value = "";
  }

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (!["image/jpeg", "image/png", "image/webp"].includes(form.photo?.type)) throw new Error("Lampirkan foto surat terima JPG, PNG, atau WEBP");
      if (!form.items.length) throw new Error("Tambahkan minimal satu barang atau jasa.");
      if (form.items.some(line => line.kind === "SERVICE" ? !line.serviceName.trim() : !line.itemId)) throw new Error("Pilih barang atau isi nama jasa di setiap baris.");
      if (form.items.some(line => line.shared) && !form.items.some(line => line.kind === "GOODS")) throw new Error("Tambahkan barang untuk pembagian jasa.");
      const items = form.items.map(({ kind, shared, serviceName, truckId, itemId, qty, unitPrice, discount, serials }) => ({
        kind, shared, serviceName: serviceName.trim(), truckId: truckId || null,
        itemId, qty: Number(qty), unitPrice: Number(unitPrice), discountBps: Math.round(Number(discount) * 100),
        serials: serials.split("\n").map(value => value.trim()).filter(Boolean),
      }));
      const task = photoTask.current;
      if (!task.proof) {
        setStage("Menyiapkan foto…");
        const file = await task.prepared;
        setStage("Mengunggah foto 0%");
        const [uploaded] = await uploadFiles([file], {
          timeoutMs: 120000,
          onProgress: percent => setStage(`Mengunggah foto ${percent}%`),
          onSent: () => setStage("Menunggu konfirmasi foto…"),
        });
        if (!uploaded?.url) throw new Error("Foto belum tersimpan. Coba unggah kembali.");
        task.proof = uploaded;
      }
      const proof = task.proof;
      const { supplierId, locationId, deliveryNote, receivedDate, notes } = form;
      let entry;
      if (task.attempted) {
        setStage("Memeriksa pengajuan…");
        const result = await api("/purchasing/boss-purchases", { signal: AbortSignal.timeout(20000) });
        entry = result.entries.find(row => row.payload.proof?.url === proof.url);
      }
      if (!entry) {
        setStage("Menyimpan pesanan…");
        task.attempted = true;
        const result = await api("/purchasing/boss-purchases", {
          method: "POST", signal: AbortSignal.timeout(45000),
          body: JSON.stringify({ supplierId, locationId, deliveryNote, receivedDate, notes, items, proof }),
        });
        entry = result.entry;
      }
      photoTask.current = null;
      setEntries(current => [entry, ...current.filter(row => row.id !== entry.id)]);
      setOpen(false);
      onSubmitted();
    } catch (err) {
      setError(err.name === "TimeoutError" ? "Server belum merespons. Ajukan lagi untuk memeriksa apakah pesanan sudah tersimpan." : err.message);
    } finally {
      setStage("");
      setBusy(false);
    }
  }

  async function review(entry, decision) {
    const approving = decision === "approve";
    const targetIndexes = targets[entry.id] || [];
    if (approving && entry.payload.items.some(line => line.shared) && !targetIndexes.length) {
      setError("Pilih barang yang menerima biaya jasa.");
      return;
    }
    if (busy || !await confirmDialog(approving ? "Setujui pesanan dan catat setiap baris sesuai tujuannya?" : "Tolak pengajuan pesanan ini?")) return;
    setBusy(true);
    setError("");
    try {
      const { receipt } = await api(`/purchasing/boss-purchases/${entry.id}/review`, { method: "PATCH", body: JSON.stringify({ decision, targetIndexes }) });
      setEntries(current => current.map(item => item.id === entry.id
        ? { ...item, receipt, receiptId: receipt?.id || null, rejectedAt: receipt ? null : new Date().toISOString() }
        : item));
      setFeedback(receipt ? `Pesanan tercatat. No. GR ${receipt.number}.` : "Pengajuan ditolak.");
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
    payload.supplierName, payload.deliveryNote, ...payload.items.flatMap(line => [line.name, line.sku, destination(line)]),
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
        <div className="po-items">{payload.items.map((line, i) => <span key={i}>{line.name} · {destination(line)}<b>{line.qty} {line.unit}</b></span>)}</div>
        <div className="po-actions"><button type="button" onClick={() => show(id)}>{owner ? "Tinjau pengajuan" : "Lihat pengajuan"}</button></div>
      </article>), pendingOrdersTarget)}
    {open && <div className="ms-dialog-overlay overlay boss-purchase-overlay" onMouseDown={() => !busy && setOpen(false)}>
      <form className="ms-dialog modal purchase-request-modal transaction-modal boss-purchase-modal" onSubmit={editing ? submit : event => event.preventDefault()} role="dialog" aria-modal="true" aria-label="Pesanan Bos" onMouseDown={event => event.stopPropagation()}>
        <header className="ms-dialog-head modal-heading">
          {editing ? <div><h2>Catat Pesanan Bos</h2>
            <small className="boss-caption">Lengkapi data penerimaan untuk diajukan ke Owner.</small>
          </div> : <h2>Pesanan Bos</h2>}
          <button type="button" aria-label="Tutup" disabled={busy} onClick={() => setOpen(false)}><FiX /></button>
        </header>
        {editing ? <>
          <div className="po-form-body boss-entry">
            {error && <div className="form-error" role="alert">{error}</div>}
            <section className="direct-order-card">
              <div className="direct-order-section-title">
                <b>01</b><span><strong>Data penerimaan</strong><small>Pilih supplier dan gudang sesuai surat jalan.</small></span>
              </div>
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
            </section>
            <section className="direct-order-card">
              <div className="direct-order-section-title">
                <b>02</b><span><strong>Barang dan jasa</strong><small>{form.items.length ? "Barang untuk truk langsung dicatat sebagai pemakaian setelah disetujui. Jasa tidak menambah stok." : "Pilih barang atau jasa untuk memulai. Pesanan boleh berisi jasa saja."}</small></span>
              </div>
            {form.items.map((line, index) => {
              const service = line.kind === "SERVICE";
              if (service) return <section key={line.key} className="boss-purchase-line boss-shared-service">
                <strong>Biaya jasa</strong>
                <div className="grid2">
                  <label>Nama jasa<input required maxLength={160} placeholder="Contoh: Cat velg" value={line.serviceName} onChange={event => changeLine(line.key, { serviceName: event.target.value })}/></label>
                  <label>Total jasa (Rp)<input required type="number" min="1" step="1" placeholder="Total untuk semua unit" value={line.unitPrice} onChange={event => changeLine(line.key, { unitPrice: event.target.value })}/></label>
                </div>
                <label>Pembebanan jasa
                  <select value={line.shared ? "SHARED" : line.truckId} onChange={event => changeLine(line.key, { shared: event.target.value === "SHARED", truckId: event.target.value === "SHARED" ? "" : event.target.value })}>
                    <option value="SHARED">Bagi ke barang saat penerimaan</option>
                    <option value="">Biaya umum</option>
                    <optgroup label="Truk">{data.trucks.map(truck => <option key={truck.id} value={truck.id}>{truck.plateNumber}</option>)}</optgroup>
                  </select>
                </label>
                {line.shared && <small>Owner memilih barang saat menyetujui penerimaan. Total jasa dibagi rata per unit yang dipilih.</small>}
                <div className="boss-purchase-line-foot"><button type="button" className="secondary-btn" onClick={() => setForm({ ...form, items: form.items.filter(row => row.key !== line.key) })}>Hapus jasa</button></div>
              </section>;
              const title = `Barang ${index + 1}`;
              const item = data.items.find(row => row.id === line.itemId);
              const terms = line.itemQuery.trim().toLocaleLowerCase("id-ID").split(/\s+/).filter(Boolean);
              const matches = data.items.filter(row => {
                if (row.unit === "JASA") return false;
                const text = `${row.name || ""} ${row.sku || ""}`.toLocaleLowerCase("id-ID");
                return terms.every(term => text.includes(term));
              });
              return <section key={line.key} className="boss-purchase-line" aria-label={title}>
                <div className="boss-line-heading">
                  <strong>{title}</strong>
                  <small>{line.truckId ? "Pemakaian langsung" : "Masuk gudang"}</small>
                </div>
                <div className="grid2">
                  <label>Tujuan
                    <select value={line.truckId} onChange={event => changeLine(line.key, { truckId: event.target.value })}>
                      <option value="">Persediaan umum</option>
                      <optgroup label="Truk">{data.trucks.map(truck => <option key={truck.id} value={truck.id}>{truck.plateNumber}</option>)}</optgroup>
                    </select>
                  </label>
                <label>Cari barang
                  <input type="search" placeholder={item ? "Ketik untuk mencari barang pengganti" : "Ketik nama barang atau SKU"} value={line.itemQuery}
                    onChange={event => changeLine(line.key, { itemQuery: event.target.value })}
                    onKeyDown={event => {
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      if (terms.length && matches.length === 1) changeLine(line.key, { itemId: matches[0].id, itemQuery: "", serials: "" });
                    }} />
                </label>
                </div>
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
                <div className="grid2 boss-prices">
                  <label>Jumlah {item?.unit}<input required type="number" step={item?.isSerialized ? 1 : 0.01} min={item?.isSerialized ? 1 : 0.01} value={line.qty} onChange={event => changeLine(line.key, { qty: event.target.value })} /></label>
                  <label>Harga satuan<input required type="number" step="0.01" min="0.01" value={line.unitPrice} onChange={event => changeLine(line.key, { unitPrice: event.target.value })} /></label>
                  <label>Diskon (%)<input type="number" step="0.01" min="0" max="100" value={line.discount} onChange={event => changeLine(line.key, { discount: event.target.value })} /></label>
                </div>
                {item?.isSerialized && <label>Nomor seri ({line.truckId ? "wajib" : "opsional"}, satu per baris)<textarea required={!!line.truckId} value={line.serials} onChange={event => changeLine(line.key, { serials: event.target.value })} /></label>}
                <div className="boss-purchase-line-foot"><strong>{money(lineTotal(line.qty, line.unitPrice, Math.round(Number(line.discount) * 100)))}</strong>
                  <button type="button" className="secondary-btn" onClick={() => setForm({ ...form, items: form.items.filter(row => row.key !== line.key) })}>Hapus baris</button>
                </div>
              </section>;
            })}
            <div className="grid2 boss-add-lines">
              <button type="button" className="secondary-btn" onClick={() => setForm({ ...form, items: [...form.items, newLine()] })}><FiPlus /> Tambah barang</button>
              <button type="button" className="secondary-btn" onClick={() => setForm({ ...form, items: [...form.items, { ...newLine("SERVICE"), shared: form.items.some(row => row.kind === "GOODS") }] })}><FiPlus /> Tambah jasa</button>
            </div>

            <label>Catatan (opsional)<textarea rows={2} placeholder="Tambahkan keterangan untuk Owner" value={form.notes} onChange={event => setForm({ ...form, notes: event.target.value })} /></label>
            </section>
          </div>
          <footer className="ms-dialog-foot modal-actions boss-entry-footer">
            <div aria-live="polite"><small>Total setelah diskon</small><strong>{money(form.items.reduce((sum, line) => sum + lineTotal(line.qty, line.unitPrice, Math.round(Number(line.discount) * 100)), 0))}</strong></div>
            <button type="button" className="secondary-btn" disabled={busy} onClick={() => setOpen(false)}>Batal</button><button type="submit" className="primary" disabled={busy || !form.items.length}>{busy ? stage || "Mengirim…" : "Ajukan ke Owner"}</button></footer>
        </> : <>
          <div className="po-form-body">
            {error && <div className="form-error" role="alert">{error}</div>}
            {feedback && <p role="status">{feedback}</p>}
            {loading ? <p>Memuat pengajuan…</p> : !dialogEntries.length ? <p>Pengajuan Pesanan Bos tidak ditemukan.</p> : dialogEntries.map(entry => {
              const { payload } = entry;
              const sharedTotal = payload.items.reduce((sum, line) => sum + (line.shared ? line.unitPrice : 0), 0);
              const selected = targets[entry.id] || [];
              const units = selected.reduce((sum, i) => sum + payload.items[i].qty, 0);
              const pendingReview = owner && !entry.receiptId && !entry.rejectedAt;
              const hasDiscount = payload.items.some(line => line.discountBps > 0);
              const status = entry.receiptId ? "approved" : entry.rejectedAt ? "rejected" : "pending";
              return <article className="boss-purchase-line boss-review" key={entry.id}>
                <div className="boss-review-heading">
                  <div>
                    <strong>{payload.supplierName}</strong>
                    <small>Surat jalan {payload.deliveryNote}</small>
                    <small>{new Date(payload.receivedDate).toLocaleDateString("id-ID", { dateStyle: "long", timeZone: "Asia/Jakarta" })} · {payload.locationName}</small>
                  </div>
                  <span className={status}>{entry.receipt?.number || (entry.receiptId ? "Disetujui" : entry.rejectedAt ? "Ditolak" : "Menunggu owner")}</span>
                </div>
                <div className="boss-review-scroll" tabIndex={0} role="region" aria-label="Rincian barang">
                  <table aria-label={`Rincian pesanan ${payload.deliveryNote}`}>
                    <thead><tr>
                      {["Barang / jasa", "Tujuan", "Jumlah", "Harga satuan", ...(hasDiscount ? ["Diskon"] : []), "Subtotal"].map(label =>
                        <th key={label} scope="col">{label}</th>)}
                    </tr></thead>
                    <tbody>{payload.items.map((line, i) => (
                      <tr key={i}>
                        <th scope="row">{line.name}
                          {line.serials.length > 0 && <small>Seri {line.serials.join(", ")}</small>}
                        </th>
                        <td>{destination(line)}</td>
                        <td>{line.qty} {line.unit}</td>
                        <td>{money(line.unitPrice)}</td>
                        {hasDiscount && <td>{(line.discountBps / 100).toLocaleString("id-ID")}%</td>}
                        <td>{money(lineTotal(line.qty, line.unitPrice, line.discountBps))}</td>
                      </tr>
                    ))}</tbody>
                    <tfoot><tr>
                      <th scope="row" colSpan={hasDiscount ? 5 : 4}>{hasDiscount ? "Total setelah diskon" : "Total pesanan"}</th>
                      <td>{money(payload.items.reduce((sum, line) => sum + lineTotal(line.qty, line.unitPrice, line.discountBps), 0))}</td>
                    </tr></tfoot>
                  </table>
                </div>
                {sharedTotal > 0 && pendingReview && <section className="service-cost">
                  <strong>Pilih barang untuk pembagian jasa · {money(sharedTotal)}</strong>
                  {payload.items.map((line, i) => line.kind !== "SERVICE" && <label key={i}>
                    <input type="checkbox" checked={selected.includes(i)} onChange={() => setTargets(current => ({
                      ...current, [entry.id]: selected.includes(i) ? selected.filter(id => id !== i) : [...selected, i],
                    }))}/>
                    <span>{line.name} · {line.qty} {line.unit}<small>{destination(line)}</small></span>
                    {selected.includes(i) && <b>Modal {money(lineTotal(line.qty, line.unitPrice, line.discountBps) / line.qty + sharedTotal / units)} / {line.unit}</b>}
                  </label>)}
                  <p className="service-result" aria-live="polite">{units ? `${money(sharedTotal)} ÷ ${units} unit = tambahan ${money(sharedTotal / units)} per unit` : "Centang barang yang menerima biaya jasa."}</p>
                </section>}
                {payload.notes && <p>{payload.notes}</p>}
                <ReceiptPhoto payload={payload} />
                <div className="boss-purchase-line-foot">
                  {entry.receipt && <button type="button" className="secondary-btn" onClick={() => openPrintDocument(`/purchasing/receipts/${encodeURIComponent(entry.receipt.id)}/print`, null, { writeToPopup: true }).catch(err => setError(err.message))}>Cetak bukti penerimaan</button>}
                  {owner && !entry.receiptId && !entry.rejectedAt && <><button type="button" className="secondary-btn" disabled={busy} onClick={() => review(entry, "reject")}>Tolak</button><button type="button" className="primary" disabled={busy || (sharedTotal > 0 && !units)} onClick={() => review(entry, "approve")}>Setujui pesanan</button></>}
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
