import { Fragment, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FiChevronRight, FiDownload, FiFileText, FiInfo, FiPrinter, FiTruck } from "react-icons/fi";
import { api, API_BASE, getAccessToken, openPrintDocument } from "../api";
import { openProtectedFile } from "../components/ProtectedFile";
import { Button, Modal, SelectField } from "../ui";
import "./VehicleExpenses.css";
import { useMitraPageContext } from "../mitra/mitraContext";

const route = "/expenses/vehicle";
const statusLabels = { SUBMITTED: "Diajukan", PAID: "Dibayar", APPROVED: "Disetujui" };
const currency = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 2, minimumFractionDigits: 0 });
const number = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 1 });
const months = Array.from({ length: 12 }, (_, index) => new Intl.DateTimeFormat("id-ID", { month: "long" }).format(new Date(2020, index, 1)));
const colors = ["#127349", "#367cab", "#a96b20", "#7259a3", "#458371", "#a54658", "#657a37", "#4c6683"];

function rupiah(amount) {
  return amount == null ? "Harga belum tersedia" : currency.format(amount);
}

function truckType(truck) {
  return [truck.brand, truck.model].filter(Boolean).join(" ");
}

function TruckPicker({ trucks, value, onChange }) {
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase().replaceAll(/\s/g, "");
  const matches = trucks.filter(truck =>
    `${truck.plateNumber} ${truckType(truck)}`.toLowerCase().replaceAll(/\s/g, "").includes(term)
  );
  const selected = trucks.find(truck => truck.id === value);
  const choices = selected && !matches.some(truck => truck.id === value) ? [selected, ...matches] : matches;

  return <div className="ve-truck-filter">
    <label className="ui-field ve-truck-select">
      <span className="ui-field__label">Nomor Polisi (BK)</span>
      <SelectField value={value} disabled={!trucks.length} onChange={event => {
        onChange(event.target.value);
        setSearch("");
      }}>
        {!trucks.length && <option value="">Belum ada kendaraan</option>}
        {choices.map(truck => <option key={truck.id} value={truck.id}>
          {[truck.plateNumber, truckType(truck)].filter(Boolean).join(" · ")}
        </option>)}
      </SelectField>
    </label>
    <input className="ui-input" type="search" aria-label="Cari nomor polisi" placeholder="Cari nomor polisi…" value={search}
      disabled={!trucks.length} onChange={event => setSearch(event.target.value)} />
    {term && !matches.length && <small role="status">Nomor polisi tidak ditemukan.</small>}
  </div>;
}

function ReportSelect({ label, value, onChange, children }) {
  return <label className="ui-field"><span className="ui-field__label">{label}</span>
    <SelectField value={value} onChange={event => onChange(event.target.value)}>{children}</SelectField>
  </label>;
}

function BarChart({ data, label }) {
  const max = Math.max(1, ...data.map(item => Math.abs(item.total)));
  return <div className="ve-chart-scroll" tabIndex={0} aria-label={label}>
    <ol className="ve-bars">
      {data.map(({ key, caption, total }) => <li key={key} title={`${caption} · ${rupiah(total)}`} className={total && Math.abs(total) === max ? "is-peak" : total ? "" : "is-zero"}>
        <span className="ve-sr">{rupiah(total)}</span>
        <div aria-hidden="true" className={`ve-bar-track${total < 0 ? " is-negative" : ""}`}>
          <i style={{ height: `${Math.abs(total) / max * 100}%` }} />
        </div>
        <small>{caption}</small>
      </li>)}
    </ol>
  </div>;
}

function Composition({ categories, label }) {
  const positive = categories.filter(item => item.total > 0);
  const total = positive.reduce((sum, item) => sum + item.total, 0);
  const stops = positive.map((item, index) => {
    const start = positive.slice(0, index).reduce((sum, entry) => sum + entry.total, 0) / total * 100;
    const end = start + item.total / total * 100;
    return `${colors[index % colors.length]} ${start}% ${end}%`;
  });
  return <div className="ve-comp">
    {total > 0 && <div className="ve-donut" aria-hidden="true" style={{ backgroundImage: `conic-gradient(${stops.join(",")})` }} />}
    <p className="ve-comp-top">{positive.length ? <>Terbesar <strong>{label(positive[0].category)}</strong> · {rupiah(positive[0].total)}</> : "Belum ada kategori dengan nilai positif."}</p>
    <ul className="ve-legend">
      {categories.map(({ category, total: value }, index) => <li key={category}>
        <i style={{ background: value > 0 ? colors[index % colors.length] : "var(--ui-border, #d8e4dc)" }} />
        <span>{label(category)}</span><strong>{rupiah(value)}</strong>
      </li>)}
    </ul>
    {categories.some(item => item.total < 0) && <small>Diagram menampilkan kategori bernilai positif. Retur tercantum pada daftar.</small>}
  </div>;
}

function Transactions({ report, hideEmpty, setHideEmpty, label, showDetail, showProof }) {
  let index = 0;
  const visible = report.days.filter(day => !hideEmpty || day.rows.length);
  return <section className="ve-panel ve-transactions" aria-labelledby="ve-trx-title">
    <div className="ve-panel-head">
      <div><h2 id="ve-trx-title">Rincian transaksi</h2><p>{report.count} transaksi · total {rupiah(report.total)}</p></div>
      <label className="ve-checkbox"><input type="checkbox" checked={hideEmpty} onChange={event => setHideEmpty(event.target.checked)} /> Sembunyikan tanggal kosong</label>
    </div>
    <div className="ve-table-scroll" tabIndex={0} role="region" aria-label="Tabel pengeluaran bulanan">
      <table className="ve-table" data-keep-table>
        <thead><tr>{["No.", "Tanggal", "Nomor transaksi", "Kategori", "Keterangan", "Jumlah (Rp)", "Sumber transaksi", "Status", "Bukti transaksi", "Aksi"].map(heading =>
          <th key={heading} scope="col" className={heading === "Jumlah (Rp)" ? "ve-money" : undefined}>{heading}</th>)}</tr></thead>
        <tbody>
          {visible.map(day => <Fragment key={day.date}>
            {day.rows.length ? day.rows.map(row => <tr key={`${row.id}-${row.category}`} className="ve-row">
              <td className="ve-c-no">{++index}</td><td className="ve-c-date">{day.date}</td><td className="ve-c-number">{row.number}</td><td className="ve-c-cat"><span className="ve-cat">{label(row.category)}</span></td>
              <td className="ve-c-desc">{row.description}</td><td className="ve-money ve-c-amount">{rupiah(row.amount)}</td><td className="ve-c-source">{row.source}</td>
              <td className="ve-c-status">{statusLabels[row.status] ? <span className={`ve-status is-${String(row.status).toLowerCase()}`}>{statusLabels[row.status]}</span> : "—"}</td>
              <td className="ve-c-proof">{row.proofUrl ? <Button size="sm" onClick={() => showProof(row)}>Buka bukti</Button> : <span className="ve-dash">—</span>}</td>
              <td className="ve-c-action"><Button size="sm" onClick={() => showDetail(row)}>Lihat detail</Button></td>
            </tr>) : <tr className="ve-empty-day"><td>—</td><td>{day.date}</td><td colSpan={3}>Tidak ada pengeluaran</td><td className="ve-money">{rupiah(0)}</td><td colSpan={4}>—</td></tr>}
            {day.rows.length > 0 && <tr className="ve-subtotal"><th scope="row" colSpan={5}>Subtotal {day.date}</th><td className="ve-money">{rupiah(day.total)}</td><td colSpan={4} /></tr>}
          </Fragment>)}
          {!visible.length && <tr className="ve-none"><td colSpan={10}>Tidak ada pengeluaran sesuai filter.</td></tr>}
        </tbody>
        <tfoot><tr><th scope="row" colSpan={5}>Grand total bulanan</th><td className="ve-money">{rupiah(report.total)}</td><td colSpan={4} /></tr></tfoot>
      </table>
    </div>
  </section>;
}

async function downloadReport(path, format, month) {
  const token = getAccessToken();
  const res = await fetch(`${API_BASE}${path}`, { credentials: "include", headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new Error(`Ekspor gagal (${res.status}).`);
  const url = URL.createObjectURL(await res.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `pengeluaran-per-mobil-${month}.${format}`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export default function VehicleExpenses() {
  const [options, setOptions] = useState(null);
  const [period, setPeriod] = useState("");
  const [truckId, setTruckId] = useState("");
  const [view, setView] = useState("cash");
  const [category, setCategory] = useState("");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [hideEmpty, setHideEmpty] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState("");
  const [detail, setDetail] = useState(null);
  const [optionsAttempt, retryOptions] = useState(0);
  useMitraPageContext({ filters: { ...(truckId ? { truckId } : {}), view, ...(category ? { category } : {}) }, dateRange: /^\d{4}-\d{2}$/.test(period) ? { month: period } : {} });
  const [reportAttempt, retryReport] = useState(0);
  const activeView = options?.views.find(item => item.id === view);
  const label = categoryId => activeView?.categories.find(item => item.value === categoryId)?.label || categoryId;
  const [year, month] = period.split("-");
  const query = new URLSearchParams({ truckId, month: period, view, category, q: search }).toString();
  const report = result?.query === query ? result.data : null;
  const previousPeriod = report?.trend.at(-2)?.month;
  const loading = Boolean(truckId && period && (result?.query !== query || q.trim() !== search));
  const reportError = !loading && result?.query === query ? result.error : "";

  useEffect(() => {
    const control = new AbortController();
    api(`${route}/options`, { signal: control.signal }).then(data => {
      if (control.signal.aborted) return;
      if (!Array.isArray(data.trucks) || !Array.isArray(data.years) ||
          !Array.isArray(data.views) || !data.views.length ||
          !data.views.every(item => Array.isArray(item.categories)) ||
          !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(data.month)) {
        throw new Error("Filter laporan belum tersedia dari server.");
      }
      setOptions(data);
      setPeriod(data.month);
      setTruckId(data.trucks[0]?.id || "");
      setView(data.views.find(item => item.id === "cash")?.id ?? data.views[0].id);
    }).catch(err => { if (!control.signal.aborted) setError(err.message); });
    return () => control.abort();
  }, [optionsAttempt]);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);

  useEffect(() => {
    if (!truckId || !period) return undefined;
    const control = new AbortController();
    api(`${route}?${query}`, { signal: control.signal }).then(data => {
      if (control.signal.aborted) return;
      if (!data.truck || !Array.isArray(data.days) || !Array.isArray(data.trend) || !Array.isArray(data.categories)) {
        throw new Error("Data laporan belum tersedia dari server.");
      }
      setResult({ query, data });
    }).catch(err => {
      if (!control.signal.aborted) setResult({ query, error: err.message });
    });
    return () => control.abort();
  }, [query, truckId, period, reportAttempt]);

  function showProof(row) {
    openProtectedFile(row.proofUrl).catch(err => setError(err.message));
  }

  async function exportReport(format) {
    setExporting(format);
    setError("");
    const suffix = `?${query}&hideEmpty=${Number(hideEmpty)}`;
    try {
      if (format === "print") await openPrintDocument(`${route}/print${suffix}`);
      else await downloadReport(`${route}/${format === "xlsx" ? "excel" : "pdf"}${suffix}`, format, period);
    } catch (err) {
      setError(err.message);
    } finally {
      setExporting("");
    }
  }

  return <div className="ve-page">
    <header className="ve-head">
      <div className="ve-head-copy">
        <h1>Pengeluaran per Mobil</h1>
        <p>Laporan bulanan biaya per kendaraan: tren, komposisi kategori, dan rincian transaksi.</p>
      </div>
      <div className="ve-head-actions">
        <Button disabled={!report || loading || !!exporting} loading={exporting === "xlsx"} icon={<FiDownload />} onClick={() => exportReport("xlsx")}>Export Excel</Button>
        <Button disabled={!report || loading || !!exporting} loading={exporting === "pdf"} icon={<FiFileText />} onClick={() => exportReport("pdf")}>Export PDF</Button>
        <Button variant="primary" disabled={!report || loading || !!exporting} loading={exporting === "print"} icon={<FiPrinter />} onClick={() => exportReport("print")}>Print Laporan</Button>
      </div>
    </header>
    {(error || reportError) && <div className="ve-error" role="alert">
      <p>{error || reportError}</p>
      {!options && <Button onClick={() => { setError(""); retryOptions(attempt => attempt + 1); }}>Muat ulang filter</Button>}
      {reportError && <Button onClick={() => { setError(""); setResult(null); retryReport(attempt => attempt + 1); }}>Muat ulang laporan</Button>}
    </div>}
    {options && <section className="ve-panel ve-filter-panel" aria-label="Filter laporan">
      <div className="ve-filters">
        <TruckPicker trucks={options.trucks} value={truckId} onChange={setTruckId} />
        <ReportSelect label="Bulan" value={month} onChange={value => setPeriod(`${year}-${value}`)}>
          {months.map((name, index) => <option key={name} value={String(index + 1).padStart(2, "0")}>{name}</option>)}
        </ReportSelect>
        <ReportSelect label="Tahun" value={year} onChange={value => setPeriod(`${value}-${month}`)}>
          {[...new Set([...options.years, Number(year)])].sort((a, b) => b - a)
            .map(value => <option key={value}>{value}</option>)}
        </ReportSelect>
        <ReportSelect label="Jenis laporan" value={view} onChange={value => { setView(value); setCategory(""); }}>
          {options.views.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </ReportSelect>
        <ReportSelect label="Kategori Pengeluaran" value={category} onChange={setCategory}>
          <option value="">Semua kategori</option>
          {activeView?.categories.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
        </ReportSelect>
        <label className="ui-field ve-search-field"><span className="ui-field__label">Pencarian</span>
          <input type="search" className="ui-input" placeholder="Keterangan, nomor, atau barang" maxLength={160} value={q} onChange={event => setQ(event.target.value)} />
        </label>
      </div>
      {activeView?.note && <p className="ve-note"><FiInfo aria-hidden="true" /> {activeView.note}</p>}
    </section>}
    {!options && !error && <p className="ve-status-line" role="status">Memuat filter laporan…</p>}
    {options && !options.trucks.length && <section className="ve-panel ve-pad"><p>Belum ada kendaraan yang bisa ditampilkan.</p></section>}
    {loading && <p className="ve-status-line" role="status">Memuat laporan…</p>}
    {!loading && report && <>
      <section className="ve-panel ve-summary" aria-label="Ringkasan kendaraan">
        <div className="ve-identity">
          <span className="ve-truck-icon" aria-hidden="true"><FiTruck /></span>
          <div>
            <h2>{report.truck.plateNumber}</h2>
            <div className="ve-identity-meta">
              <span>Tipe kendaraan <strong>{truckType(report.truck) || "—"}</strong></span>
              <span>Supir aktif <strong>{report.truck.driver || "—"}</strong></span>
              <span>Periode <strong>{months[Number(month) - 1]} {year}</strong></span>
            </div>
          </div>
        </div>
        <div className="ve-stats">
          <div className="ve-stat is-main"><span>Bulan terpilih</span><strong>{rupiah(report.total)}</strong></div>
          {previousPeriod
            ? <button type="button" className="ve-stat is-link" onClick={() => { setPeriod(previousPeriod); setHideEmpty(true); }}><span>Bulan sebelumnya</span><strong>{rupiah(report.previous)}</strong><small>Lihat transaksi bulan sebelumnya <FiChevronRight aria-hidden="true" /></small></button>
            : <div className="ve-stat"><span>Bulan sebelumnya</span><strong>{rupiah(report.previous)}</strong></div>}
          <div className="ve-stat"><span>Perubahan bulanan</span><strong className={report.change > 0 ? "is-up" : report.change < 0 ? "is-down" : undefined}>{report.change == null ? "—" : `${report.change > 0 ? "+" : ""}${number.format(report.change)}%`}</strong>{report.change == null && <small>Total bulan sebelumnya Rp0</small>}</div>
          <div className="ve-stat"><span>Jumlah transaksi</span><strong>{number.format(report.count)}</strong></div>
          <div className="ve-stat"><span>Rata-rata per hari kalender</span><strong>{rupiah(report.average)}</strong></div>
        </div>
      </section>
      {report.unpriced > 0 && <p className="ve-warning" role="status">{report.unpriced} transaksi belum memiliki harga dan tidak masuk total.</p>}
      <div className="ve-charts">
        <section className="ve-panel ve-daily" aria-label="Pengeluaran harian">
          <div className="ve-panel-head"><div><h2>Pengeluaran harian</h2><p>{months[Number(month) - 1]} {year}</p></div></div>
          <div className="ve-pad">
            <BarChart label="Grafik harian" data={report.days.map(day => ({ key: day.date, caption: Number(day.date.slice(-2)), total: day.total }))} />
          </div>
        </section>
        <section className="ve-panel" aria-label="Pengeluaran enam bulan">
          <div className="ve-panel-head"><div><h2>Pengeluaran enam bulan</h2><p>Tren total per bulan</p></div></div>
          <div className="ve-pad">
            <BarChart label="Grafik enam bulan" data={report.trend.map(item => ({
              key: item.month, caption: `${months[Number(item.month.slice(-2)) - 1].slice(0, 3)} '${item.month.slice(2, 4)}`, total: item.total,
            }))} />
          </div>
        </section>
        <section className="ve-panel ve-composition" aria-label="Komposisi kategori">
          <div className="ve-panel-head"><div><h2>Komposisi kategori</h2><p>Pembagian biaya bulan ini</p></div></div>
          <div className="ve-pad"><Composition categories={report.categories} label={label} /></div>
        </section>
      </div>
      <Transactions report={report} hideEmpty={hideEmpty} setHideEmpty={setHideEmpty} label={label} showDetail={setDetail} showProof={showProof} />
    </>}
    <Modal open={!!detail} onClose={() => setDetail(null)} title={detail?.number || "Detail transaksi"}>
      {detail && <>
        <dl className="ve-detail">
          {[
            ["Tanggal", detail.date], ["Kategori", label(detail.category)], ["Keterangan", detail.description],
            ["Jumlah", rupiah(detail.amount)], ["Sumber", detail.source], ["Catatan", detail.notes],
            ["Servis", detail.maintenance?.title],
            ["Status", statusLabels[detail.status] || detail.status],
          ].filter(([, value]) => value).map(([field, value]) => <div key={field}><dt>{field}</dt><dd>{value}</dd></div>)}
        </dl>
        <div className="ve-actions">
          {detail.proofUrl && <Button onClick={() => showProof(detail)}>Buka bukti</Button>}
          {detail.trip && <Link to={`/trips/${detail.trip.id}`}>Lihat perjalanan {detail.trip.tripNo}</Link>}

        </div>
      </>}
    </Modal>
  </div>;
}
