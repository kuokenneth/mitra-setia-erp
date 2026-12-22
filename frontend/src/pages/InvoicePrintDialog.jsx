import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { FiPrinter, FiX, FiFileText, FiGrid, FiRotateCcw, FiMove, FiArrowLeft, FiArrowRight } from "react-icons/fi";
import { api, openPrintDocument } from "../api";
import "./InvoicePrintDialog.css";

const labels = { spkNo: "No. SPK rekap", purpose: "Untuk pembayaran", deliveryOrderNo: "No. DO", reference: "Referensi", from: "Angkut dari", to: "Tujuan" };
const estateLabels = { sentPackages: "Qty kirim surat (sak)", initialKg: "Qty kirim surat (kg)", receivedPackages: "Qty terima kebun (sak)", unloadedKg: "Qty terima kebun (kg)" };
const blank = v => v == null || v === "";
const dateText = v => new Date(v).toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta", dateStyle: "medium" });

const dateInputFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
});

export default function InvoicePrintDialog({ invoice, onClose }) {
  const dialog = useRef(null);
  const draggedColumn = useRef(null);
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
    if (key === "date") {
      const saved = values.rows[row.key];
      const estate = profile.layout === "estate";
      const legacy = estate ? saved?.dispatchDate ?? saved?.unloadingDate : saved?.unloadingDate ?? saved?.dispatchDate;
      const source = (estate ? row.dispatchDate || row.unloadingDate : row.unloadingDate || row.dispatchDate) || row.date;
      const original = source && Number.isFinite(Date.parse(source)) ? dateInputFormat.format(new Date(source)) : "";
      return <input type="date" aria-label={`Tgl baris ${index + 1}`} value={saved?.date ?? legacy ?? original}
        onChange={e => updateCell(row.key, key, e.target.value)}
        onBlur={e => { if (!e.target.value && original) updateCell(row.key, key, original); }} />;
    }
    const value = k => blank(row[k]) ? values.rows[row.key]?.[k] : row[k];
    if (key === "delta") return blank(value("initialKg")) || blank(value("unloadedKg")) ? "—" : Number((value("unloadedKg") - value("initialKg")).toFixed(3));
    if (!blank(row[key])) return type === "date" ? dateText(row[key]) : ["kg","count"].includes(type) ? Number(row[key]).toLocaleString("id-ID") : row[key];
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
        delete row.unloadingDate;
      }
      return { ...current, rows: { ...current.rows, [rowKey]: row } };
    });
  }
  const missingReferences = data ? ["deliveryOrderNo", "spkNo"].filter(key => !data.header[key]?.trim()) : [];
  function headerInput(key, multiline = false) {
    const Input = multiline ? "textarea" : "input";
    return <label key={key} className={key === "purpose" ? "ic-wide" : ""}>{labels[key]}
      <Input rows={multiline ? (key === "purpose" ? 1 : 2) : undefined} maxLength={180} value={values.header[key] ?? data.header[key]}
        placeholder="Opsional" onChange={e => setValues({ ...values, header: { ...values.header, [key]: e.target.value } })}/>
    </label>;
  }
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
      await openPrintDocument(path + "?format=pdf", null, { printData: { profile, values, remember } });
      onClose();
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
            {profile.receipt.includes("reference") && headerInput("reference")}
            {headerInput("deliveryOrderNo")}
            <label>Judul tambahan<input placeholder="Mis. No. kontrak" maxLength={40} value={profile.receiptLabel} onChange={e => setProfile({ ...profile, receiptLabel: e.target.value })}/></label>
            {profile.receiptLabel && <label>{profile.receiptLabel}<input maxLength={180} value={values.header.extra || ""} onChange={e => setValues({ ...values, header: { ...values.header, extra: e.target.value } })}/></label>}
          </div>
          <h3>Rute pengangkutan</h3>
          <div className="ic-fields">{headerInput("from", true)}{headerInput("to", true)}</div>
        </section> : <section>
          {missingReferences.length > 0 && <div className="ic-fields">{missingReferences.map(key => headerInput(key))}</div>}
          {!data.header.description?.trim() && <label className="ic-description">Keterangan di atas tabel
            <textarea rows={2} maxLength={180} value={values.header.description ?? data.header.description}
              placeholder="Otomatis mengikuti jenis barang" onChange={e => setValues({ ...values, header: { ...values.header, description: e.target.value } })}/>
          </label>}
          <p>Rekap dicetak dua kali, masing-masing satu halaman A4. Halaman 2 untuk pelanggan dan halaman 3 untuk pertinggal.</p>
          <h3>Kolom tabel <small>{profile.columns.length} dipilih</small></h3>
          <div className="ic-options">{Object.keys(data.fields).map(key => <label key={key}>
            <input type="checkbox" disabled={key === "plate"} checked={profile.columns.includes(key)} onChange={() => toggle("columns",key)}/>{label(key)}</label>)}</div>
          {profile.columns.includes("extra") && <label>Judul kolom tambahan<input maxLength={40} placeholder="Mis. No. tiket" value={profile.extraLabel} onChange={e => setProfile({ ...profile, extraLabel: e.target.value })}/></label>}
          <h3>Urutan kolom</h3>
          <p>Seret kolom atau gunakan panah untuk mengubah urutannya.</p>
          <ol className="ic-column-order">
            {profile.columns.map((key, index) => <li key={key} onDragOver={e => {
              if (draggedColumn.current) e.preventDefault();
            }} onDrop={e => {
              e.preventDefault();
              moveColumn(draggedColumn.current, index);
              draggedColumn.current = null;
            }}>
              <span draggable onDragStart={e => {
                draggedColumn.current = key;
                e.dataTransfer.setData("text/plain", key);
                e.dataTransfer.effectAllowed = "move";
              }} onDragEnd={() => { draggedColumn.current = null; }}>
                <FiMove aria-hidden="true" />{key === "extra" && profile.extraLabel || label(key)}
              </span>
              <button type="button" aria-label={`Geser ${label(key)} ke kiri`} disabled={index === 0}
                onClick={() => moveColumn(key, index - 1)}><FiArrowLeft /></button>
              <button type="button" aria-label={`Geser ${label(key)} ke kanan`} disabled={index === profile.columns.length - 1}
                onClick={() => moveColumn(key, index + 1)}><FiArrowRight /></button>
            </li>)}
          </ol>
          <h3>Rincian pengiriman <small>{data.rows.length} baris</small></h3>
          <p>Tanggal dan isian sel kosong bisa diedit. Perubahannya hanya disimpan untuk cetakan invoice ini.</p>
          <div className="ic-grid"><table><thead><tr>{profile.columns.map(key => <th scope="col" key={key} className={columnClass(key)}>{key === "extra" && profile.extraLabel || label(key)}</th>)}</tr></thead>
          <tbody>{data.rows.map((row,i) => <tr key={row.key}>{profile.columns.map(key => <td key={key} className={columnClass(key)}>{cell(row,key,i)}</td>)}</tr>)}</tbody></table></div>
        </section>}
        </div>
      </> : error ? <button className="ic-retry" type="button" onClick={() => { setError(""); retry(n => n + 1); }}>Coba lagi</button> :
        <div className="ic-loading" role="status"><span/>Memuat data cetak…</div>}
      {error && <p role="alert">{error}</p>}
      {data && <footer><label><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)}/>Simpan format untuk pelanggan ini</label>
        <button type="submit" disabled={!data || busy}><FiPrinter/>{busy ? "Menyiapkan PDF…" : "Buka PDF"}</button></footer>}
    </form>
  </dialog>, document.body);
}
