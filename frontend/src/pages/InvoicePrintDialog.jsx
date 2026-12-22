import { useEffect, useRef, useState } from "react";
import { FiPrinter, FiX } from "react-icons/fi";
import { api, openPrintDocument } from "../api";
import "./InvoicePrintDialog.css";

const labels = { spkNo: "No. SPK rekap", purpose: "Untuk pembayaran", deliveryOrderNo: "No. DO", reference: "Referensi", from: "Angkut dari", to: "Tujuan" };
const estateLabels = { sentPackages: "Qty kirim surat (sak)", initialKg: "Qty kirim surat (kg)", receivedPackages: "Qty terima kebun (sak)", unloadedKg: "Qty terima kebun (kg)" };
const blank = v => v == null || v === "";
const dateText = v => new Date(v).toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta", dateStyle: "medium" });

export default function InvoicePrintDialog({ invoice, onClose }) {
  const dialog = useRef(null);
  const [data, setData] = useState(null);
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
      setValues(result.values);
      setData(result);
    }).catch(err => { if (!abort.signal.aborted) setError(err.message); });
    return () => { abort.abort(); modal.close(); };
  }, [path]);

  function toggle(group, key) {
    const list = profile[group];
    const order = group === "receipt" ? data.receiptFields : data.fields;
    const next = list.includes(key) ? list.filter(k => k !== key) : Object.keys(order).filter(k => k === key || list.includes(k));
    setProfile({ ...profile, [group]: next });
  }
  function label(key) {
    return profile.layout === "estate" && estateLabels[key] || data.fields[key][0];
  }
  function cell(row, key, index) {
    const type = data.fields[key][1];
    if (key === "index") return index + 1;
    const value = k => blank(row[k]) ? values.rows[row.key]?.[k] : row[k];
    if (key === "delta") return blank(value("initialKg")) || blank(value("unloadedKg")) ? "—" : Number((value("unloadedKg") - value("initialKg")).toFixed(3));
    if (!blank(row[key])) return type === "date" ? dateText(row[key]) : row[key];
    const numeric = type === "count" || type === "kg";
    return <input type={numeric ? "number" : type} aria-label={`${label(key)} baris ${index+1}`}
      min={numeric ? 0 : undefined} step={type === "kg" ? "0.001" : undefined} maxLength={100}
      value={values.rows[row.key]?.[key] ?? ""} placeholder="Isi di sini"
      onChange={e => setValues({ ...values, rows: { ...values.rows, [row.key]: { ...values.rows[row.key], [key]: e.target.value } } })}/>;
  }
  async function print(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await openPrintDocument(path + "?format=pdf", null, { printData: { profile, values, remember } });
      onClose();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return <dialog ref={dialog} className="invoice-config" aria-labelledby="invoice-config-title"
    onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={print}>
      <header><div><h2 id="invoice-config-title">Atur cetakan invoice</h2><small>{invoice.customerName} · {invoice.number}</small></div>
        <button type="button" aria-label="Tutup" disabled={busy} onClick={onClose}><FiX/></button></header>
      {data ? <main>
        <div className="ic-layout"><label>Format rekap
          <select value={profile.layout} onChange={e => setProfile({ ...profile, layout: e.target.value, columns: data[e.target.value] })}>
            <option value="standard">Angkutan umum</option><option value="estate">Kebun · Permata Agro Persada</option>
          </select></label>
          <button type="button" onClick={() => setProfile(data.customerProfile)}>Pakai format pelanggan</button>
        </div>
        <section><h3>1 · Kwitansi</h3>
          <div className="ic-options">{Object.entries(data.receiptFields).map(([key,title]) =>
            <label key={key}><input type="checkbox" checked={profile.receipt.includes(key)} onChange={() => toggle("receipt",key)}/>{title}</label>)}</div>
          <div className="ic-fields">{Object.entries(labels).filter(([key]) => key !== "reference" || profile.receipt.includes(key)).map(([key,title]) =>
            <label key={key}>{title}<input maxLength={180} value={values.header[key] ?? data.header[key]} placeholder="Opsional"
              onChange={e => setValues({ ...values, header: { ...values.header, [key]: e.target.value } })}/></label>)}
            <label>Judul tambahan<input placeholder="Mis. No. kontrak" maxLength={40} value={profile.receiptLabel} onChange={e => setProfile({ ...profile, receiptLabel: e.target.value })}/></label>
            {profile.receiptLabel && <label>{profile.receiptLabel}<input maxLength={180} value={values.header.extra || ""} onChange={e => setValues({ ...values, header: { ...values.header, extra: e.target.value } })}/></label>}
          </div>
        </section>
        <section><h3>2 · Rekap tagihan</h3>
          <label className="ic-description">Keterangan di atas tabel
            <textarea rows={2} maxLength={180} value={values.header.description ?? data.header.description}
              placeholder="Otomatis mengikuti jenis barang" onChange={e => setValues({ ...values, header: { ...values.header, description: e.target.value } })}/>
          </label>
          <div className="ic-options">{Object.keys(data.fields).map(key => <label key={key}>
            <input type="checkbox" disabled={key === "plate"} checked={profile.columns.includes(key)} onChange={() => toggle("columns",key)}/>{label(key)}</label>)}</div>
          {profile.columns.includes("extra") && <label>Judul kolom tambahan<input required maxLength={40} placeholder="Mis. No. tiket" value={profile.extraLabel} onChange={e => setProfile({ ...profile, extraLabel: e.target.value })}/></label>}
          <p>Lengkapi sel kosong sebelum mencetak. Isian disimpan untuk invoice ini saat PDF dibuat. Data perjalanan dan nominal tagihan tetap sama.</p>
          <div className="ic-grid"><table><thead><tr>{profile.columns.map(key => <th key={key}>{key === "extra" && profile.extraLabel || label(key)}</th>)}</tr></thead>
          <tbody>{data.rows.map((row,i) => <tr key={row.key}>{profile.columns.map(key => <td key={key}>{cell(row,key,i)}</td>)}</tr>)}</tbody></table></div>
        </section>
      </main> : !error && <p>Memuat data cetak…</p>}
      {error && <p role="alert">{error}</p>}
      <footer><label><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)}/>Simpan format untuk pelanggan ini</label>
        <button type="submit" disabled={!data || busy}><FiPrinter/>{busy ? "Menyiapkan PDF…" : "Buka PDF"}</button></footer>
    </form>
  </dialog>;
}
