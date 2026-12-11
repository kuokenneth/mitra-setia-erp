import { useEffect, useMemo, useState } from "react";
import { FiActivity, FiAlertTriangle, FiCalendar, FiDollarSign, FiEdit2, FiFileText, FiPlus, FiPrinter, FiTrash2, FiTruck, FiTrendingDown, FiTrendingUp, FiX } from "react-icons/fi";
import { api, openPrintDocument } from "../api";
import { useAuth } from "../AuthContext";
import { useLiveRefresh } from "../liveUpdates";
import LoadingState from "../components/LoadingState";
import "./FleetProfitability.css";
import "./FleetProfitabilityPro.css";
import { confirmDialog } from "../ui/dialogService";

const money = value => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(Number(value) || 0);
const pct = value => `${Number(value || 0).toLocaleString("id-ID", { maximumFractionDigits: 1 })}%`;
const currentMonth = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit" });
const currentDate = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Jakarta" });
const labels = { depreciation: "Penyusutan", insurance: "Asuransi", taxPermit: "Pajak & izin", driverSalary: "Gaji pengemudi", lease: "Cicilan / sewa", overhead: "Overhead" };
const date = value => value ? new Date(value).toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric" }) : "—";

function Bar({ value, tone = "green" }) {
  return <div className="fp-bar"><span className={tone} style={{ width: `${Math.min(100, Math.max(0, Number(value) || 0))}%` }} /></div>;
}

export default function FleetProfitability() {
  const { user } = useAuth();
  const canAccess = ["OWNER", "ADMIN", "STAFF"].includes(user?.role);
  const [month, setMonth] = useState(currentMonth());
  const [data, setData] = useState({ summary: {}, rows: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [sortBy, setSortBy] = useState("profit-desc");
  const [selected, setSelected] = useState(null);
  const canEdit = ["OWNER", "ADMIN"].includes(user?.role);
  const [manualEntry, setManualEntry] = useState(null);
  const [manualForm, setManualForm] = useState({ truckId: "", revenueDate: currentDate(), amount: "", description: "", notes: "" });

  async function load() {
    if (!canAccess) {
      setLoading(false);
      return;
    }
    const normalizedMonth = String(month || "").trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(normalizedMonth)) {
      setError("Pilih periode bulan yang valid.");
      setLoading(false);
      return;
    }
    setLoading(true); setError("");
    try { setData(await api(`/fleet-profitability?month=${encodeURIComponent(normalizedMonth)}`)); }
    catch (err) { setError(err.message); }
    finally { setLoading(false); }
  }
  // load follows the selected month and access state.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (canAccess) load(); }, [month, canAccess]);
  useLiveRefresh(load);
  const best = useMemo(() => [...data.rows].sort((a, b) => b.profit - a.profit)[0], [data.rows]);
  const sortedRows = useMemo(() => [...data.rows].sort((a, b) => {
    if (sortBy === "profit-asc") return a.profit - b.profit;
    if (sortBy === "margin-desc") return b.margin - a.margin;
    if (sortBy === "margin-asc") return a.margin - b.margin;
    if (sortBy === "trips-desc") return b.trips.total - a.trips.total;
    return b.profit - a.profit;
  }), [data.rows, sortBy]);
  function edit(row) { setEditing({ truckId: row.truck.id, plateNumber: row.truck.plateNumber, notes: "", ...row.fixedCosts }); }
  async function save(event) {
    event.preventDefault(); setSaving(true); setError("");
    try { await api("/fleet-profitability/fixed-costs", { method: "PUT", body: JSON.stringify({ ...editing, month }) }); setEditing(null); await load(); }
    catch (err) { setError(err.message); }
    finally { setSaving(false); }
  }

  function openManualRevenue(row) {
    setManualForm({ truckId: row.truck.id, revenueDate: currentDate(), amount: "", description: "", notes: "" });
    setManualEntry({ truckId: row.truck.id, plateNumber: row.truck.plateNumber });
  }

  async function saveManualRevenue(event) {
    event.preventDefault(); setSaving(true); setError("");
    try {
      await api("/fleet-profitability/manual-revenues", { method: "POST", body: JSON.stringify(manualForm) });
      setManualEntry(null); setSelected(null); await load();
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  }

  async function removeManualRevenue(id) {
    if (!(await confirmDialog({ title: "Hapus pendapatan manual", message: "Hapus pendapatan manual ini dari Profit Armada?", confirmLabel: "Hapus", destructive: true }))) return;
    setSaving(true); setError("");
    try { await api(`/fleet-profitability/manual-revenues/${id}`, { method: "DELETE" }); setSelected(null); await load(); }
    catch (err) { setError(err.message); }
    finally { setSaving(false); }
  }

  async function printReport() {
    setError("");
    try { await openPrintDocument(`/fleet-profitability?month=${encodeURIComponent(month)}&print=true`); }
    catch (err) { setError(err.message); }
  }

  if (!canAccess) return <main className="fp-page"><header className="fp-head"><div><span>Akses dibatasi</span><h1>Profit Armada</h1><p>Halaman ini hanya tersedia untuk Owner, Admin, dan Staff.</p></div></header></main>;

  return <main className="fp-page">
    <header className="fp-head"><div className="fp-head-copy"><span>Keuangan · analisis armada</span><h1>Profit Armada</h1><p>Pendapatan dan biaya trip masuk ke periode tanggal tiba di tujuan.</p></div><div className="fp-head-actions"><div className="fp-period-card"><FiCalendar/><label><small>Periode laporan</small><input type="month" value={month} onChange={event => setMonth(event.target.value)} /></label></div><button type="button" className="fp-print-button" onClick={printReport} disabled={loading}><FiPrinter/><span>Cetak Laporan</span></button></div></header>
    {error && <div className="fp-error">{error}</div>}
    <section className="fp-summary">
      <article className="revenue"><FiDollarSign/><small>Pendapatan</small><strong>{money(data.summary.revenue)}</strong><span>{data.summary.trips || 0} trip pada periode ini</span></article>
      <article className="cargo-loss"><FiAlertTriangle/><small>Kehilangan Muatan</small><strong>{money(data.summary.cargoLoss)}</strong><span>Selisih nilai rencana dan tiba</span></article>
      <article className="cost"><FiActivity/><small>Total Biaya</small><strong>{money(data.summary.totalCost)}</strong><span>Trip, armada, sparepart, dan tetap</span></article>
      <article className={`net ${(data.summary.profit || 0) < 0 ? "loss" : "profit"}`}><FiTrendingUp/><small>Laba Bersih</small><strong>{money(data.summary.profit)}</strong><span>Margin bersih {pct(data.summary.margin)}</span></article>
      <article className="best"><FiTruck/><small>Armada Terbaik</small><strong>{best?.truck.plateNumber || "—"}</strong><span>{best ? `${money(best.profit)} · margin ${pct(best.margin)}` : "Belum ada data"}</span></article>
    </section>
    <section className="fp-panel">
      <div className="fp-panel-head"><div className="fp-panel-title"><span>Performa armada</span><h2>Analisis per Truk</h2><p>Bandingkan pendapatan, biaya, margin, dan utilisasi seluruh armada.</p></div><div className="fp-panel-controls"><span className="fp-count"><FiTruck/> {sortedRows.length} armada</span><label>Urutkan<select value={sortBy} onChange={event => setSortBy(event.target.value)}><option value="profit-desc">Paling untung</option><option value="profit-asc">Paling rugi</option><option value="margin-desc">Margin tertinggi</option><option value="margin-asc">Margin terendah</option><option value="trips-desc">Trip terbanyak</option></select></label></div></div>
      {loading ? <LoadingState compact label="Menghitung profit armada" note="Merekonsiliasi pendapatan, biaya trip, dan sparepart…" rows={3} /> : !data.rows.length ? <div className="fp-state">Belum ada armada.</div> :
      <div className="fp-table-wrap"><table><colgroup><col className="fp-col-truck"/><col className="fp-col-trip"/><col className="fp-col-money"/><col className="fp-col-cost"/><col className="fp-col-money"/><col className="fp-col-margin"/><col className="fp-col-performance"/><col className="fp-col-actions"/></colgroup><thead><tr><th>Armada</th><th>Trip</th><th>Pendapatan</th><th>Biaya</th><th>Laba / Rugi</th><th>Margin</th><th>Kinerja</th><th className="fp-action-heading">Tindakan</th></tr></thead><tbody>
        {sortedRows.map(row => <tr key={row.truck.id} onClick={() => setSelected(row)} className="fp-clickable">
          <td><div className="fp-truck-cell"><span><FiTruck/></span><div><b>{row.truck.plateNumber}</b><small>{[row.truck.brand, row.truck.model].filter(Boolean).join(" ") || "Detail belum diisi"}</small></div></div></td>
          <td><b>{row.trips.total}</b><small>{row.trips.completed} selesai · {pct(row.completionRate)}</small></td>
          <td><b>{money(row.revenue)}</b><small>Kontribusi {pct(row.revenueContribution)}</small>{row.cargoLoss > 0 && <small style={{ color: "#bf3434" }}>Kehilangan {money(row.cargoLoss)}</small>}</td>
          <td><b>{money(row.totalCost)}</b><small>Rasio {pct(row.costRatio)}</small></td>
          <td className={row.profit < 0 ? "negative" : "positive"}><b>{money(row.profit)}</b><small>Biaya tetap {money(row.fixedTotal)}</small></td>
          <td><span className={`fp-badge ${row.health.toLowerCase()}`}>{pct(row.margin)}</span><Bar value={row.margin} tone={row.health === "LOSS" ? "red" : row.health === "WATCH" ? "yellow" : "green"}/></td>
          <td><b>{pct(row.utilizationRate)} utilisasi</b><Bar value={row.utilizationRate}/><small>{row.activeDays} hari aktif · BEP {row.breakEvenTrips ?? "—"} trip</small></td>
          <td className="fp-action-cell">{canEdit && <div className="fp-row-actions"><button className="fp-icon revenue" onClick={event => { event.stopPropagation(); openManualRevenue(row); }} title="Tambah pendapatan manual" aria-label={`Tambah pendapatan manual ${row.truck.plateNumber}`}><FiPlus/></button><button className="fp-icon" onClick={event => { event.stopPropagation(); edit(row); }} title="Atur biaya tetap" aria-label={`Atur biaya tetap ${row.truck.plateNumber}`}><FiEdit2/></button></div>}</td>
        </tr>)}
      </tbody></table></div>}
    </section>
    {selected && <div className="ms-dialog-overlay fp-overlay" onMouseDown={event => event.target === event.currentTarget && setSelected(null)}><section className="ms-dialog fp-detail-modal">
      <header><div className="fp-detail-heading"><span>Rincian laba / rugi</span><h2>{selected.truck.plateNumber}</h2><p>Rekonsiliasi lengkap periode {month}. Semua angka di bawah membentuk laba/rugi akhir.</p></div><div className="fp-detail-head-actions"><div className={`fp-detail-head-metric ${selected.profit < 0 ? "loss" : "profit"}`}><small>{selected.profit < 0 ? "RUGI BERSIH" : "LABA BERSIH"}</small><strong>{money(Math.abs(selected.profit))}</strong><span>Margin {pct(selected.margin)}</span></div><button type="button" onClick={() => setSelected(null)} aria-label="Tutup rincian"><FiX/></button></div></header>
      <div className="fp-detail-body">
        <div className="fp-detail-intro"><div><span>01</span><div><h3>Rekonsiliasi Keuangan</h3><p>Pendapatan dikurangi seluruh komponen biaya pada armada ini.</p></div></div><small>{selected.trips.total} trip · {selected.activeDays} hari aktif</small></div>
        <div className="fp-equation">
          <article><FiTrendingUp/><small>Pendapatan</small><strong>{money(selected.revenue)}</strong></article><i>−</i>
          <article><FiTrendingDown/><small>Pengeluaran Trip</small><strong>{money(selected.tripExpenses)}</strong></article><i>−</i>
          <article><FiFileText/><small>Pengeluaran Armada</small><strong>{money(selected.vehicleExpenses)}</strong></article><i>−</i>
          <article><FiActivity/><small>Sparepart</small><strong>{money(selected.spareParts)}</strong></article><i>−</i>
          <article><FiDollarSign/><small>Biaya Tetap</small><strong>{money(selected.fixedTotal)}</strong></article><i>=</i>
          <article className={selected.profit < 0 ? "loss" : "profit"}><small>Laba / Rugi</small><strong>{money(selected.profit)}</strong><b>{pct(selected.margin)}</b></article>
        </div>

        <div className="fp-detail-section"><div className="fp-detail-title"><div><FiTruck/><h3>Sumber Pendapatan & Biaya Armada</h3></div><span>{selected.tripDetails?.length || 0} sumber</span></div>
          <div className="fp-detail-table fp-trip-table" role="region" aria-label="Sumber Pendapatan dan Biaya Armada" tabIndex={0}>
          <table data-keep-table>
            <colgroup><col className="fp-trip-date"/><col className="fp-trip-route"/><col className="fp-trip-invoice"/><col className="fp-trip-revenue"/><col className="fp-trip-expense"/><col className="fp-trip-net"/></colgroup>
            <thead><tr><th>Tanggal tiba / Trip</th><th>Rute</th><th>Dasar Pendapatan</th><th>Pendapatan</th><th>Pengeluaran</th><th>Kontribusi Bersih</th></tr></thead><tbody>
            {(selected.tripDetails || []).map(trip => <tr key={trip.id}><td><b>{date(trip.date)}</b><small>{trip.purpose === "EMPTY_RETURN" ? "Kembali kosong" : trip.orderNo || "Tanpa nomor DO"}</small></td><td><b>{trip.fromText || "—"} → {trip.toText || "—"}</b><small>{trip.customerName || "Operasional internal"}</small></td><td>{trip.invoiceNumber ? <><b>{trip.invoiceNumber}</b><small>{pct(trip.allocationPercent)} dari invoice {money(trip.invoiceTotal)}{!trip.historical && trip.quantity != null ? ` · Tiba ${trip.quantity}/${trip.orderedQuantity || "?"} ${trip.unit || ""}` : trip.historical ? ` · ${trip.cargoName || "Muatan historis"} · ${Number(trip.quantity || 0).toLocaleString("id-ID")} ${trip.unit || ""}` : ""}</small>{trip.cargoLoss > 0 && <small style={{ color: "#bf3434" }}>Kehilangan {Math.max(0, Number(trip.plannedQuantity) - Number(trip.quantity)).toLocaleString("id-ID")} {trip.unit || ""} = {money(trip.cargoLoss)}</small>}</> : <><b>Tidak ada pendapatan</b><small>{trip.purpose === "EMPTY_RETURN" ? "Trip kembali kosong" : "Invoice belum terkirim"}</small></>}</td><td className="positive"><b>{money(trip.allocatedRevenue)}</b></td><td className={trip.expenseTotal ? "negative" : ""}><b>{money(trip.expenseTotal)}</b>{trip.expenses?.map(expense => <small key={expense.id}>{expense.reason}: {money(expense.amount)}</small>)}</td><td className={trip.netContribution < 0 ? "negative" : "positive"}><b>{money(trip.netContribution)}</b></td></tr>)}
            {!selected.tripDetails?.length && <tr><td colSpan="6" className="fp-none">Tidak ada pendapatan armada pada bulan ini.</td></tr>}
          </tbody></table></div>
        </div>

        <div className="fp-detail-columns">
          <div className="fp-detail-section"><div className="fp-detail-title"><div><FiDollarSign/><h3>Pendapatan Manual</h3></div><strong>{money(selected.directManualRevenue)}</strong></div><div className="fp-cost-list">{(selected.manualRevenueDetails || []).map(item => <div key={item.id}><span><b>{item.description}</b><small>{date(item.revenueDate)}{item.notes ? ` · ${item.notes}` : ""}{item.createdBy?.name ? ` · oleh ${item.createdBy.name}` : ""}</small></span><span className="fp-manual-revenue-amount"><strong>{money(item.amount)}</strong>{canEdit && <button type="button" disabled={saving} onClick={() => removeManualRevenue(item.id)} title="Hapus pendapatan manual"><FiTrash2/></button>}</span></div>)}{!selected.manualRevenueDetails?.length && <p>Belum ada pendapatan manual bulan ini.</p>}</div></div>
          <div className="fp-detail-section"><div className="fp-detail-title"><div><FiActivity/><h3>Pengeluaran Sparepart</h3></div><strong>{money(selected.spareParts)}</strong></div><div className="fp-cost-list">{(selected.sparePartDetails || []).map(part => <div key={part.id}><span><b>{part.isReturn ? `Pengembalian ${part.name}` : part.name}</b><small>{part.sku || "Tanpa SKU"}{part.quantity != null ? ` · ${part.quantity} ${part.unit || "unit"}` : ""} · {date(part.installedAt)}{part.maintenanceTitle ? ` · ${part.maintenanceTitle}` : ""}</small></span><strong>{money(part.cost)}</strong></div>)}{!selected.sparePartDetails?.length && <p>Belum ada biaya sparepart bulan ini.</p>}</div></div>
          <div className="fp-detail-section"><div className="fp-detail-title"><div><FiFileText/><h3>Pengeluaran Langsung Armada</h3></div><strong>{money(selected.vehicleExpenses)}</strong></div><div className="fp-cost-list">{(selected.vehicleExpenseDetails || []).map(item => <div key={item.id}><span><b>{item.reason}</b><small>{date(item.expenseDate)} · {item.status}</small></span><strong>{money(item.amount)}</strong></div>)}{!selected.vehicleExpenseDetails?.length && <p>Belum ada pengeluaran langsung armada bulan ini.</p>}</div></div>
          <div className="fp-detail-section"><div className="fp-detail-title"><div><FiFileText/><h3>Biaya Tetap Bulanan</h3></div><strong>{money(selected.fixedTotal)}</strong></div><div className="fp-cost-list">{Object.entries(labels).map(([key, label]) => <div key={key}><span>{label}</span><strong>{money(selected.fixedCosts?.[key])}</strong></div>)}</div></div>
        </div>
        <div className={`fp-result ${selected.profit < 0 ? "loss" : "profit"}`}><div><small>Perhitungan akhir</small><p>{money(selected.revenue)} − {money(selected.tripExpenses)} − {money(selected.vehicleExpenses)} − {money(selected.spareParts)} − {money(selected.fixedTotal)}</p></div><div><small>{selected.profit < 0 ? "RUGI" : "LABA"}</small><strong>{money(Math.abs(selected.profit))}</strong></div></div>
      </div>
    </section></div>}
    {editing && <div className="ms-dialog-overlay fp-overlay" onMouseDown={event => event.target === event.currentTarget && setEditing(null)}><form className="ms-dialog fp-modal" onSubmit={save}><header><div><span>Biaya bulanan</span><h2>{editing.plateNumber}</h2><p>Masukkan biaya tetap untuk periode {month}.</p></div><button type="button" onClick={() => setEditing(null)}><FiX/></button></header><div className="fp-fields">
      {Object.entries(labels).map(([key, label]) => <label key={key}>{label}<input type="number" min="0" step="1" value={editing[key]} onChange={event => setEditing({ ...editing, [key]: event.target.value })}/></label>)}
      <label className="wide">Catatan<textarea rows="3" value={editing.notes} onChange={event => setEditing({ ...editing, notes: event.target.value })} placeholder="Opsional" /></label>
    </div><footer><button type="button" className="secondary" onClick={() => setEditing(null)}>Batal</button><button disabled={saving}>{saving ? "Menyimpan…" : "Simpan Biaya"}</button></footer></form></div>}
    {manualEntry && <div className="ms-dialog-overlay fp-overlay" onMouseDown={event => event.target === event.currentTarget && setManualEntry(null)}><form className="ms-dialog fp-modal" onSubmit={saveManualRevenue}><header><div><span>Pendapatan manual</span><h2>{manualEntry.plateNumber}</h2><p>Catatan ini menambah pendapatan pada analisis Profit Armada.</p></div><button type="button" onClick={() => setManualEntry(null)}><FiX/></button></header><div className="fp-fields">
      <label>Tanggal pendapatan<input required type="date" value={manualForm.revenueDate} onChange={event => setManualForm({ ...manualForm, revenueDate: event.target.value })}/></label>
      <label>Nominal pendapatan<input required type="number" min="1" step="1" value={manualForm.amount} onChange={event => setManualForm({ ...manualForm, amount: event.target.value })} placeholder="0"/></label>
      <label className="wide">Sumber / keterangan<input required value={manualForm.description} onChange={event => setManualForm({ ...manualForm, description: event.target.value })} placeholder="Contoh: Pendapatan angkutan lama belum memiliki invoice"/></label>
      <label className="wide">Catatan<textarea rows="3" value={manualForm.notes} onChange={event => setManualForm({ ...manualForm, notes: event.target.value })} placeholder="Opsional"/></label>
    </div><footer><button type="button" className="secondary" onClick={() => setManualEntry(null)}>Batal</button><button disabled={saving}>{saving ? "Menyimpan…" : "Simpan Pendapatan"}</button></footer></form></div>}
  </main>;
}
