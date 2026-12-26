import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { FiPrinter, FiX, FiFileText, FiGrid, FiRotateCcw, FiMoreVertical, FiList, FiChevronDown } from "react-icons/fi";
import { api, openPrintDocument } from "../api";
import "./InvoicePrintDialog.css";

const labels = { spkNo: "No. SPK rekap", purpose: "Untuk pembayaran", deliveryOrderNo: "No. DO", reference: "Referensi", from: "Angkut dari", to: "Tujuan" };
const estateLabels = { sentPackages: "Qty kirim surat (sak)", initialKg: "Qty kirim surat (kg)", receivedPackages: "Qty terima kebun (sak)", unloadedKg: "Qty terima kebun (kg)" };
const blank = v => v == null || v === "";
const kgFormat = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 3 });

const dateInputFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
});

export default function InvoicePrintDialog({ invoice, onClose, onFreightSaved }) {
  const dialog = useRef(null);
  const draggedColumn = useRef(null);
  const [dropColumn, setDropColumn] = useState(null);
  const [attempt, retry] = useState(0);
  const [recap, setRecap] = useState(false);
  const [data, setData] = useState(null);
  const [format, setFormat] = useState("customer");
  const [profile, setProfile] = useState(null);
  const [values, setValues] = useState(null);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = `/receivables/invoices/${invoice.id}/print`;
  useEffect(() => {
    const modal = dialog.current;
    modal.showModal();
    const abort = new AbortController();
    api(path + "?format=options", { signal: abort.signal }).then(result => {
      setProfile(result.profile);
      const customInvoice = Object.keys(result.profile).some(key =>
        JSON.stringify(result.profile[key]) !== JSON.stringify(result.customerProfile[key]));
      setFormat(customInvoice ? "invoice" : "customer");
      setValues(result.values);
      setData(result);
    }).catch(err => { if (!abort.signal.aborted) setError(err.message); });
    return () => { abort.abort(); modal.close(); };
  }, [path, attempt]);

  function chooseFormat(key) {
    setFormat(key);
    if (key === "customer") setProfile(data.customerProfile);
    else if (key === "invoice") setProfile(data.profile);
    else if (key === "standard" || key === "estate") {
      setProfile({ ...profile, layout: key, columns: data[key] });
    } else {
      setProfile(data.templates.find(t => t.key === key).profile);
    }
  }
  function toggle(group, key) {
    const list = profile[group];
    const order = group === "receipt" ? data.receiptFields : data.fields;
    const next = list.includes(key) ? list.filter(k => k !== key)
      : group === "columns" ? [...list, key] : Object.keys(order).filter(k => k === key || list.includes(k));
    setProfile({ ...profile, [group]: next });
  }
  function moveColumn(key, targetIndex) {
    setProfile(current => {
      const columns = [...current.columns];
      const from = columns.indexOf(key);
      if (from < 0 || targetIndex < 0 || targetIndex >= columns.length || from === targetIndex) return current;
      columns.splice(from, 1);
      columns.splice(targetIndex, 0, key);
      return { ...current, columns };
    });
  }
  function label(key) {
    return profile.layout === "estate" && estateLabels[key] || data.fields[key][0];
  }
  const columnClass = key => ["count","kg"].includes(data.fields[key][1]) || key === "delta" ? "ic-num" : "";
  function cell(row, key, index) {
    const type = data.fields[key][1];
    if (key === "index") return index + 1;
    if (type === "date") {
      return <input type="date" aria-label={`${label(key)} baris ${index + 1}`} value={dateValue(row, key)}
        onChange={e => updateCell(row.key, key, e.target.value)}
        onBlur={e => { if (!e.target.value) updateCell(row.key, key, baseDate(row, key)); }} />;
    }
    const value = k => blank(row[k]) ? values.rows[row.key]?.[k] : row[k];
    if (key === "delta") return blank(value("initialKg")) || blank(value("unloadedKg")) ? "—" : Number((value("unloadedKg") - value("initialKg")).toFixed(3));
    if (!blank(row[key])) return ["kg","count"].includes(type) ? Number(row[key]).toLocaleString("id-ID") : row[key];
    const numeric = type === "count" || type === "kg";
    return <input type={numeric ? "number" : type} aria-label={`${label(key)} baris ${index+1}`}
      min={numeric ? 0 : undefined} step={type === "kg" ? "0.001" : undefined} maxLength={100}
      value={values.rows[row.key]?.[key] ?? ""} placeholder="Isi di sini"
      onChange={e => updateCell(row.key, key, e.target.value)}/>;
  }
  function updateCell(rowKey, key, value) {
    setValues(current => {
      const row = { ...current.rows[rowKey], [key]: value };
      if (key === "date") {
        delete row.dispatchDate;
      }
      return { ...current, rows: { ...current.rows, [rowKey]: row } };
    });
  }
  function baseDate(row, key) {
    const source = key === "date" ? row.loadingDate : row.unloadingDate;
    return Number.isFinite(Date.parse(source)) ? dateInputFormat.format(new Date(source)) : "";
  }
  function dateValue(row, key) {
    const saved = values.rows[row.key];
    return saved?.[key] ?? (key === "date" ? saved?.dispatchDate : undefined) ?? baseDate(row, key);
  }
  const rowSort = profile?.rowSort ?? "original";
  const sortedRows = data && rowSort !== "original" ? [...data.rows].sort((first, second) => {
    const [key, direction] = rowSort.split(":");
    const value = row => key === "plate"
      ? (row.plate || values.rows[row.key]?.plate)?.trim()
      : dateValue(row, key) || baseDate(row, key);
    const a = value(first), b = value(second);
    if (!a || !b) return Number(!a) - Number(!b);
    return a.localeCompare(b, "id", { numeric: true }) * (direction === "desc" ? -1 : 1);
  }) : data?.rows;
  function columnAt(event) {
    const header = document.elementFromPoint(event.clientX, event.clientY)?.closest("th[data-print-column]");
    return dialog.current?.contains(header) ? header.dataset.printColumn : null;
  }
  function finishColumnDrag(event, cancelled = false) {
    if (draggedColumn.current?.pointerId !== event.pointerId) return;
    const targetIndex = profile.columns.indexOf(columnAt(event));
    if (!cancelled) moveColumn(draggedColumn.current.key, targetIndex);
    draggedColumn.current = null;
    setDropColumn(null);
  }
  const orderNumberType = profile?.orderNumberType || data?.numberFields?.orderNumberType || "DO";
  const referenceNumberType = profile?.referenceNumberType || data?.numberFields?.referenceNumberType || "SPK";

  function numberInput(key, typeKey, type, choices, displayKey) {
    const legacyReference = key === "spkNo" && !data.header.spkNo ? values.header.reference : undefined;
    const value = values.header[key] ?? legacyReference ?? data.numberFields?.[displayKey] ?? data.header[key] ?? "";
    return <div key={key} className="ic-document-field">
      <label>Jenis nomor
        <select aria-label={key === "deliveryOrderNo" ? "Jenis nomor PO atau DO" : "Jenis nomor STO, SPK, atau SO"}
          value={type} onChange={e => setProfile({ ...profile, [typeKey]: e.target.value })}>
          {choices.map(choice => <option key={choice} value={choice}>No. {choice}</option>)}
        </select>
      </label>
      <label>No. {type}
        <input value={value} maxLength={180} placeholder="Opsional"
          onChange={e => setValues({ ...values, header: { ...values.header, [key]: e.target.value } })} />
      </label>
    </div>;
  }
  function numberFields() {
    return <div className="ic-fields">
      {numberInput("deliveryOrderNo", "orderNumberType", orderNumberType, ["PO", "DO"], "orderNumber")}
      {numberInput("spkNo", "referenceNumberType", referenceNumberType, ["STO", "SPK", "SO"], "reference")}
    </div>;
  }
  function headerInput(key, multiline = false) {
    const Input = multiline ? "textarea" : "input";
    return <label key={key} className={key === "purpose" ? "ic-wide" : ""}>{labels[key]}
      <Input rows={multiline ? (key === "purpose" ? 1 : 2) : undefined} maxLength={180} value={values.header[key] ?? data.header[key]}
        placeholder="Opsional" onChange={e => setValues({ ...values, header: { ...values.header, [key]: e.target.value } })}/>
    </label>;
  }
  const fertilizer = invoice.order?.cargoCategory === "FERTILIZER" || invoice.singleTripLines?.[0]?.trip?.cargoCategorySnap === "FERTILIZER";
  const canUseFreightWeight = !fertilizer && data?.rows.length > 0 &&
    data.rows.every(row => row.unit?.toLowerCase() === "kg" && Number.isFinite(Number(row.rate)) && Number(row.rate) > 0);
  const freightWeightBasis = canUseFreightWeight ? profile?.freightWeightBasis || "" : "";
  const canSaveFreight = invoice.status === "DRAFT" && ["ORDER", "SINGLE_TRIP_GROUP"].includes(invoice.sourceType) && !invoice.materialInvoices?.length;
  const saveFreightBasis = canSaveFreight && Boolean(freightWeightBasis);
  async function print(event) {
    event.preventDefault();
    if (!data || busy) return;
    if (profile.columns.includes("extra") && !profile.extraLabel.trim()) {
      setRecap(true);
      setError("Isi judul kolom tambahan di Rekap tagihan.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const header = { ...values.header };
      if (!data.header.spkNo && header.spkNo == null) {
        header.spkNo = header.reference ?? data.numberFields?.reference ?? "";
      }
      await openPrintDocument(path + "?format=pdf", null, {
        printData: { profile: { ...profile, orderNumberType, referenceNumberType, freightWeightBasis }, values: { ...values, header }, remember, saveFreightBasis },
      });
      onClose();
      if (saveFreightBasis) onFreightSaved();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return createPortal(<dialog ref={dialog} className={`invoice-config${data ? "" : " ic-compact"}`} aria-labelledby="invoice-config-title"
    onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={print}>
      <header><span className="ic-icon"><FiPrinter/></span><div><h2 id="invoice-config-title">Atur cetakan invoice</h2><small>{invoice.customerName} · {invoice.number}</small></div>
        <button type="button" aria-label="Tutup" disabled={busy} onClick={onClose}><FiX/></button></header>
      {data ? <>
        <div className="ic-tabs" role="group" aria-label="Halaman cetak">
          <button type="button" className="ic-tab" aria-pressed={!recap} onClick={() => setRecap(false)}><FiFileText/>Kwitansi</button>
          <button type="button" className="ic-tab" aria-pressed={recap} onClick={() => setRecap(true)}><FiGrid/>Rekap tagihan</button>
        </div>
        <div className="ic-body" key={String(recap)}>
        <div className="ic-layout"><label>Format rekap
          <select value={format} onChange={e => chooseFormat(e.target.value)}>
            <option value="customer">{invoice.customerName}{data.hasCustomerProfile ? "" : " (bawaan)"}</option>
            <option value="invoice">Format awal invoice ini</option>
            <optgroup label="Format dasar">
              <option value="standard">Angkutan umum</option>
              <option value="estate">Kebun · Permata Agro Persada</option>
            </optgroup>
            {data.templates?.length > 0 && <optgroup label="Format pelanggan tersimpan">
              {data.templates.map(t => <option key={t.key} value={t.key}>{t.name}</option>)}
            </optgroup>}
          </select></label>
          <button type="button" onClick={() => chooseFormat("customer")}><FiRotateCcw/>Pakai format pelanggan</button>
        </div>
        {!recap ? <section><h3>Tampilkan di kwitansi</h3><p>Satu lembar A4 berisi dua kwitansi, untuk pelanggan dan pertinggal.</p>
          <div className="ic-options">{Object.entries(data.receiptFields).map(([key,title]) =>
            <label key={key}><input type="checkbox" checked={profile.receipt.includes(key)} onChange={() => toggle("receipt",key)}/>{title}</label>)}</div>
          <h3>Rincian pembayaran</h3>
          <div className="ic-fields">
            {headerInput("purpose", true)}
            <label>Judul tambahan<input placeholder="Mis. No. kontrak" maxLength={40} value={profile.receiptLabel} onChange={e => setProfile({ ...profile, receiptLabel: e.target.value })}/></label>
            {profile.receiptLabel && <label>{profile.receiptLabel}<input maxLength={180} value={values.header.extra || ""} onChange={e => setValues({ ...values, header: { ...values.header, extra: e.target.value } })}/></label>}
          </div>
          <h3>Nomor dokumen</h3>
          {numberFields()}
          <h3>Rute pengangkutan</h3>
          <div className="ic-fields">{headerInput("from", true)}{headerInput("to", true)}</div>
        </section> : <section>
          <h3>Nomor dokumen</h3>
          {numberFields()}
          <p>Judul rekap mengikuti isian <strong>Untuk pembayaran</strong> di tab Kwitansi.</p>
          <p>Rekap dicetak dua kali, masing-masing satu halaman A4. Halaman 2 untuk pelanggan dan halaman 3 untuk pertinggal.</p>
          <div className="ic-fields">
            <label>Partai (kg)
              <input type="text" inputMode="decimal" maxLength={18} placeholder="Otomatis"
                value={typeof values.partaiKg === "number" ? kgFormat.format(values.partaiKg) : values.partaiKg ?? ""}
                onChange={e => setValues({ ...values, partaiKg: e.target.value })}/>
              <small>Masukkan berat partai keseluruhan yang akan tercetak pada rekap.</small>
            </label>
            {canUseFreightWeight && <label>Timbangan untuk ongkos
              <select value={freightWeightBasis} onChange={e => {
                setProfile({ ...profile, freightWeightBasis: e.target.value });
                setError("");
              }}>
                <option value="">Nominal tersimpan</option>
                <option value="initial">Timbangan Awal</option>
                <option value="final">Timbangan Akhir (Bongkar)</option>
              </select>
              <small>{canSaveFreight ? "Pilihan timbangan memperbarui nominal draft di Piutang dan PDF."
                : "Pilihan timbangan berlaku pada PDF."}</small>
            </label>}
          </div>
          <h3>Kolom tabel <small>{profile.columns.length} dipilih</small></h3>
          <div className="ic-options">{Object.keys(data.fields).map(key => <label key={key}>
            <input type="checkbox" disabled={key === "plate"} checked={profile.columns.includes(key)} onChange={() => toggle("columns",key)}/>{label(key)}</label>)}</div>
          {profile.columns.includes("extra") && <label>Judul kolom tambahan<input maxLength={40} placeholder="Mis. No. tiket" value={profile.extraLabel} onChange={e => setProfile({ ...profile, extraLabel: e.target.value })}/></label>}
          <div className="ic-recap-toolbar">
            <h3>Rincian pengiriman <small>{data.rows.length} baris</small></h3>
            <label className="ic-row-sort"><FiList aria-hidden="true" /><span>Urutkan baris</span>
              <select value={rowSort} onChange={e => setProfile({ ...profile, rowSort: e.target.value })}>
                {Object.entries(data.rowSortOptions || { original: "Urutan awal" }).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
              <FiChevronDown className="ic-sort-chevron" aria-hidden="true" />
            </label>
          </div>
          <p>Seret judul kolom untuk mengubah urutannya. Tgl Muat mengikuti tanggal Direncanakan di trip dan bisa diedit untuk cetakan ini.</p>
          <div className="ic-grid"><table><thead><tr>{profile.columns.map((key, index) =>
            <th scope="col" key={key} data-print-column={key}
              className={`${columnClass(key)} ${dropColumn === key ? (draggedColumn.current?.key === key ? "ic-drag-column" : "ic-drop-column") : ""}`}>
              <button type="button" className="ic-column-handle" aria-label={`Geser kolom ${label(key)}`}
                title="Seret atau gunakan tombol panah kiri dan kanan"
                onPointerDown={e => {
                  if (e.button !== 0 || draggedColumn.current) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  draggedColumn.current = { key, pointerId: e.pointerId };
                  setDropColumn(key);
                }}
                onPointerMove={e => {
                  if (draggedColumn.current?.pointerId === e.pointerId) setDropColumn(columnAt(e));
                }}
                onPointerUp={finishColumnDrag}
                onPointerCancel={e => finishColumnDrag(e, true)}
                onLostPointerCapture={e => finishColumnDrag(e, true)}
                onKeyDown={e => {
                  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                  e.preventDefault();
                  moveColumn(key, index + (e.key === "ArrowLeft" ? -1 : 1));
                }}>
                <span className="ic-grip" aria-hidden="true"><FiMoreVertical /><FiMoreVertical /></span>
                <span>{key === "extra" && profile.extraLabel || label(key)}</span>
              </button>
            </th>)}</tr></thead>
          <tbody>{sortedRows.map((row,i) => <tr key={row.key}>{profile.columns.map(key => <td key={key} className={columnClass(key)}>{cell(row,key,i)}</td>)}</tr>)}</tbody></table></div>
        </section>}
        </div>
      </> : error ? <button className="ic-retry" type="button" onClick={() => { setError(""); retry(n => n + 1); }}>Coba lagi</button> :
        <div className="ic-loading" role="status"><span/>Memuat data cetak…</div>}
      {error && <p role="alert">{error}</p>}
      {data && <footer><label><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)}/>Simpan format untuk pelanggan ini</label>
        <button type="submit" disabled={!data || busy}><FiPrinter/>{busy ? "Menyiapkan PDF…" : saveFreightBasis ? "Simpan nominal & buka PDF" : "Buka PDF"}</button></footer>}
    </form>
  </dialog>, document.body);
}
