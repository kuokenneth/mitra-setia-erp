// Analitik Harga Sparepart — overview, sparepart detail (?item=) and supplier view (?supplier=).
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  FiActivity, FiArrowDownRight, FiBarChart2, FiBox, FiChevronDown, FiChevronRight, FiDollarSign, FiFilter, FiInfo, FiList, FiPackage, FiRefreshCw, FiRotateCcw, FiSettings, FiTarget, FiTrendingUp, FiTruck, FiX,
} from "react-icons/fi";
import useApi from "./priceAnalytics/useApi";
import SparepartSearch from "./priceAnalytics/SparepartSearch";
import ItemDetail from "./priceAnalytics/ItemDetail";
import SupplierView from "./priceAnalytics/SupplierView";
import Opportunities from "./priceAnalytics/Opportunities";
import SettingsDialog from "./priceAnalytics/SettingsDialog";
import { MonthlyBars, ShareList } from "./priceAnalytics/charts";
import { ChangeBadge, EmptyState, ErrorState, Kpi, Pagination, Panel, Segment, SkeletonRows } from "./priceAnalytics/ui";
import { CATEGORY_LABEL, PERIODS, dateLabel, periodRange, qty as fmtQty, query, rupiah } from "./priceAnalytics/format";
import "./PriceAnalytics.css";

const SORTS = [
  { value: "value", label: "Nilai pembelian tertinggi" },
  { value: "increase", label: "Kenaikan harga terbesar" },
  { value: "decrease", label: "Penurunan harga terbesar" },
  { value: "frequency", label: "Paling sering dibeli" },
  { value: "recent", label: "Pembelian terbaru" },
];
const DEFAULT_FILTERS = { period: "1y", ...periodRange("1y"), category: "", supplierId: "", direction: "", sort: "value" };

const VIEWS = [
  { key: "items", label: "Daftar sparepart", icon: <FiList aria-hidden="true" /> },
  { key: "trend", label: "Tren & supplier", icon: <FiBarChart2 aria-hidden="true" /> },
  { key: "savings", label: "Peluang hemat", icon: <FiTarget aria-hidden="true" /> },
];

function Overview({ meta, filters, setFilters, page, setPage, onOpenItem, onOpenSupplier, view, setView }) {
  const apiFilters = { from: filters.from, to: filters.to, category: filters.category, supplierId: filters.supplierId };
  const res = useApi(`/price-analytics/overview${query({ ...apiFilters, direction: filters.direction, sort: filters.sort, page, limit: 10 })}`);
  const data = res.data;
  const k = data?.kpis;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const update = (patch) => { setFilters((f) => ({ ...f, ...patch })); setPage(1); };
  const changed = ["category", "supplierId", "direction"].some((key) => filters[key]) || filters.period !== "1y" || filters.sort !== "value";
  const supplierName = (meta?.suppliers || []).find((s) => s.id === filters.supplierId)?.name;
  const chips = [
    filters.category && { key: "category", label: `Kategori: ${CATEGORY_LABEL[filters.category] || filters.category}` },
    filters.supplierId && { key: "supplierId", label: `Supplier: ${supplierName || "—"}` },
    filters.direction && { key: "direction", label: filters.direction === "up" ? "Harga naik" : "Harga turun" },
  ].filter(Boolean);
  const viewCount = { items: data?.pagination?.total, savings: k?.savingsCount };

  return (
    <>
      <section className="pa-stats" aria-label="Indikator harga pembelian" aria-busy={res.loading}>
        <Kpi icon={<FiBox />} label="Jenis sparepart" value={k?.itemCount.toLocaleString("id-ID")} loading={!k} detail={k ? `${k.transactionCount.toLocaleString("id-ID")} penerimaan barang` : " "} />
        <Kpi icon={<FiDollarSign />} label="Total nilai pembelian" value={k ? rupiah(k.totalValue) : ""} loading={!k} detail={k ? periodText(filters) : " "} />
        <Kpi icon={<FiTrendingUp />} label="Harga naik" tone="danger" value={k?.increasedCount.toLocaleString("id-ID")} loading={!k}
          detail={k ? <><FiArrowDownRight aria-hidden="true" /> {k.decreasedCount} turun</> : " "}
          onClick={k ? () => { update({ direction: "up", sort: "increase" }); setView("items"); } : undefined} />
        <Kpi icon={<FiActivity />} label="Potensi penghematan" tone="warn" value={k ? rupiah(k.potentialSavings) : ""} loading={!k}
          detail={k ? `${k.savingsCount} pembelian di atas referensi` : " "}
          onClick={k ? () => setView("savings") : undefined} />
        <Kpi icon={<FiTruck />} label="Supplier aktif" tone="info" value={k?.supplierCount.toLocaleString("id-ID")} loading={!k} />
      </section>

      <div className="pa-viewbar">
        <nav className="pa-viewtabs" role="tablist" aria-label="Tampilan analitik">
          {VIEWS.map(({ key, label, icon }) => (
            <button key={key} type="button" role="tab" id={`pa-view-${key}`} aria-selected={view === key} aria-controls="pa-view-panel" className={view === key ? "active" : ""} onClick={() => setView(key)}>
              {icon}<span>{label}</span>{viewCount[key] != null && <b>{viewCount[key].toLocaleString("id-ID")}</b>}
            </button>
          ))}
        </nav>
      </div>

      <section className="pa-filters" aria-label="Filter analitik">
        <div className="pa-filter-bar">
          <Segment options={PERIODS.slice(1)} value={filters.period} onChange={(key) => update({ period: key, ...periodRange(key) })} label="Periode cepat" />
          <div className="pa-daterange">
            <label className="pa-field"><span className="sr-only">Dari</span><input type="date" aria-label="Dari tanggal" value={filters.from} max={filters.to || undefined} onChange={(event) => update({ from: event.target.value, period: "custom" })} /></label>
            <span aria-hidden="true">–</span>
            <label className="pa-field"><span className="sr-only">Sampai</span><input type="date" aria-label="Sampai tanggal" value={filters.to} min={filters.from || undefined} onChange={(event) => update({ to: event.target.value, period: "custom" })} /></label>
          </div>
          <div className="pa-filter-actions">
            <button type="button" className={`pa-btn ${filtersOpen || chips.length ? "is-on" : ""}`} aria-expanded={filtersOpen} aria-controls="pa-filter-more" onClick={() => setFiltersOpen((o) => !o)}>
              <FiFilter aria-hidden="true" /> Filter{chips.length > 0 && <b className="pa-count">{chips.length}</b>}<FiChevronDown aria-hidden="true" className={`pa-caret ${filtersOpen ? "up" : ""}`} />
            </button>
            {changed && <button type="button" className="pa-btn ghost" onClick={() => { setFilters(DEFAULT_FILTERS); setPage(1); }}><FiRotateCcw aria-hidden="true" /> Reset</button>}
          </div>
        </div>
        <div id="pa-filter-more" className="pa-filter-more" hidden={!filtersOpen}>
          <label className="pa-field"><span>Kategori</span>
            <select value={filters.category} onChange={(event) => update({ category: event.target.value })}>
              <option value="">Semua kategori</option>
              {Object.entries(CATEGORY_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="pa-field"><span>Supplier</span>
            <select value={filters.supplierId} onChange={(event) => update({ supplierId: event.target.value })}>
              <option value="">Semua supplier</option>
              {(meta?.suppliers || []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label className="pa-field"><span>Arah harga</span>
            <select value={filters.direction} onChange={(event) => update({ direction: event.target.value })}>
              <option value="">Naik & turun</option>
              <option value="up">Harga naik</option>
              <option value="down">Harga turun</option>
            </select>
          </label>
        </div>
        {chips.length > 0 && (
          <div className="pa-chips" aria-label="Filter aktif">
            {chips.map((chip) => (
              <span key={chip.key} className="pa-filter-chip">{chip.label}<button type="button" aria-label={`Hapus filter ${chip.label}`} onClick={() => update({ [chip.key]: "" })}><FiX aria-hidden="true" /></button></span>
            ))}
          </div>
        )}
      </section>

      {res.error && !data ? <ErrorState message={res.error} onRetry={res.reload} /> : (
        <div id="pa-view-panel" role="tabpanel" aria-labelledby={`pa-view-${view}`}>
          {view === "items" && (
            <Panel title="Sparepart dalam periode" subtitle="Klik baris untuk melihat riwayat harga, grafik, dan perbandingan supplier."
              actions={<label className="pa-field pa-sort-field"><span>Urutkan</span>
                <select value={filters.sort} onChange={(event) => update({ sort: event.target.value })}>
                  {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
              </label>}>
              {!data ? <SkeletonRows rows={8} columns={6} /> : data.items.length === 0 ? (
                <div className="pa-pad"><EmptyState icon={<FiPackage />} title="Belum ada pembelian yang cocok dengan filter ini">Riwayat harga diambil dari barang PO yang sudah diterima. Ubah periode atau filter.</EmptyState></div>
              ) : (
                <div className={`pa-table-wrap ${res.loading ? "is-loading" : ""}`}>
                  <table className="pa-table pa-items-table">
                    <thead>
                      <tr>
                        <th>Sparepart</th>
                        <th className="num">Harga terakhir</th>
                        <th className="num">Perubahan</th>
                        <th className="num">Rata-rata</th>
                        <th className="num">Pembelian</th>
                        <th className="num">Total nilai</th>
                        <th aria-hidden="true" className="pa-chev-col" />
                      </tr>
                    </thead>
                    <tbody>
                      {data.items.map((row) => (
                        <tr key={row.key} className="is-clickable" tabIndex={0} onClick={() => onOpenItem(row.itemId)} onKeyDown={(event) => { if (event.key === "Enter") onOpenItem(row.itemId); }}>
                          <td data-label="Sparepart" className="pa-c-name"><span className="pa-item-cell"><b>{row.itemName}</b><small>{row.sku}{row.brand ? ` · ${row.brand}` : ""}{row.partNumber ? ` · ${row.partNumber}` : ""}</small></span></td>
                          <td data-label="Harga terakhir" className="num pa-c-price"><b>{rupiah(row.latestPrice)}</b><small className="pa-sub">{row.latestSupplierName} · {dateLabel(row.latestDate, false)}</small></td>
                          <td data-label="Perubahan" className="num pa-c-change"><ChangeBadge value={row.change} size="sm" title={row.previousPrice != null ? `Sebelumnya ${rupiah(row.previousPrice)}` : undefined} /></td>
                          <td data-label="Rata-rata" className="num pa-c-avg">{rupiah(row.averagePrice)}<small className="pa-unit">/{row.unit}</small></td>
                          <td data-label="Pembelian" className="num pa-c-buys">{row.transactionCount}×<small className="pa-sub">{fmtQty(row.qty)} {row.unit} · {row.supplierCount} supplier</small></td>
                          <td data-label="Total nilai" className="num pa-c-total"><b>{rupiah(row.amount)}</b></td>
                          <td aria-hidden="true" className="pa-chev-col"><FiChevronRight /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="pa-panel-foot"><Pagination pagination={data?.pagination} onPage={setPage} label="sparepart" /></div>
            </Panel>
          )}

          {view === "trend" && (
            <div className="pa-trend-grid">
              <Panel title="Nilai pembelian per bulan" subtitle={periodText(filters)}>
                <div className="pa-pad">{data ? <MonthlyBars months={data.monthly} /> : <div className="pa-skel" style={{ height: 150 }} />}</div>
              </Panel>
              <Panel title="Supplier dengan nilai terbesar" subtitle="Klik supplier untuk membuka analitiknya.">
                <div className="pa-pad">{data ? <ShareList rows={data.topSuppliers} onOpen={onOpenSupplier} /> : <SkeletonRows rows={4} columns={1} />}</div>
              </Panel>
            </div>
          )}

          {view === "savings" && <Opportunities filters={apiFilters} onOpenItem={onOpenItem} />}

          {data && (data.quality.notInvoiced > 0 || data.quality.excluded?.NO_PRICE > 0) && (
            <p className="pa-note">
              <FiInfo aria-hidden="true" />
              <span>
                {data.quality.notInvoiced > 0 && <>{data.quality.notInvoiced} harga sementara. </>}
                {data.quality.excluded?.NO_PRICE > 0 && <>{data.quality.excluded.NO_PRICE} tanpa harga, dikecualikan.</>}
              </span>
            </p>
          )}
        </div>
      )}
    </>
  );
}

function periodText(filters) {
  if (!filters.from && !filters.to) return "Seluruh riwayat";
  return `${filters.from ? dateLabel(filters.from) : "Awal"} – ${filters.to ? dateLabel(filters.to) : "sekarang"}`;
}

export default function PriceAnalytics() {
  const [params, setParams] = useSearchParams();
  const itemId = params.get("item");
  const supplierId = params.get("supplier");
  const meta = useApi("/price-analytics/meta");
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [page, setPage] = useState(1);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsOverride, setSettingsOverride] = useState(null);
  const settings = settingsOverride || meta.data?.settings;

  useEffect(() => {
    document.querySelector(".erp-content")?.scrollTo?.({ top: 0 });
    window.scrollTo({ top: 0 });
  }, [itemId, supplierId]);

  const view = VIEWS.some((v) => v.key === params.get("view")) ? params.get("view") : "items";
  const setView = (key) => setParams(key === "items" ? {} : { view: key }, { replace: true });
  const openItem = (id) => setParams({ item: id });
  const openSupplier = (id) => setParams({ supplier: id });
  const back = () => { if (window.history.length > 1) window.history.back(); else setParams({}); };

  return (
    <div className="pa-page" data-keep-table>
      {!itemId && !supplierId && (
        <header className="pa-head">
          <div className="pa-head-copy">
            <h1>Analitik Harga Sparepart</h1>
            <p>Pantau harga beli, perubahan harga, dan peluang hemat dari pembelian yang sudah diterima.</p>
          </div>
          <div className="pa-head-tools">
            <button type="button" className="pa-icon-btn" onClick={meta.reload} aria-label="Muat ulang" title="Muat ulang"><FiRefreshCw className={meta.loading ? "spin" : ""} /></button>
            {meta.data?.canEditSettings && settings && <button type="button" className="pa-btn" onClick={() => setSettingsOpen(true)}><FiSettings /> Ambang peringatan</button>}
          </div>
          <div className="pa-hero">
            <SparepartSearch onSelect={(item) => openItem(item.id)} />
          </div>
        </header>
      )}

      {itemId ? (
        <ItemDetail key={itemId} itemId={itemId} onBack={back} onSelectItem={openItem} onOpenSupplier={openSupplier} />
      ) : supplierId ? (
        <SupplierView key={supplierId} supplierId={supplierId} onBack={back} onOpenItem={openItem} />
      ) : meta.error && !meta.data ? (
        <ErrorState message={meta.error} onRetry={meta.reload} />
      ) : (
        <Overview meta={meta.data} filters={filters} setFilters={setFilters} page={page} setPage={setPage} onOpenItem={openItem} onOpenSupplier={openSupplier} view={view} setView={setView} />
      )}

      {settingsOpen && settings && (
        <SettingsDialog settings={settings} onClose={() => setSettingsOpen(false)} onSaved={(saved) => { setSettingsOverride(saved); setSettingsOpen(false); meta.reload(); }} />
      )}
    </div>
  );
}
