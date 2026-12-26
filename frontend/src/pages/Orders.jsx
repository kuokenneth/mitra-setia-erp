// src/pages/Orders.jsx - Corporate Minimalist Design
import { useEffect, useMemo, useRef, useState } from "react";
import { API_BASE, api, getAccessToken, uploadFiles } from "../api";
import { useAuth } from "../AuthContext";
import { useLiveRefresh } from "../liveUpdates";
import { useNavigate } from "react-router-dom";
import { FiArrowRight, FiCalendar, FiDownload, FiFileText, FiMapPin, FiPackage, FiPlus, FiRefreshCw, FiSearch, FiTrash2, FiUploadCloud, FiX } from "react-icons/fi";
import { openProtectedFile, ProtectedImage } from "../components/ProtectedFile";
import LoadingState, { LoadingMini } from "../components/LoadingState";
import { Pagination } from "../ui/primitives";
import "./OrdersRedesign.css";
import "./OrdersOverrides.css";
import "./OrdersModalRedesign.css";
import "./OrdersProgress.css";
import useDialogLifecycle from "../components/useDialogLifecycle";

const PAGE_SIZE = 20;

//////////////////////
// THEME - CORPORATE MINIMALIST
//////////////////////

const BRAND = {
  primary: "#107948",
  primaryDark: "#0d6039",
  primaryLight: "#159b5c",
  secondary: "#f4f7fa",
  accent: "#d1ebdf",
  text: "#1A1A1A",
  textLight: "#4A4A4A",
  textMuted: "#6B7280",
  white: "#FFFFFF",
  border: "#E5E7EB",
  warning: "#F59E0B",
  warningBg: "#FFFBEB",
  success: "#10b96a",
  successBg: "#ecfdf5",
  danger: "#EF4444",
  dangerBg: "#FEF2F2",
  info: "#3B82F6",
  infoBg: "#EFF6FF",
};

//////////////////////
// HELPERS
//////////////////////

function fmtDate(d) {
  if (!d) return "-";
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return "-";
  const dd = String(dt.getDate()).padStart(2, "0");
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const yy = dt.getFullYear();
  return `${dd}/${mm}/${yy}`;
}

//////////////////////
// UI COMPONENTS
//////////////////////

function StatusBadge({ status }) {
  const s = String(status || "").toUpperCase();
  const map = {
    COMPLETED: { bg: BRAND.successBg, fg: BRAND.success },
    IN_PROGRESS: { bg: BRAND.accent, fg: BRAND.primary },
    CONFIRMED: { bg: BRAND.infoBg, fg: BRAND.info },
    CANCELLED: { bg: "#F3F4F6", fg: BRAND.textMuted },
    DRAFT: { bg: BRAND.secondary, fg: BRAND.textLight },
  };
  const c = map[s] || { bg: "#F3F4F6", fg: BRAND.textMuted };

  return (
    <span
      style={{
        padding: "6px 12px",
        borderRadius: 4,
        background: c.bg,
        color: c.fg,
        fontWeight: 600,
        fontSize: 12,
        textTransform: "none",
        letterSpacing: "0.3px",
      }}
    >
      {s.replaceAll("_", " ") || "—"}
    </span>
  );
}

function Button({ variant = "secondary", children, icon: Icon, ...props }) {
  const styles = {
    primary: {
      background: BRAND.primary,
      color: BRAND.white,
      border: "none",
    },
    secondary: {
      background: BRAND.white,
      color: BRAND.textLight,
      border: `1px solid ${BRAND.border}`,
    },
  };

  const baseStyle = {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    padding: "10px 16px",
    borderRadius: 6,
    fontWeight: 500,
    fontSize: 14,
    cursor: props.disabled ? "not-allowed" : "pointer",
    transition: "all 0.2s ease",
    opacity: props.disabled ? 0.6 : 1,
    ...styles[variant],
  };

  return (
    <button
      style={baseStyle}
      onMouseEnter={(e) => {
        if (!props.disabled) {
          e.currentTarget.style.transform = "translateY(-1px)";
          e.currentTarget.style.boxShadow = "0 4px 12px rgba(0,0,0,0.1)";
        }
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.transform = "translateY(0)";
        e.currentTarget.style.boxShadow = "none";
      }}
      {...props}
    >
      {Icon && <Icon size={16} />}
      {children}
    </button>
  );
}

function Card({ children, style = {} }) {
  return (
    <div
      style={{
        background: BRAND.white,
        borderRadius: 8,
        border: `1px solid ${BRAND.border}`,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

function Input({ ...props }) {
  return (
    <input
      style={{
        width: "100%",
        height: 44,
        padding: "0 14px",
        borderRadius: 6,
        border: `1px solid ${BRAND.border}`,
        outline: "none",
        fontSize: 14,
        fontWeight: 500,
        color: BRAND.text,
        background: BRAND.white,
        transition: "border-color 0.2s ease",
        boxSizing: "border-box",
      }}
      onFocus={(e) => (e.target.style.borderColor = BRAND.primary)}
      onBlur={(e) => (e.target.style.borderColor = BRAND.border)}
      {...props}
    />
  );
}

function Select({ children, ...props }) {
  return (
    <select
      style={{
        width: "100%",
        height: 44,
        padding: "0 14px",
        paddingRight: 36,
        borderRadius: 6,
        border: `1px solid ${BRAND.border}`,
        outline: "none",
        fontSize: 14,
        fontWeight: 500,
        color: BRAND.text,
        background: BRAND.white,
        appearance: "none",
        backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' fill='%236B7280' viewBox='0 0 16 16'%3E%3Cpath d='M8 11L3 6h10l-5 5z'/%3E%3C/svg%3E")`,
        backgroundRepeat: "no-repeat",
        backgroundPosition: "right 12px center",
        cursor: "pointer",
        boxSizing: "border-box",
      }}
      {...props}
    >
      {children}
    </select>
  );
}

function MasterLocationPicker({ label, locations, locationId, text, onChange, excludeId, placeholder }) {
  const [open, setOpen] = useState(false);
  const needle = String(text || "").trim().toLocaleLowerCase("id-ID");
  const options = locations.filter((location) => location.id !== excludeId && (!needle || [location.name, location.address, location.type].some((value) => String(value || "").toLocaleLowerCase("id-ID").includes(needle)))).slice(0, 8);
  return (
    <label className="orders-location-picker">
      <span>{label}</span>
      <div className={locationId ? "selected" : ""}>
        <FiMapPin />
        <input value={text} onFocus={() => setOpen(true)} onBlur={() => window.setTimeout(() => setOpen(false), 150)} onChange={(event) => { onChange({ id: null, name: event.target.value }); setOpen(true); }} placeholder={placeholder} autoComplete="off" />
        {locationId && <b>Master</b>}
      </div>
      {open && (
        <section>
          {options.length ? options.map((location) => (
            <button key={location.id} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => { onChange({ id: location.id, name: location.name }); setOpen(false); }}>
              <FiMapPin />
              <span><strong>{location.name}</strong><small>{location.address || location.type} · Radius {location.radiusM} m</small></span>
            </button>
          )) : <p>Lokasi tidak ditemukan di Master Lokasi.</p>}
        </section>
      )}
    </label>
  );
}

function Modal({ open, title, subtitle, onClose, children, width = 860, className = "" }) {
  const { dialogRef, titleId } = useDialogLifecycle(open, onClose);
  if (!open) return null;
  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0, 0, 0, 0.4)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
        zIndex: 9999,
      }}
      className={`ms-dialog-overlay orders-v3-modal-overlay${className ? ` ${className}-overlay` : ""}`}
      onMouseDown={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`ms-dialog orders-v3-modal ${className}`}
        style={{
          width: "100%",
          maxWidth: width,
          background: BRAND.white,
          borderRadius: 12,
          boxShadow: "0 20px 60px rgba(0,0,0,0.2)",
          overflow: "hidden",
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div
          className="ms-dialog-head orders-v3-modal-head"
          style={{
            padding: "16px 20px",
            borderBottom: `1px solid ${BRAND.border}`,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
          }}
        >
          <div>
            <h3 id={titleId} style={{ margin: 0, fontSize: 18, fontWeight: 600, color: BRAND.text }}>{title}</h3>
            {subtitle && <p style={{ margin: "4px 0 0", fontSize: 13, color: BRAND.textMuted }}>{subtitle}</p>}
          </div>
          <button className="orders-v3-modal-close" type="button" onClick={onClose} aria-label="Tutup"><FiX /></button>
        </div>
        <div className="orders-v3-modal-body" style={{ padding: 20, maxHeight: "calc(100vh - 160px)", overflow: "auto" }}>{children}</div>
      </div>
    </div>
  );
}

export default function Orders() {
  const { user } = useAuth();
  const role = user?.role || "UNKNOWN";
  const allowed = !user?.operationsWeightOnly && ["OWNER", "ADMIN", "STAFF"].includes(role);
  const nav = useNavigate();

  const [items, setItems] = useState([]);
  const searchRequestRef = useRef({ id: 0, controller: null });
  const [locations, setLocations] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [showCustomerForm, setShowCustomerForm] = useState(false);
  const [customerSaving, setCustomerSaving] = useState(false);
  const [newCustomer, setNewCustomer] = useState({ name: "", phone: "", address: "", cargoLossTolerancePercent: "0" });
  const [exporting, setExporting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");

  // Filters
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("VISIBLE");
  const [customer, setCustomer] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [page, setPage] = useState(1);

  // Create Order modal
  const [showCreate, setShowCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createErr, setCreateErr] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState("");

  const [form, setForm] = useState({
    customerId: "",
    customerName: "",
    deliveryOrderNo: "",
    spkNo: "",
    cargoName: "",
    cargoCategory: "FERTILIZER",
    qty: "",
    unit: "",
    fromText: "",
    toText: "",
    pickupLocationId: "",
    destinationLocationId: "",
    plannedAt: "",
    notes: "",
  });

  const [proofs, setProofs] = useState([]);

  const statusOptions = useMemo(() => ["VISIBLE", "", "DRAFT", "CONFIRMED", "IN_PROGRESS", "COMPLETED", "BILLED", "CANCELLED"], []);

  function buildQuery() {
    const params = new URLSearchParams();
    if (q.trim()) params.set("q", q.trim());
    if (customer.trim()) params.set("customer", customer.trim());
    if (status === "VISIBLE") params.set("statuses", "CONFIRMED,IN_PROGRESS,COMPLETED");
    else if (status === "BILLED") params.set("billing", "billed");
    else if (status) params.set("status", status);
    if (dateFrom) params.set("dateFrom", new Date(dateFrom).toISOString());
    if (dateTo) {
      const end = new Date(dateTo);
      end.setHours(23, 59, 59, 999);
      params.set("dateTo", end.toISOString());
    }
    const qs = params.toString();
    return qs ? `?${qs}` : "";
  }

  async function exportOrders() {
    setExporting(true);
    setErr("");
    try {
      const token = getAccessToken();
      const response = await fetch(`${API_BASE}/orders/export${buildQuery()}`, {
        credentials: "include",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!response.ok || !response.headers.get("content-type")?.includes("spreadsheetml.sheet")) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.error || "Gagal mengekspor pesanan angkut");
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "pesanan-angkut.xlsx";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setErr(error.message);
    } finally {
      setExporting(false);
    }
  }

  async function load() {
    const requestId = searchRequestRef.current.id + 1;
    searchRequestRef.current.controller?.abort();
    const controller = new AbortController();
    searchRequestRef.current = { id: requestId, controller };
    try {
      setErr("");
      setLoading(true);
      const data = await api(`/orders${buildQuery()}`, { signal: controller.signal });
      if (searchRequestRef.current.id !== requestId) return;
      setItems(data?.items || []);
    } catch (e) {
      if (e?.name === "AbortError") return;
      setErr(e?.message || "Gagal memuat orders");
    } finally {
      if (searchRequestRef.current.id === requestId) setLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(load, q.trim() || customer.trim() ? 140 : 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, status, customer, dateFrom, dateTo]);
  useEffect(() => {
    let active = true;
    Promise.all([user?.operationsWeightOnly ? { items: [] } : api("/operational-locations"), api("/customers")]).then(([locationData, customerData]) => { if (active) { setLocations((locationData.items || []).filter((location) => location.isActive)); setCustomers(customerData.items || []); } }).catch((error) => { if (active) setErr(error.message || "Gagal memuat data master"); });
    return () => { active = false; };
  }, []);
  useLiveRefresh(load);

  const visibleItems = useMemo(() => items
    .filter((order) => status === "BILLED" ? order.fullyBilled : !order.fullyBilled)
    .sort((a, b) => Number(b.status === "IN_PROGRESS") - Number(a.status === "IN_PROGRESS")), [items, status]);
  const pageCount = Math.max(1, Math.ceil(visibleItems.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageItems = visibleItems.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const summary = useMemo(() => ({
    total: visibleItems.length,
    draft: visibleItems.filter((order) => order.status === "DRAFT").length,
    active: visibleItems.filter((order) => ["CONFIRMED", "IN_PROGRESS"].includes(order.status)).length,
    completed: visibleItems.filter((order) => order.status === "COMPLETED").length,
    unprocessedKg: visibleItems.reduce((sum, order) => {
      if (["COMPLETED", "CANCELLED"].includes(order.status)) return sum;
      const unit = String(order.unit || "").trim().toUpperCase();
      const remaining = Number(order.qtyRemaining);
      if (!Number.isFinite(remaining) || remaining <= 0) return sum;
      if (unit === "TON") return sum + remaining * 1000;
      return unit === "KG" ? sum + remaining : sum;
    }, 0),
  }), [visibleItems]);

  function resetCreate() {
    setCreateErr("");
    setForm({
      customerId: "",
      customerName: "",
      deliveryOrderNo: "",
      spkNo: "",
      cargoName: "",
      cargoCategory: "FERTILIZER",
      qty: "",
      unit: "",
      fromText: "",
      toText: "",
      pickupLocationId: "",
      destinationLocationId: "",
      plannedAt: "",
      notes: "",
    });
    setProofs([]);
  }

  function update(k, v) {
    setForm((f) => ({ ...f, [k]: v }));
  }

  async function createCustomer() {
    try {
      setCustomerSaving(true); setCreateErr("");
      const created = await api("/customers", { method: "POST", body: JSON.stringify(newCustomer) });
      setCustomers(items => [...items, created].sort((a, b) => a.name.localeCompare(b.name, "id")));
      setForm(current => ({ ...current, customerId: created.id, customerName: created.name }));
      setNewCustomer({ name: "", phone: "", address: "", cargoLossTolerancePercent: "0" }); setShowCustomerForm(false);
    } catch (error) { setCreateErr(error.message || "Gagal menambah customer"); }
    finally { setCustomerSaving(false); }
  }

  function removeProof(idx) {
    setProofs((p) => p.filter((_, i) => i !== idx));
  }

  async function createOrder(statusToSave) {
    try {
      setCreateErr("");
      setCreating(true);

      const payload = {
        customerId: form.customerId,
        customerName: form.customerName || null,
        deliveryOrderNo: form.deliveryOrderNo.trim(),
        spkNo: form.spkNo.trim(),
        cargoName: form.cargoName || null,
        cargoCategory: form.cargoCategory,
        qty: form.cargoCategory === "MATERIAL" || !form.qty ? null : Number(form.qty),
        unit: form.cargoCategory === "MATERIAL" || !form.unit ? null : form.unit,
        fromText: form.fromText || null,
        toText: form.toText || null,
        pickupLocationId: form.pickupLocationId || null,
        destinationLocationId: form.destinationLocationId || null,
        plannedAt: form.plannedAt ? new Date(form.plannedAt).toISOString() : null,
        notes: form.notes || null,
        status: statusToSave,
        proofs,
      };

      const order = await api("/orders", {
        method: "POST",
        body: JSON.stringify(payload),
      });

      setShowCreate(false);
      resetCreate();
      await load();
      nav(`/orders/${order.id}`);
    } catch (e) {
      setCreateErr(e?.message || "Gagal membuat order");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="orders-v3-page" data-testid="orders-page">
      <header className="orders-v3-head">
        <div><span>Order control</span><h1 data-testid="orders-title">Pesanan</h1><p>Kelola permintaan angkutan, pembagian trip, dan surat jalan dari satu tempat.</p></div>
        {allowed ? <div className="orders-v3-head-actions"><button type="button" className="orders-v3-customer-create" disabled={exporting || loading || !visibleItems.length} onClick={exportOrders}><FiDownload /> {exporting ? "Menyiapkan…" : "Export Excel"}</button><button className="orders-v3-customer-create" onClick={() => { setCreateErr(""); setNewCustomer({ name: "", phone: "", address: "" }); setShowCustomerForm(true); }}><FiPlus /> Customer</button><button className="orders-v3-create" onClick={() => { resetCreate(); setShowCreate(true); }} data-testid="new-order-btn"><FiPlus /> Pesanan Baru</button></div> : <span className="orders-v3-readonly">Akses hanya-baca</span>}
      </header>

      <section className="orders-v3-summary">
        <article><span><FiFileText /></span><div><small>Total pesanan</small><strong>{summary.total}</strong><p>Hasil sesuai filter</p></div></article>
        <article><span><FiPackage /></span><div><small>Draft</small><strong>{summary.draft}</strong><p>Belum dikonfirmasi</p></div></article>
        <article className="active"><span><FiRefreshCw /></span><div><small>Sedang diproses</small><strong>{summary.active}</strong><p>Confirmed & in progress</p></div></article>
        <article className="done"><span><FiArrowRight /></span><div><small>Selesai</small><strong>{summary.completed}</strong><p>Pesanan completed</p></div></article>
        <article className="orders-v3-unprocessed">
          <span><FiPackage /></span>
          <div>
            <small>Total belum diproses</small>
            <strong>{loading ? "…" : `${summary.unprocessedKg.toLocaleString("id-ID", { maximumFractionDigits: 3 })} kg`}</strong>
            <p>Muatan belum dibuatkan trip</p>
          </div>
        </article>
      </section>

      {err && <div className="orders-v3-error">{err}</div>}

      <section className="orders-v3-tools" onChange={() => setPage(1)}>
        <label className="orders-v3-search"><FiSearch /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari pesanan, DO, SPK, tujuan, atau muatan…" data-testid="search-input" />{loading && <LoadingMini />}</label>
        <Select value={status} onChange={(e) => setStatus(e.target.value)} data-testid="status-filter">{statusOptions.map((value) => <option key={value || "ALL"} value={value}>{value === "VISIBLE" ? "Aktif & selesai" : value === "BILLED" ? "Sudah ditagih" : value ? value.replaceAll("_", " ") : "Semua status"}</option>)}</Select>
        <Input value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="Nama customer" />
        <span className={`date-placeholder-wrap ${dateFrom ? "has-value" : ""}`} data-placeholder="Dari tanggal"><Input className="tablet-date-input" aria-label="Tanggal mulai" type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} /></span>
        <span className={`date-placeholder-wrap ${dateTo ? "has-value" : ""}`} data-placeholder="Sampai tanggal"><Input className="tablet-date-input" aria-label="Tanggal selesai" type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} /></span>
        <button className="orders-v3-reset" onClick={() => { setQ(""); setStatus("VISIBLE"); setCustomer(""); setDateFrom(""); setDateTo(""); setPage(1); }} disabled={loading}><FiX /> Reset</button>
      </section>

      <section className="orders-v3-board">
        <header><div><span>Daftar operasional</span><h2>Pesanan Aktif & Riwayat</h2></div><b>{summary.total} pesanan</b></header>
        <div className="orders-v3-columns" aria-hidden="true"><span>Pesanan & Customer</span><span>Rute Pengiriman</span><span>Muatan & Jadwal</span><span>Dokumen</span></div>
        <div className="orders-v3-list">
          {loading && !visibleItems.length && <LoadingState label="Memuat pesanan" note="Menyiapkan alokasi, rute, dan progres terbaru…" rows={3} compact />}
          {!visibleItems.length && !loading && <div className="orders-v3-empty"><FiFileText /><strong>Tidak ada pesanan ditemukan</strong><p>Coba ubah kata pencarian atau filter yang digunakan.</p></div>}
          {pageItems.map((order) => {
            const customerName = order.customer?.name || order.customerName || "Tanpa customer";
            const total = order.qty != null ? Number(order.qty) : null;
            const remaining = order.qtyRemaining != null ? Number(order.qtyRemaining) : null;
            const allocated = total == null ? null : Math.max(0, total - (remaining ?? total));
            const delivered = Number(order.qtyDelivered || 0);
            const inProgress = Number(order.qtyInProgress || 0);
            const completed = Math.max(0, Number(order.qtyTripped ?? allocated) - inProgress);
            const completedPercent = total > 0 ? Math.min(100, Math.max(0, (completed / total) * 100)) : 0;
            const billed = Math.min(delivered, Math.max(0, Number(order.qtyBilled || 0)));
            const readyToBill = order.fullyBilled ? 0 : (order.qtyReadyToBill ?? Math.max(0, delivered - billed));
            const billedPercent = total > 0 ? Math.min(completedPercent, billed / total * 100) : 0;
            const inProgressPercent = total > 0 ? Math.min(100 - completedPercent, Math.max(0, (inProgress / total) * 100)) : 0;
            const unit = order.unit || "";
            return <article key={order.id} role="link" tabIndex={0} aria-label={`Buka pesanan ${order.orderNo}`} onKeyDown={event => { if (event.key === "Enter") nav(`/orders/${order.id}`); }} onClick={() => nav(`/orders/${order.id}`)} data-testid={`order-row-${order.id}`}>
              <div className="orders-v3-identity"><StatusBadge status={order.status} /><div className="orders-v3-primary-do"><small>NO. DO</small><h3>{order.deliveryOrderNo || "DO belum tersedia"}</h3></div><p>{customerName}</p><div className="orders-v3-docrefs"><span><b>ID pesanan</b>{order.orderNo}</span><span><b>SPK</b>{order.spkNo || "—"}</span></div><small>Dibuat oleh {order.createdBy?.name || order.createdBy?.email || "Data lama"}</small></div>
              <div className="orders-v3-route"><span><FiMapPin /></span><div><small>Rute pengiriman</small><p><b>{order.fromText || "Asal belum diisi"}</b><FiArrowRight /><b>{order.toText || "Tujuan belum diisi"}</b></p></div></div>
              <div className="orders-v3-meta">
                <div className="orders-v3-load"><FiPackage /><span><small>Progres muatan</small>{total == null ? <><strong>{order.cargoName || "Muatan material"}</strong><em>Jumlah mengikuti faktur muatan</em></> : <><strong>{completed.toLocaleString("id-ID")} dari {total.toLocaleString("id-ID")} {unit} selesai</strong><i><b className="billed" style={{ width: `${billedPercent}%` }} /><b className="completed" style={{ width: `${completedPercent - billedPercent}%` }} /><b className="processing" style={{ width: `${inProgressPercent}%` }} /></i><em>{order.qtyBilled == null ? <span className="orders-progress-completed">{completed} {unit} selesai</span> : <><span className="orders-progress-billed">{billed} {unit} masuk tagihan</span><span className="orders-progress-completed">{readyToBill} {unit} selesai · belum ditagih</span></>}{order.qtyCargoLoss > 0 && <span>Susut {order.qtyCargoLoss.toLocaleString("id-ID")} {unit}</span>}{inProgress > 0 && <span className="orders-progress-processing">{inProgress} {unit} sedang diproses</span>}<span>{remaining ?? Math.max(0, total - allocated)} {unit} belum dibuatkan trip</span></em></>}</span></div>
                <div><FiCalendar /><span><small>Rencana</small><strong>{fmtDate(order.plannedAt)}</strong></span></div>
              </div>
              <div className="orders-v3-counts"><span><b>{order._count?.trips ?? 0}</b> Trip</span><span><b>{order._count?.proofs ?? 0}</b> Bukti</span></div>
            </article>;
          })}
        </div>
        {pageCount > 1 && <Pagination page={currentPage} pageCount={pageCount} total={summary.total} onPage={setPage} label="pesanan" />}
      </section>

      <Modal open={showCustomerForm} title="Customer Baru" subtitle="Tambahkan perusahaan agar dapat dipilih pada pesanan dan Trip Tunggal." onClose={() => !customerSaving && setShowCustomerForm(false)} width={560} className="orders-v3-customer-modal">
        {createErr && <div className="orders-v3-error">{createErr}</div>}
        <div className="orders-customer-modal-fields"><label>Nama perusahaan<Input value={newCustomer.name} onChange={e => setNewCustomer(value => ({ ...value, name: e.target.value }))} placeholder="Contoh: PT Madina Agro Lestari"/></label><label>Nomor telepon <small>Opsional</small><Input value={newCustomer.phone} onChange={e => setNewCustomer(value => ({ ...value, phone: e.target.value }))} placeholder="Contoh: 061 123456"/></label><label>Alamat penagihan <small>Opsional</small><Input value={newCustomer.address} onChange={e => setNewCustomer(value => ({ ...value, address: e.target.value }))} placeholder="Alamat yang dicantumkan pada invoice"/></label><label>Toleransi susut (%)<Input type="number" min="0" max="100" step="0.01" value={newCustomer.cargoLossTolerancePercent} onChange={e => setNewCustomer(value => ({ ...value, cargoLossTolerancePercent: e.target.value }))} placeholder="Contoh: 0,5"/><small>Muatan tetap ditagih penuh jika susut masih dalam persentase ini.</small></label></div>
        <div className="orders-v3-modal-actions"><Button variant="secondary" onClick={() => setShowCustomerForm(false)} disabled={customerSaving}>Batal</Button><Button variant="primary" onClick={createCustomer} disabled={customerSaving || !newCustomer.name.trim()}>{customerSaving ? "Menyimpan…" : "Simpan Customer"}</Button></div>
      </Modal>

      {/* Create Order Modal */}
      <Modal
        open={showCreate}
        title="Pesanan Baru"
        subtitle="Lengkapi informasi customer, muatan, rute, dan jadwal pengiriman."
        onClose={() => !creating && setShowCreate(false)}
        className="orders-v3-create-modal"
      >
        {createErr && (
          <div
            style={{
              marginBottom: 16,
              padding: 12,
              borderRadius: 6,
              background: BRAND.dangerBg,
              color: BRAND.danger,
              fontWeight: 500,
              fontSize: 14,
            }}
          >
            {createErr}
          </div>
        )}

        <div className="orders-v3-form-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
          <div>
            <label style={{ display: "block", marginBottom: 6, fontSize: 13, fontWeight: 500, color: BRAND.textMuted }}>
              Customer / perusahaan
            </label>
            <select required value={form.customerId} onChange={(e) => { const selected = customers.find(item => item.id === e.target.value); setForm(current => ({ ...current, customerId: e.target.value, customerName: selected?.name || "" })); }} style={{ width: "100%", height: 42, border: `1px solid ${BRAND.border}`, borderRadius: 8, padding: "0 10px", background: "white" }}><option value="">Pilih customer</option>{customers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
          </div>

          <div className="orders-v3-document-numbers" style={{ gridColumn: "1 / -1", display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
            <div><label style={{ display: "block", marginBottom: 6, fontSize: 13, fontWeight: 500, color: BRAND.textMuted }}>Nomor DO (Delivery Order) <b style={{ color: BRAND.danger }}>*</b></label><Input required value={form.deliveryOrderNo} onChange={(e) => update("deliveryOrderNo", e.target.value)} placeholder="Contoh: DO-2026-00125" /></div>
            <div><label style={{ display: "block", marginBottom: 6, fontSize: 13, fontWeight: 500, color: BRAND.textMuted }}>Nomor SPK <b style={{ color: BRAND.danger }}>*</b></label><Input required value={form.spkNo} onChange={(e) => update("spkNo", e.target.value)} placeholder="Contoh: SPK-LOG-2026-078" /></div>
          </div>

          <div style={{ gridColumn: "1 / -1" }}>
            <label style={{ display: "block", marginBottom: 6, fontSize: 13, fontWeight: 500, color: BRAND.textMuted }}>
              Jenis angkutan
            </label>
            <div className="orders-v3-category" style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
              {[
                { value: "FERTILIZER", label: "Pupuk", note: "Berat wajib diisi" },
                { value: "CANGKANG", label: "Cangkang", note: "Berat wajib diisi" },
                { value: "MATERIAL", label: "Material / Ambang", note: "Berat dari faktur muatan" },
              ].map((option) => {
                const active = form.cargoCategory === option.value;
                return <button className={active ? "active" : ""} key={option.value} type="button" onClick={() => setForm((current) => ({ ...current, cargoCategory: option.value, ...(option.value === "MATERIAL" ? { qty: "", unit: "" } : {}) }))} style={{ padding: "12px 14px", borderRadius: 8, border: `1px solid ${active ? BRAND.primary : BRAND.border}`, background: active ? BRAND.accent : BRAND.white, color: BRAND.text, textAlign: "left", cursor: "pointer" }}><div style={{ fontWeight: 700, fontSize: 14 }}>{option.label}</div><div style={{ marginTop: 3, fontSize: 12, color: active ? BRAND.primary : BRAND.textMuted }}>{option.note}</div></button>;
              })}
            </div>
          </div>

          <div>
            <label style={{ display: "block", marginBottom: 6, fontSize: 13, fontWeight: 500, color: BRAND.textMuted }}>
              Nama barang / material
            </label>
            <Input value={form.cargoName} onChange={(e) => update("cargoName", e.target.value)} placeholder="Contoh: Pupuk NPK" />
          </div>

          <div>
            <label style={{ display: "block", marginBottom: 6, fontSize: 13, fontWeight: 500, color: BRAND.textMuted }}>
              Berat / jumlah {form.cargoCategory === "FERTILIZER" ? "(wajib)" : "(diisi dari faktur)"}
            </label>
            <Input type="number" disabled={form.cargoCategory === "MATERIAL"} value={form.qty} onChange={(e) => update("qty", e.target.value)} placeholder={form.cargoCategory === "MATERIAL" ? "Diisi dari faktur muatan" : "Contoh: 25"} />
          </div>

          <div>
            <label style={{ display: "block", marginBottom: 6, fontSize: 13, fontWeight: 500, color: BRAND.textMuted }}>
              Satuan {form.cargoCategory === "FERTILIZER" ? "(wajib)" : ""}
            </label>
            <Input disabled={form.cargoCategory === "MATERIAL"} value={form.unit} onChange={(e) => update("unit", e.target.value)} placeholder={form.cargoCategory === "MATERIAL" ? "Diisi dari faktur muatan" : "TON / M3 / UNIT"} />
          </div>

          <MasterLocationPicker label="Lokasi muat" locations={locations} locationId={form.pickupLocationId} text={form.fromText} excludeId={form.destinationLocationId} placeholder="Cari lokasi muat dari Master Lokasi…" onChange={(location) => setForm((current) => ({ ...current, pickupLocationId: location.id || "", fromText: location.name }))} />

          <MasterLocationPicker label="Tujuan bongkar" locations={locations} locationId={form.destinationLocationId} text={form.toText} excludeId={form.pickupLocationId} placeholder="Cari tujuan dari Master Lokasi…" onChange={(location) => setForm((current) => ({ ...current, destinationLocationId: location.id || "", toText: location.name }))} />

          <div>
            <label style={{ display: "block", marginBottom: 6, fontSize: 13, fontWeight: 500, color: BRAND.textMuted }}>
              Tanggal rencana
            </label>
            <Input type="date" value={form.plannedAt} onChange={(e) => update("plannedAt", e.target.value)} />
          </div>

          <div style={{ gridColumn: "1 / -1" }}>
            <label style={{ display: "block", marginBottom: 6, fontSize: 13, fontWeight: 500, color: BRAND.textMuted }}>
              Catatan / instruksi khusus
            </label>
            <textarea
              style={{
                width: "100%",
                minHeight: 100,
                padding: 14,
                borderRadius: 6,
                border: `1px solid ${BRAND.border}`,
                outline: "none",
                fontSize: 14,
                fontWeight: 500,
                color: BRAND.text,
                resize: "none",
                fontFamily: "inherit",
                boxSizing: "border-box",
              }}
              value={form.notes}
              onChange={(e) => update("notes", e.target.value)}
              placeholder="Tambahkan instruksi untuk pengiriman ini…"
            />
          </div>
        </div>

        {/* Bukti Upload */}
        <div className="orders-v3-upload" style={{ marginTop: 20 }}>
          <div style={{ fontWeight: 600, marginBottom: 10, color: BRAND.text }}>Upload Bukti — Gambar / PDF</div>

          {uploadErr && (
            <div style={{ marginBottom: 10, color: BRAND.danger, fontWeight: 500, fontSize: 14 }}>{uploadErr}</div>
          )}

          <div style={{ borderRadius: 10, border: `1.5px dashed ${uploading ? BRAND.primary : "#b1dec9"}`, background: "linear-gradient(135deg, #f7f9fb 0%, #eef2f6 100%)", overflow: "hidden" }}>
          <label style={{ display: "flex", alignItems: "center", gap: 14, padding: "16px 18px", cursor: creating || uploading ? "not-allowed" : "pointer", opacity: creating ? 0.65 : 1, borderBottom: proofs.length ? `1px solid ${BRAND.border}` : "none" }}>
            <span style={{ width: 42, height: 42, borderRadius: 10, display: "grid", placeItems: "center", flex: "0 0 auto", color: BRAND.primary, background: BRAND.white, boxShadow: "0 3px 10px rgba(16,121,72,.10)" }}><FiUploadCloud size={21}/></span>
            <span style={{ display: "grid", gap: 3 }}>
              <strong style={{ fontSize: 14, color: BRAND.text }}>{uploading ? "Sedang mengunggah..." : "Pilih gambar atau PDF"}</strong>
              <span style={{ fontSize: 12, color: BRAND.textMuted }}>Bisa memilih beberapa file · maksimal 15 MB per file</span>
            </span>
            <input
              type="file" multiple accept="image/*,application/pdf" disabled={creating || uploading}
              onChange={async (e) => {
                try {
                  setUploadErr("");
                  const files = Array.from(e.target.files || []);
                  if (!files.length) return;

                  setUploading(true);
                  const uploaded = await uploadFiles(files);

                  setProofs((p) => [
                    ...p,
                    ...uploaded.map((u) => ({
                      url: u.url,
                      fileName: u.fileName,
                      mimeType: u.mimeType,
                      size: u.size,
                    })),
                  ]);

                  e.target.value = "";
                } catch (err) {
                  setUploadErr(err?.message || "Gagal mengunggah");
                } finally {
                  setUploading(false);
                }
              }}
              style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
            />
          </label>

          {proofs.length > 0 && (
            <div style={{ padding: 12, display: "flex", flexWrap: "wrap", gap: 10, overflow: "hidden" }}>
              {proofs.map((p, idx) => {
                const isPdf =
                  String(p.mimeType || "").includes("pdf") || String(p.url || "").toLowerCase().includes(".pdf");

                return (
                  <div
                    key={`${p.url}-${idx}`}
                    style={{
                      display: "grid",
                      gap: 8,
                      padding: 8,
                      width: 190,
                      maxWidth: "100%",
                      boxSizing: "border-box",
                      minWidth: 0,
                      overflow: "hidden",
                      borderRadius: 10,
                      border: `1px solid ${BRAND.border}`,
                      background: BRAND.white,
                      boxShadow: "0 4px 14px rgba(17, 24, 39, .06)",
                    }}
                  >
                    {isPdf ? (
                      <div style={{ height: 112, display: "grid", placeItems: "center", gap: 4, borderRadius: 8, background: "#f2f5f8" }}>
                        <FiFileText size={30} color={BRAND.primary}/>
                        <div>
                          <button type="button" onClick={() => openProtectedFile(p.url).catch((e) => setErr(e.message))} style={{ border: 0, background: "transparent", cursor: "pointer", fontSize: 12, color: BRAND.primary, fontWeight: 600 }}>Buka PDF</button>
                        </div>
                      </div>
                    ) : (
                      <ProtectedImage url={p.url} alt={p.fileName || "Bukti pesanan"} style={{ display: "block", width: "100%", height: 112, objectFit: "cover", borderRadius: 8, background: BRAND.secondary }} />
                    )}
                    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 30px", alignItems: "center", gap: 8, padding: "2px 2px 1px 4px", minWidth: 0 }}>
                      <div title={p.fileName || "Bukti"} style={{ minWidth: 0, maxWidth: "100%", fontWeight: 500, fontSize: 12, color: BRAND.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.fileName || "Bukti"}</div>
                      <button type="button" title="Hapus" aria-label={`Hapus ${p.fileName || "bukti"}`} onClick={() => removeProof(idx)} disabled={creating || uploading} style={{ width: 30, height: 30, flex: "0 0 auto", display: "grid", placeItems: "center", border: "none", borderRadius: 8, color: BRAND.danger, background: "#FEF2F2", cursor: "pointer" }}><FiTrash2 size={14}/></button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {proofs.length === 0 && (
            <div style={{ padding: "0 18px 14px", fontSize: 12, color: BRAND.textMuted }}>Belum ada bukti yang diunggah.</div>
          )}
          </div>
        </div>

        {/* Actions */}
        <div className="orders-v3-modal-actions" style={{ marginTop: 24, display: "flex", justifyContent: "flex-end", gap: 12 }}>
          <Button variant="secondary" onClick={() => !creating && setShowCreate(false)} disabled={creating}>
            Batal
          </Button>
          <Button variant="secondary" onClick={() => createOrder("DRAFT")} disabled={creating || !form.deliveryOrderNo.trim() || !form.spkNo.trim()}>
            {creating ? "Menyimpan..." : "Simpan Draft"}
          </Button>
          <Button variant="primary" onClick={() => createOrder("CONFIRMED")} disabled={creating || !form.deliveryOrderNo.trim() || !form.spkNo.trim()}>
            {creating ? "Menyimpan..." : "Konfirmasi Pesanan"}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
