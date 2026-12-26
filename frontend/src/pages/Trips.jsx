import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../AuthContext";
import { useNavigate } from "react-router-dom";
import { FiActivity, FiAlertTriangle, FiCalendar, FiCheckCircle, FiChevronDown, FiChevronLeft, FiChevronRight, FiClock, FiDollarSign, FiExternalLink, FiMapPin, FiMessageSquare, FiNavigation, FiPackage, FiPhone, FiPlus, FiSearch, FiTool, FiTruck, FiUser, FiX } from "react-icons/fi";
import { api } from "../api";
import { useLiveRefresh } from "../liveUpdates";
import LoadingState, { LoadingMini } from "../components/LoadingState";
import "./TripsRedesign.css";
import "./TripSingle.css";
import "./TripCreateMenu.css";
const statusLabel = {
  PLANNED: "Direncanakan",
  DISPATCHED: "Berangkat",
  ARRIVED: "Tunggu bukti timbangan",
  COMPLETED: "Selesai",
  CANCELLED: "Dibatalkan"
};

const cargoCategoryLabel = value => ({
  FERTILIZER: "Pupuk",
  CANGKANG: "Cangkang",
  MATERIAL: "Ambang / Material",
  AMBANG: "Ambang / Material",
})[String(value || "").toUpperCase()] || "Muatan";
const statusColor = {
  PLANNED: {
    color: "#475569",
    background: "#F1F5F9"
  },
  DISPATCHED: {
    color: "#B45309",
    background: "#FFF3D6"
  },
  ARRIVED: {
    color: "#1D4ED8",
    background: "#EFF6FF"
  },
  COMPLETED: {
    color: "#0f6d41",
    background: "#eefbf5"
  },
  CANCELLED: {
    color: "#B91C1C",
    background: "#FEF2F2"
  }
};
const CONTROL_STAGES = [{
  key: "PLANNED",
  label: "Belum bergerak",
  note: "Menunggu GPS mendeteksi jalan",
  icon: FiClock
}, {
  key: "TO_PICKUP",
  label: "Menuju lokasi muat",
  note: "Perjalanan kosong",
  icon: FiNavigation
}, {
  key: "AT_PICKUP",
  label: "Proses muat",
  note: "Di dalam radius lokasi muat",
  icon: FiPackage
}, {
  key: "TO_DESTINATION",
  label: "Mengantar muatan",
  note: "Menuju tujuan bongkar",
  icon: FiTruck
}, {
  key: "SERVICE_AT_BASE",
  label: "Kembali ke base",
  note: "Perlu tindakan operator",
  icon: FiAlertTriangle,
  warning: true
}, {
  key: "AT_DESTINATION",
  label: "Tunggu bukti timbangan",
  note: "Isi berat bongkar saat memilih Selesaikan Trip",
  icon: FiMapPin
}];
const ACTION_OPTIONS = [{
  value: "HANDLE",
  label: "Tangani warning",
  icon: FiCheckCircle,
  note: "Tetapkan PIC dan rencana tindak lanjut"
}, {
  value: "SEND_FUNDS",
  label: "Kirim dana",
  icon: FiDollarSign,
  note: "Masuk otomatis ke pengeluaran trip"
}, {
  value: "REPORT_ISSUE",
  label: "Catat kendala",
  icon: FiTool,
  note: "Kerusakan, antrean, atau hambatan lapangan"
}, {
  value: "CONTACT_DRIVER",
  label: "Hubungi pengemudi",
  icon: FiPhone,
  note: "Catat hasil komunikasi dengan pengemudi"
}, {
  value: "RESOLVE",
  label: "Selesaikan warning",
  icon: FiCheckCircle,
  note: "Tandai tindak lanjut telah selesai"
}];
const FUND_CATEGORIES = [["PANJAR", "Panjar"], ["TRIP_ALLOWANCE", "Uang jalan"], ["REMAINING_TRIP_ALLOWANCE", "Sisa uang jalan"], ["UNLOADING_FEE", "Uang bongkar"], ["FUEL_LOAN", "Pinjaman minyak"], ["LOADING_LOAN", "Pinjaman muat"], ["DRIVER_SALARY", "Gaji / borongan pengemudi"], ["FUEL", "BBM"], ["TOLL_PARKING", "Tol & parkir"], ["LOADING_UNLOADING", "Biaya muat / bongkar"], ["REPAIR_MAINTENANCE", "Perbaikan darurat"], ["SPAREPART", "Suku cadang"], ["OTHER", "Lainnya"]];
// Weights/volumes come from float maths (e.g. 20.5 - 19.92); show at most 3 decimals, Indonesian format.
const qtyText = (value) => Number(value).toLocaleString("id-ID", { maximumFractionDigits: 3 });
function minutesSince(value, now = Date.now()) {
  return value ? Math.max(0, Math.floor((now - new Date(value).getTime()) / 60000)) : 0;
}
function durationText(minutes) {
  return minutes >= 1440 ? `${Math.floor(minutes / 1440)} hari` : minutes >= 60 ? `${Math.floor(minutes / 60)} jam ${minutes % 60} mnt` : `${minutes} menit`;
}
function controlStage(trip) {
  if (trip.status === "PLANNED") return "PLANNED";
  if (trip.status === "ARRIVED") return "AT_DESTINATION";
  return trip.phase || "TO_DESTINATION";
}
function tripWarning(trip, now) {
  const stage = controlStage(trip);
  const gpsAge = minutesSince(trip.truck?.lastGpsAt, now);
  if (stage === "SERVICE_AT_BASE") return {
    level: "critical",
    text: `Kembali ke ${trip.serviceStops?.[0]?.location?.name || "base"} — perlu tindakan`
  };
  if (trip.truck?.lastGpsAt && gpsAge >= 15) return {
    level: "critical",
    text: `GPS tidak update ${durationText(gpsAge)}`
  };
  if (stage === "PLANNED" && minutesSince(trip.createdAt, now) >= 30) return {
    level: "warning",
    text: `Belum bergerak ${durationText(minutesSince(trip.createdAt, now))}`
  };
  if (stage === "AT_PICKUP" && minutesSince(trip.pickupArrivedAt, now) >= 60) return {
    level: "warning",
    text: `Proses muat ${durationText(minutesSince(trip.pickupArrivedAt, now))}`
  };
  if (stage === "AT_DESTINATION" && minutesSince(trip.arrivedAt, now) >= 60) return {
    level: "warning",
    text: `Menunggu bongkar/selesai ${durationText(minutesSince(trip.arrivedAt, now))}`
  };
  if (trip.truck?.gpsStoppedSince && minutesSince(trip.truck.gpsStoppedSince, now) >= 30) return {
    level: "warning",
    text: `Berhenti lama ${durationText(minutesSince(trip.truck.gpsStoppedSince, now))}`
  };
  if (trip.truck?.gpsStopWarning) return {
    level: "warning",
    text: "Berhenti lama di perjalanan"
  };
  return null;
}
function dateTime(value) {
  if (!value) return "—";
  return new Date(value).toLocaleString("id-ID", {
    dateStyle: "medium",
    timeStyle: "short"
  });
}
export default function Trips({ shellOnly = false }) {
  const nav = useNavigate();
  const { user } = useAuth();
  const weightOnly = user?.operationsWeightOnly;
  const [items, setItems] = useState([]);
  const [controlTrips, setControlTrips] = useState([]);
  const [controlLoading, setControlLoading] = useState(true);
  const searchRequestRef = useRef({
    id: 0,
    controller: null
  });
  const [pagination, setPagination] = useState({
    page: 1,
    totalPages: 1,
    total: 0,
    limit: 20
  });
  const [filters, setFilters] = useState({
    q: "",
    status: "",
    dateFrom: "",
    dateTo: ""
  });
  const [applied, setApplied] = useState({
    q: "",
    status: "",
    dateFrom: "",
    dateTo: ""
  });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [actionTrip, setActionTrip] = useState(null);
  const [actionWarning, setActionWarning] = useState(null);
  const [actionHistory, setActionHistory] = useState([]);
  const [actionPics, setActionPics] = useState([]);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionForm, setActionForm] = useState({
    actionType: "HANDLE",
    assignedToId: "",
    note: "",
    amount: "",
    expenseCategory: "TRIP_ALLOWANCE"
  });
  const [emptyReturnOpen, setEmptyReturnOpen] = useState(false);
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const createTripButtonRef = useRef(null);
  const createTripMenuRef = useRef(null);

  useEffect(() => {
    if (!createMenuOpen) return;

    function closeOnOutsidePress(event) {
      if (!createTripMenuRef.current?.contains(event.target)) setCreateMenuOpen(false);
    }

    document.addEventListener("pointerdown", closeOnOutsidePress);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePress);
  }, [createMenuOpen]);
  const [viewTab, setViewTab] = useState("LIST");
  const [singleTripOpen, setSingleTripOpen] = useState(false);
  const [singleTripBusy, setSingleTripBusy] = useState(false);
  const [singleTripLoadError, setSingleTripLoadError] = useState("");
  const [singleTripTrucks, setSingleTripTrucks] = useState([]);
  const [singleTripLocations, setSingleTripLocations] = useState([]);
  const [singleTripCustomers, setSingleTripCustomers] = useState([]);
  const [singleTripDrivers, setSingleTripDrivers] = useState([]);
  const [singleTripQ, setSingleTripQ] = useState("");
  const [singleTripForm, setSingleTripForm] = useState({ truckId: "", driverUserId: "", pickupLocationId: "", destinationLocationId: "", plannedDepartAt: "", cargoCategory: "CANGKANG", cargoName: "", billingCustomerId: "", sackCount: "", kgPerSack: "50", plannedWeightKg: "", reason: "" });
  const [emptyReturnBusy, setEmptyReturnBusy] = useState(false);
  const [emptyReturnTrucks, setEmptyReturnTrucks] = useState([]);
  const [baseLocations, setBaseLocations] = useState([]);
  const [emptyReturnQ, setEmptyReturnQ] = useState("");
  const [emptyReturnForm, setEmptyReturnForm] = useState({ truckId: "", destinationLocationId: "", plannedDepartAt: "", reason: "Kembali ke base tanpa muatan untuk pemeriksaan / perbaikan" });
  async function openSingleTrip() {
    setCreateMenuOpen(false);
    setSingleTripOpen(true);
    setSingleTripBusy(true);
    setSingleTripLoadError("");
    setError("");
    setSingleTripQ("");
    try {
      const [truckData, locationData, customerData, driverData] = await Promise.all([api("/trucks"), api("/operational-locations"), api("/customers"), api("/drivers")]);
      const trucks = (truckData.items || []).filter(truck => truck.status !== "INACTIVE");
      const drivers = (driverData.items || [])
        .filter(driver => driver.status ? driver.status === "ACTIVE" : driver.isActive)
        .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email, "id-ID"));
      const locations = (locationData.items || []).filter(location => location.isActive);
      const normalizeLocationName = value => String(value || "").trim().toLocaleLowerCase("id-ID").replace(/[^a-z0-9]+/g, " ").trim();
      const mitraSetia = locations.find(location => normalizeLocationName(location.name).includes("cv mitra setia"))
        || locations.find(location => normalizeLocationName(location.name).includes("mitra setia"))
        || locations[0];
      const orderedLocations = mitraSetia ? [mitraSetia, ...locations.filter(location => location.id !== mitraSetia.id)] : locations;
      const defaultDestination = locations.find(location => location.id !== mitraSetia?.id);
      const localNow = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      setSingleTripTrucks(trucks);
      setSingleTripLocations(orderedLocations);
      setSingleTripCustomers(customerData.items || []);
      setSingleTripDrivers(drivers);
      setSingleTripForm(form => ({ ...form, truckId: trucks[0]?.id || "", driverUserId: drivers.find(driver => driver.id === trucks[0]?.driverUser?.id)?.id || "", pickupLocationId: mitraSetia?.id || "", destinationLocationId: defaultDestination?.id || "", plannedDepartAt: localNow }));
    } catch (error) {
      setSingleTripLoadError(error.message || "Gagal menyiapkan trip tunggal");
    } finally {
      setSingleTripBusy(false);
    }
  }
  async function createSingleTrip(event) {
    event.preventDefault();
    setSingleTripBusy(true);
    setError("");
    try {
      const trip = await api("/trips/single", { method: "POST", body: JSON.stringify(singleTripForm) });
      try {
        await api(`/dispatch/trips/${trip.id}`, { method: "POST", body: JSON.stringify({ city: "Medan", companyName: "CV. MITRA SETIA", companyAddress: "JLN. CEMARA NO. 40 TELP. (061) 6642646. FAX. (061) 6642647\nDs. Sampali Kec. Percut Sei Tuan Kab. Deli Serdang", companyPhone: "Telp. (061) 6642646" }) });
      } catch (dispatchError) {
        setSingleTripOpen(false);
        await load();
        setError(`Trip Tunggal berhasil dibuat, tetapi surat jalan gagal dibuat: ${dispatchError?.message || "Kesalahan tidak diketahui"}`);
        return;
      }
      setSingleTripOpen(false);
      nav(`/trips/${trip.id}`);
    } catch (error) {
      setError(error.message || "Gagal membuat trip tunggal");
    } finally {
      setSingleTripBusy(false);
    }
  }
  async function openEmptyReturn() {
    setEmptyReturnOpen(true);
    setEmptyReturnBusy(true);
    setError("");
    setEmptyReturnQ("");
    try {
      const [truckData, locationData] = await Promise.all([api("/trucks"), api("/operational-locations")]);
      const trucks = (truckData.items || []).filter(truck => !["MAINTENANCE", "INACTIVE"].includes(truck.status) && truck.lastGpsAt && truck.driverUser?.id);
      const bases = (locationData.items || []).filter(location => location.isActive && location.type === "BASE");
      const localNow = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      setEmptyReturnTrucks(trucks);
      setBaseLocations(bases);
      setEmptyReturnForm(form => ({ ...form, truckId: trucks[0]?.id || "", destinationLocationId: bases[0]?.id || "", plannedDepartAt: localNow }));
    } catch (error) {
      setError(error.message || "Gagal menyiapkan trip kembali kosong");
      setEmptyReturnOpen(false);
    } finally {
      setEmptyReturnBusy(false);
    }
  }
  async function createEmptyReturn(event) {
    event.preventDefault();
    setEmptyReturnBusy(true);
    setError("");
    try {
      const trip = await api("/trips/empty-return", { method: "POST", body: JSON.stringify(emptyReturnForm) });
      setEmptyReturnOpen(false);
      nav(`/trips/${trip.id}`);
    } catch (error) {
      setError(error.message || "Gagal membuat trip kembali kosong");
    } finally {
      setEmptyReturnBusy(false);
    }
  }
  async function load(targetPage = page, active = applied, { background = false } = {}) {
    if (background && searchRequestRef.current.controller) return;
    const requestId = searchRequestRef.current.id + 1;
    searchRequestRef.current.controller?.abort();
    const controller = new AbortController();
    searchRequestRef.current = {
      id: requestId,
      controller
    };
    if (!background) {
      setLoading(true);
      setError("");
    }
    const timeout = window.setTimeout(() => {
      controller.abort(new Error("Pemuatan perjalanan terlalu lama. Silakan coba lagi."));
    }, 15000);
    try {
      const params = new URLSearchParams({
        page: String(targetPage),
        limit: "20",
        sort: "planned-first"
      });
      if (shellOnly) params.set("cargoCategory", "CANGKANG");
      if (active.q.trim()) params.set("q", active.q.trim());
      if (active.status) params.set("status", active.status);
      if (active.dateFrom) params.set("dateFrom", new Date(`${active.dateFrom}T00:00:00`).toISOString());
      if (active.dateTo) params.set("dateTo", new Date(`${active.dateTo}T23:59:59.999`).toISOString());
      const data = await api(`/trips?${params.toString()}`, {
        signal: controller.signal
      });
      if (searchRequestRef.current.id !== requestId) return;
      const nextItems = Array.isArray(data?.items) ? data.items : [];
      setItems(nextItems);
      setPagination(data?.pagination || {
        page: targetPage,
        totalPages: 1,
        total: nextItems.length,
        limit: 20
      });
    } catch (e) {
      if (!background && searchRequestRef.current.id === requestId && e?.name !== "AbortError") {
        setError(e.message || "Gagal memuat perjalanan");
      }
    } finally {
      window.clearTimeout(timeout);
      if (searchRequestRef.current.id === requestId) {
        searchRequestRef.current.controller = null;
        if (!background) setLoading(false);
      }
    }
  }
  async function loadControl() {
    setControlLoading(true);
    try {
      const data = await api(shellOnly ? "/trips/control-center?cargoCategory=CANGKANG" : "/trips/control-center");
      setControlTrips(Array.isArray(data?.items) ? data.items : []);
    } catch (e) {
      setError(e.message || "Gagal memuat pusat kontrol trip");
    } finally {
      setControlLoading(false);
    }
  }
  async function openActionCenter(trip, warning) {
    setActionTrip(trip);
    setActionWarning(warning);
    setActionError("");
    setActionHistory(trip.operationalActions || []);
    setActionForm({
      actionType: "HANDLE",
      assignedToId: "",
      note: warning?.text || "",
      amount: "",
      expenseCategory: "TRIP_ALLOWANCE"
    });
    try {
      const [history, pics] = await Promise.all([api(`/trips/${trip.id}/actions`), api("/trips/control-center/pics")]);
      setActionHistory(Array.isArray(history?.items) ? history.items : []);
      setActionPics(Array.isArray(pics?.items) ? pics.items : []);
    } catch (e) {
      setActionError(e.message || "Gagal memuat pusat tindakan");
    }
  }
  async function saveAction(event) {
    event.preventDefault();
    setActionBusy(true);
    setActionError("");
    try {
      const created = await api(`/trips/${actionTrip.id}/actions`, {
        method: "POST",
        body: JSON.stringify({
          ...actionForm,
          warningCode: controlStage(actionTrip)
        })
      });
      setActionHistory(rows => [created, ...rows]);
      setActionForm(form => ({
        ...form,
        note: "",
        amount: ""
      }));
      await loadControl();
    } catch (e) {
      setActionError(e.message || "Gagal menyimpan tindakan");
    } finally {
      setActionBusy(false);
    }
  }
  useEffect(() => {
    load(page, applied);
  // Fetch only when the applied query or page changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, applied]);
  useEffect(() => {
    loadControl();
  }, []);
  useLiveRefresh(() => {
    load(page, applied, { background: true });
    loadControl();
  });
  function resetFilters() {
    const empty = {
      q: "",
      status: "",
      dateFrom: "",
      dateTo: ""
    };
    setFilters(empty);
    setPage(1);
    setApplied(empty);
  }
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setPage(1);
      setApplied({
        ...filters
      });
    }, filters.q.trim() ? 140 : 0);
    return () => window.clearTimeout(timer);
  }, [filters]);
  const summary = useMemo(() => ({
    active: controlTrips.length,
    moving: controlTrips.filter(trip => trip.status === "DISPATCHED").length,
    arrived: controlTrips.filter(trip => trip.status === "ARRIVED").length,
    completed: items.filter(trip => trip.status === "COMPLETED").length
  }), [items, controlTrips]);
  const filteredEmptyReturnTrucks = useMemo(() => {
    const keyword = emptyReturnQ.trim().toLocaleLowerCase("id-ID");
    if (!keyword) return emptyReturnTrucks;
    return emptyReturnTrucks.filter(truck => [truck.plateNumber, truck.driverUser?.name, truck.gpsLocation?.name, truck.currentLocation].some(value => String(value || "").toLocaleLowerCase("id-ID").includes(keyword)));
  }, [emptyReturnTrucks, emptyReturnQ]);
  const filteredSingleTripTrucks = useMemo(() => {
    const keyword = singleTripQ.trim().toLocaleLowerCase("id-ID");
    if (!keyword) return singleTripTrucks;
    return singleTripTrucks.filter(truck => [truck.plateNumber, truck.driverUser?.name, truck.gpsLocation?.name, truck.currentLocation].some(value => String(value || "").toLocaleLowerCase("id-ID").includes(keyword)));
  }, [singleTripTrucks, singleTripQ]);
  const singleTripIsShell = singleTripForm.cargoCategory === "CANGKANG";
  const singleTripWeightValid = singleTripForm.cargoCategory === "MATERIAL" || (singleTripIsShell
    ? Number(singleTripForm.plannedWeightKg) > 0
    : Number(singleTripForm.sackCount) > 0 && Number(singleTripForm.kgPerSack) > 0);
  const selectedSingleTruck = singleTripTrucks.find(truck => truck.id === singleTripForm.truckId) || null;
  const selectedSingleDriver = singleTripDrivers.find(driver => driver.id === singleTripForm.driverUserId);
  const selectedSinglePickup = singleTripLocations.find(location => location.id === singleTripForm.pickupLocationId) || null;
  const selectedSingleDestination = singleTripLocations.find(location => location.id === singleTripForm.destinationLocationId) || null;
  const selectedEmptyReturnTruck = emptyReturnTrucks.find(truck => truck.id === emptyReturnForm.truckId) || null;
  const selectedEmptyReturnBase = baseLocations.find(location => location.id === emptyReturnForm.destinationLocationId) || null;
  const emptyReturnAlreadyAtBase = Boolean(selectedEmptyReturnTruck && selectedEmptyReturnBase && selectedEmptyReturnTruck.gpsLocation?.id === selectedEmptyReturnBase.id);
  const control = useMemo(() => {
    const now = Date.now();
    const groups = Object.fromEntries(CONTROL_STAGES.map(stage => [stage.key, []]));
    controlTrips.forEach(trip => {
      const key = controlStage(trip);
      (groups[key] || groups.TO_DESTINATION).push({
        trip,
        warning: tripWarning(trip, now)
      });
    });
    return {
      groups,
      warnings: controlTrips.filter(trip => tripWarning(trip, now)).length
    };
  }, [controlTrips]);
  return <div className="trips-v3-page">
    <header className="trips-v3-head">
      <div>
        <span>Trip control</span>
        <h1>{shellOnly ? "Perjalanan Cangkang" : "Perjalanan Armada"}</h1>
        <p>{shellOnly ? "Pantau trip cangkang, dari penugasan sampai riwayat perjalanan." : "Pantau penugasan, posisi workflow, muatan tiba, dan penyelesaian perjalanan."}</p>
      </div>
      <div className="trip-create-actions">
        <b>{pagination.total} total trip</b>
        {!weightOnly && <div
          className="trip-create-menu"
          ref={createTripMenuRef}
          onKeyDown={event => {
            if (event.key !== "Escape" || !createMenuOpen) return;
            event.stopPropagation();
            createTripButtonRef.current?.focus();
            setCreateMenuOpen(false);
          }}
        >
          <button
            ref={createTripButtonRef}
            type="button"
            className="trip-create-trigger"
            aria-expanded={createMenuOpen}
            onClick={() => setCreateMenuOpen(open => !open)}
          >
            <FiPlus aria-hidden="true" /> Buat Trip <FiChevronDown aria-hidden="true" />
          </button>
          {createMenuOpen && <div className="trip-create-panel">
            <button type="button" className="trip-create-option" onClick={openSingleTrip}>
              <span className="trip-create-icon" aria-hidden="true"><FiPackage /></span>
              <span><strong>Trip Tunggal</strong><small>Muatan tanpa pesanan</small></span>
              <FiChevronRight className="trip-create-option-arrow" aria-hidden="true" />
            </button>
            {!shellOnly && <button type="button" className="trip-create-option" onClick={() => { setCreateMenuOpen(false); openEmptyReturn(); }}>
              <span className="trip-create-icon" aria-hidden="true"><FiTruck /></span>
              <span><strong>Kembali Kosong</strong><small>Armada pulang tanpa muatan</small></span>
              <FiChevronRight className="trip-create-option-arrow" aria-hidden="true" />
            </button>}
          </div>}
        </div>}
      </div>
    </header>
    <section className="trips-v3-summary"><article><FiActivity /><small>Aktif</small><strong>{summary.active}</strong><span>Planned sampai tiba</span></article><article><FiTruck /><small>Dalam perjalanan</small><strong>{summary.moving}</strong><span>Status dispatched</span></article><article><FiMapPin /><small>Sudah tiba</small><strong>{summary.arrived}</strong><span>Menunggu penyelesaian</span></article><article><FiCheckCircle /><small>Selesai</small><strong>{summary.completed}</strong><span>Pada halaman ini</span></article></section>
    <nav className="trips-view-tabs" aria-label="Tampilan perjalanan"><button type="button" className={viewTab === "LIST" ? "active" : ""} onClick={() => setViewTab("LIST")}><FiTruck /><span><strong>Trip Aktif & Riwayat</strong><small>Cari perjalanan aktif maupun selesai</small></span><b>{pagination.total}</b></button><button type="button" className={viewTab === "CONTROL" ? "active" : ""} onClick={() => setViewTab("CONTROL")}><FiActivity /><span><strong>Pusat Kontrol Trip</strong><small>Pantau tahap perjalanan secara langsung</small></span>{control.warnings > 0 && <b>{control.warnings}</b>}</button></nav>
    <section className={`trip-control-center ${viewTab !== "CONTROL" ? "trip-view-hidden" : ""}`}><header><div><span>Live operation flow</span><h2>Pusat Kontrol Trip</h2><p>Perpindahan tahap mengikuti data GPS. Klik warning untuk melakukan tindak lanjut.</p></div><b className={control.warnings ? "warning" : "safe"}><FiAlertTriangle /> {control.warnings} warning</b></header>{controlLoading ? <LoadingState label="Menyiapkan pusat kontrol" note="Mengelompokkan perjalanan berdasarkan tahap GPS…" rows={4} /> : <div className="trip-control-grid">{CONTROL_STAGES.map(stage => {
          const Icon = stage.icon;
          const rows = control.groups[stage.key] || [];
          return <article className={`trip-control-lane ${stage.warning ? "warning" : ""}`} key={stage.key}><div className="trip-control-lane-head"><span><Icon /></span><div><strong>{stage.label}</strong><small>{stage.note}</small></div><b>{rows.length}</b></div><div className="trip-control-cards">{rows.slice(0, 5).map(({
                trip,
                warning
              }) => <button type="button" key={trip.id} className={warning ? warning.level : ""} onClick={() => warning && !weightOnly ? openActionCenter(trip, warning) : nav(`/trips/${trip.id}`)}><div><strong>{trip.truck?.plateNumber || trip.plateNumberSnap || "Tanpa armada"}</strong><span>{trip.order?.orderNo || (trip.purpose === "EMPTY_RETURN" ? "Kembali kosong" : trip.purpose === "SINGLE_TRIP" ? trip.tripNo || "Trip tanpa pesanan" : "Trip operasional")}</span></div><p><FiMapPin /> {stage.key === "TO_PICKUP" ? trip.fromText : stage.key === "AT_PICKUP" ? trip.fromText : stage.key === "SERVICE_AT_BASE" ? trip.serviceStops?.[0]?.location?.name || "Base" : trip.toText}</p>{warning ? <em><FiAlertTriangle /> {warning.text}</em> : <small>{trip.driverUser?.name || trip.driverNameSnap || "Tanpa pengemudi"}</small>}<FiChevronRight /></button>)}{!rows.length && <div className="trip-control-empty">Tidak ada trip</div>}{rows.length > 5 && <div className="trip-control-more">+{rows.length - 5} trip lainnya</div>}</div></article>;
        })}</div>}</section>
    <section className={`trips-v3-tools ${viewTab !== "LIST" ? "trip-view-hidden" : ""}`}><label><FiSearch /><input value={filters.q} onChange={e => setFilters(f => ({
          ...f,
          q: e.target.value
        }))} placeholder="Cari order, nomor polisi, pengemudi, atau tujuan…" />{loading && <LoadingMini />}</label><select value={filters.status} onChange={e => setFilters(f => ({
        ...f,
        status: e.target.value
      }))}><option value="">Semua status</option>{Object.entries(statusLabel).map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select><input aria-label="Tanggal mulai" type="date" value={filters.dateFrom} onChange={e => setFilters(f => ({
        ...f,
        dateFrom: e.target.value
      }))} /><input aria-label="Tanggal selesai" type="date" value={filters.dateTo} onChange={e => setFilters(f => ({
        ...f,
        dateTo: e.target.value
      }))} /><button type="button" onClick={resetFilters}><FiX /> Reset</button></section>
    {error && <div className="trips-v3-error">{error}</div>}
    <section className={`trips-v3-board ${viewTab !== "LIST" ? "trip-view-hidden" : ""}`}><header><div><span>Daftar operasional</span><h2>Trip Aktif & Riwayat</h2></div><b>{items.length} ditampilkan</b></header><div className="trips-v3-columns" aria-hidden="true"><span>Trip & Customer</span><span>Armada & Pengemudi</span><span>Rute & Jadwal</span><span>Muatan</span><span>Dokumen</span></div><div className="trips-v3-list">{!loading && items.map(trip => {
          const planned = trip.purpose === "SINGLE_TRIP" && trip.cargoCategorySnap === "MATERIAL" ? null : trip.qtyPlanned == null ? null : Number(trip.qtyPlanned);
          const actual = trip.status === "ARRIVED" || trip.qtyActual == null ? null : Number(trip.qtyActual);
          const loss = planned == null || actual == null ? null : Math.max(0, planned - actual);
          const primaryNumber = trip.order ? trip.order.deliveryOrderNo || trip.dispatchLetter?.number || "DO belum tersedia" : trip.purpose === "EMPTY_RETURN" ? "Kembali Kosong" : trip.purpose === "SINGLE_TRIP" ? trip.tripNo || "Trip tanpa pesanan" : "Tanpa Order";
          return <article key={trip.id} onClick={() => nav(`/trips/${trip.id}`)}><div className="trips-v3-id"><span style={statusColor[trip.status]}>{statusLabel[trip.status] || trip.status}</span><h3>{primaryNumber}</h3>{trip.order ? <p className="trips-v3-order-ref"><b>Trip ke-{trip.orderTripNumber || 1}</b><i>·</i>{trip.order.orderNo}</p> : null}<em className="trips-v3-customer">{trip.order?.customerName || "Operasional internal"}</em></div><div className="trips-v3-assignment"><FiTruck /><div><small>Armada & pengemudi</small><strong>{trip.truck?.plateNumber || trip.plateNumberSnap || "—"}</strong><span>{trip.driverUser?.name || trip.driverNameSnap || "Tanpa pengemudi"}</span></div></div><div className="trips-v3-route"><FiMapPin /><div><small>Rute</small><strong>{trip.order?.fromText || trip.fromText || "—"} <i>→</i> {trip.order?.toText || trip.toText || "—"}</strong><span><FiCalendar /> {dateTime(trip.plannedDepartAt || trip.createdAt)}</span></div></div><div className="trips-v3-load"><FiPackage /><div><small>Muatan</small><strong>{trip.purpose === "SINGLE_TRIP" ? cargoCategoryLabel(trip.cargoCategorySnap) : (trip.order?.cargoName || trip.cargoNameSnap || "Muatan")}</strong><span>{trip.purpose === "SINGLE_TRIP" && trip.cargoCategorySnap === "MATERIAL" ? "—" : actual == null ? `Rencana ${planned == null ? "—" : qtyText(planned)} ${trip.unitSnap || ""}` : `${qtyText(actual)} ${trip.unitSnap || ""} tiba${planned == null ? "" : ` dari ${qtyText(planned)} ${trip.unitSnap || ""}`}`}</span>{loss > 0 && <em>Selisih {qtyText(loss)} {trip.unitSnap || ""}</em>}</div></div><div className="trips-v3-docs"><span><b>{trip._count?.arrivalProofs || 0}</b> bukti</span><span><b>{trip._count?.expenses || 0}</b> biaya</span><FiChevronRight /></div></article>;
        })}{loading && <LoadingState label="Memuat perjalanan" note="Menyinkronkan tahap GPS dan penugasan armada…" rows={3} compact />} {!loading && !items.length && <div className="trips-v3-state">Tidak ada trip yang sesuai filter.</div>}</div><footer><span>Halaman {pagination.page} dari {pagination.totalPages}</span><div><button disabled={page <= 1 || loading} onClick={() => setPage(p => p - 1)}><FiChevronLeft /> Sebelumnya</button><button disabled={page >= pagination.totalPages || loading} onClick={() => setPage(p => p + 1)}>Berikutnya <FiChevronRight /></button></div></footer></section>
    {singleTripOpen && <div className="ms-dialog-overlay trip-action-overlay" onMouseDown={event => event.target === event.currentTarget && !singleTripBusy && setSingleTripOpen(false)}>
      <section className="ms-dialog trip-action-modal empty-return-builder single-trip-builder">
        <header><div><span>Trip tanpa pesanan</span><h2>Buat Trip Tunggal</h2><p>Pilih armada, kategori dan rincian muatan, lokasi muat, serta tujuan.</p></div><button type="button" disabled={singleTripBusy} onClick={() => setSingleTripOpen(false)} aria-label="Tutup"><FiX /></button></header>
        {singleTripLoadError ? <div className="trips-v3-error" role="alert">
          <p>{singleTripLoadError}</p>
          <button type="button" onClick={openSingleTrip}>Coba muat ulang</button>
        </div> : <form onSubmit={createSingleTrip}>
          <div className="empty-return-grid">
            <section className="empty-return-picker">
              <div className="empty-return-section-title"><div><span>Langkah 1</span><strong>Pilih Armada Ready</strong></div><b>{filteredSingleTripTrucks.length}</b></div>
              <label className="empty-return-search"><FiSearch/><input value={singleTripQ} onChange={event => setSingleTripQ(event.target.value)} placeholder="Cari BK, pengemudi, atau lokasi…"/></label>
              <div className="empty-return-trucks">{filteredSingleTripTrucks.map(truck => <button type="button" className={singleTripForm.truckId === truck.id ? "active" : ""} key={truck.id} onClick={() => setSingleTripForm(form => ({ ...form, truckId: truck.id, driverUserId: singleTripDrivers.find(driver => driver.id === truck.driverUser?.id)?.id || "" }))}><i><FiTruck/></i><span><strong>{truck.plateNumber}</strong><small>{truck.brand || "Armada"} {truck.model ? `· ${truck.model}` : ""} · {truck.status === "MAINTENANCE" ? "Maintenance" : truck.status === "READY" ? "Ready" : "Dalam perjalanan"}</small><em><FiMapPin/> {truck.gpsLocation?.name || truck.currentLocation || "Lokasi GPS belum dikenali"}</em></span><b>{truck.driverUser?.name || "Tanpa pengemudi"}</b></button>)}{!singleTripBusy && !filteredSingleTripTrucks.length && <div className="empty-return-empty">Tidak ada armada aktif yang sesuai pencarian.</div>}</div>
            </section>
            <section className="empty-return-details">
              <div className="empty-return-section-title"><div><span>Langkah 2</span><strong>Muatan & Rute</strong></div></div>
              <label><span>Sopir trip</span>
                <select required value={singleTripForm.driverUserId} onChange={event => setSingleTripForm(form => ({ ...form, driverUserId: event.target.value }))}>
                  <option value="">Pilih sopir aktif</option>
                  {singleTripDrivers.map(driver => <option key={driver.id} value={driver.id}>{driver.name || driver.email}</option>)}
                </select>
              </label>
              <div><span className="single-trip-field-label">Kategori muatan</span><div className="single-trip-categories">{[{ value: "FERTILIZER", label: "Pupuk", note: "Hitung dari jumlah sak" }, { value: "CANGKANG", label: "Cangkang", note: "Isi berat langsung dalam kg" }, { value: "MATERIAL", label: "Ambang / Material", note: "Mengikuti faktur muatan" }].filter(option => !shellOnly || option.value === "CANGKANG").map(option => <button key={option.value} type="button" className={singleTripForm.cargoCategory === option.value ? "active" : ""} onClick={() => setSingleTripForm(form => ({ ...form, cargoCategory: option.value }))}><FiPackage/><span><strong>{option.label}</strong><small>{option.note}</small></span></button>)}</div></div>
              <label><span>Nama barang / muatan</span><input required value={singleTripForm.cargoName} onChange={event => setSingleTripForm(form => ({ ...form, cargoName: event.target.value }))} placeholder="Contoh: Pupuk NPK, cangkang, pasir"/></label>
              {singleTripIsShell && <label><span>Berat muatan (kg)</span><input required type="number" min="0.01" step="any" value={singleTripForm.plannedWeightKg} onChange={event => setSingleTripForm(form => ({ ...form, plannedWeightKg: event.target.value }))} placeholder="Contoh: 30000"/></label>}
              {singleTripForm.cargoCategory === "FERTILIZER" && <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}><label><span>Jumlah sak</span><input required type="number" min="1" step="1" value={singleTripForm.sackCount} onChange={event => setSingleTripForm(form => ({ ...form, sackCount: event.target.value }))} placeholder="Contoh: 600"/></label><label><span>Berat per sak (kg)</span><input required type="number" min="0.01" step="any" value={singleTripForm.kgPerSack} onChange={event => setSingleTripForm(form => ({ ...form, kgPerSack: event.target.value }))}/></label><div style={{ gridColumn: "1 / -1", padding: "9px 11px", borderRadius: 8, background: "#eef1f6", color: "#107244", fontWeight: 700 }}>Total: {(Number(singleTripForm.sackCount || 0) * Number(singleTripForm.kgPerSack || 0)).toLocaleString("id-ID")} kg</div></div>}
              <label><span>Customer tagihan</span><select required value={singleTripForm.billingCustomerId} onChange={event => setSingleTripForm(form => ({ ...form, billingCustomerId: event.target.value }))}><option value="">Pilih customer dari Master Customer</option>{singleTripCustomers.map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}</select></label>
              <label><span>Lokasi muat</span><select required value={singleTripForm.pickupLocationId} onChange={event => setSingleTripForm(form => ({ ...form, pickupLocationId: event.target.value }))}><option value="">Pilih lokasi muat</option>{singleTripLocations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
              <label><span>Tujuan bongkar</span><select required value={singleTripForm.destinationLocationId} onChange={event => setSingleTripForm(form => ({ ...form, destinationLocationId: event.target.value }))}><option value="">Pilih tujuan</option>{singleTripLocations.filter(location => location.id !== singleTripForm.pickupLocationId).map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
              <label><span>Rencana berangkat</span><input required type="datetime-local" value={singleTripForm.plannedDepartAt} onChange={event => setSingleTripForm(form => ({ ...form, plannedDepartAt: event.target.value }))}/></label>
              <label><span>Keterangan (opsional)</span><textarea rows="2" value={singleTripForm.reason} onChange={event => setSingleTripForm(form => ({ ...form, reason: event.target.value }))} placeholder="Informasi tambahan perjalanan"/></label>
              {selectedSingleTruck && selectedSinglePickup && selectedSingleDestination && <div className="empty-return-summary"><span>Rute trip tunggal</span><strong>{selectedSinglePickup.name} <b>→</b> {selectedSingleDestination.name}</strong><small>{selectedSingleTruck.plateNumber} · {selectedSingleDriver?.name || selectedSingleDriver?.email || "Sopir belum dipilih"} · {singleTripForm.cargoName || "Muatan"}{singleTripForm.cargoCategory === "MATERIAL" ? " · mengikuti Faktur Muatan" : singleTripIsShell ? ` · ${qtyText(singleTripForm.plannedWeightKg || 0)} kg` : ` · ${singleTripForm.sackCount || 0} sak × ${singleTripForm.kgPerSack || 0} kg`}</small></div>}
            </section>
          </div>
          <footer><button type="button" className="secondary" disabled={singleTripBusy} onClick={() => setSingleTripOpen(false)}>Batal</button><button type="submit" disabled={singleTripBusy || !singleTripForm.truckId || !singleTripForm.driverUserId || !singleTripForm.billingCustomerId || !singleTripForm.pickupLocationId || !singleTripForm.destinationLocationId || singleTripForm.pickupLocationId === singleTripForm.destinationLocationId || !singleTripWeightValid}>{singleTripBusy ? "Menyiapkan…" : "Buat Trip Tunggal"}</button></footer>
        </form>}
      </section>
    </div>}
    {emptyReturnOpen && <div className="ms-dialog-overlay trip-action-overlay" onMouseDown={event => event.target === event.currentTarget && !emptyReturnBusy && setEmptyReturnOpen(false)}>
      <section className="ms-dialog trip-action-modal empty-return-builder">
        <header><div><span>Trip operasional</span><h2>Buat Trip Kembali Kosong</h2><p>Pilih armada READY dan base tujuan seperti saat membuat trip pesanan.</p></div><button type="button" disabled={emptyReturnBusy} onClick={() => setEmptyReturnOpen(false)} aria-label="Tutup"><FiX /></button></header>
        <form onSubmit={createEmptyReturn}>
          <div className="empty-return-grid">
            <section className="empty-return-picker">
              <div className="empty-return-section-title"><div><span>Langkah 1</span><strong>Pilih Armada Ready</strong></div><b>{filteredEmptyReturnTrucks.length}</b></div>
              <label className="empty-return-search"><FiSearch/><input value={emptyReturnQ} onChange={event => setEmptyReturnQ(event.target.value)} placeholder="Cari BK, pengemudi, atau lokasi…"/></label>
              <div className="empty-return-trucks">
                {filteredEmptyReturnTrucks.map(truck => {
                  const active = emptyReturnForm.truckId === truck.id;
                  return <button type="button" className={active ? "active" : ""} key={truck.id} onClick={() => setEmptyReturnForm(form => ({ ...form, truckId: truck.id }))}><i><FiTruck/></i><span><strong>{truck.plateNumber}</strong><small>{truck.brand || "Armada"} {truck.model ? `· ${truck.model}` : ""}</small><em><FiMapPin/> {truck.gpsLocation?.name || truck.currentLocation || "Lokasi GPS belum dikenali"}</em></span><b>{truck.driverUser?.name || "Tanpa pengemudi"}</b></button>;
                })}
                {!emptyReturnBusy && !filteredEmptyReturnTrucks.length && <div className="empty-return-empty">Tidak ada armada READY yang sesuai pencarian.</div>}
              </div>
            </section>
            <section className="empty-return-details">
              <div className="empty-return-section-title"><div><span>Langkah 2</span><strong>Atur Perjalanan</strong></div></div>
              <label><span>Base tujuan</span><div className="empty-return-bases">{baseLocations.map(location => <button type="button" className={emptyReturnForm.destinationLocationId === location.id ? "active" : ""} key={location.id} onClick={() => setEmptyReturnForm(form => ({ ...form, destinationLocationId: location.id }))}><FiMapPin/><span><strong>{location.name}</strong><small>{location.address || `Radius ${location.radiusM} meter`}</small></span></button>)}</div></label>
              <label><span>Rencana berangkat</span><input required type="datetime-local" value={emptyReturnForm.plannedDepartAt} onChange={event => setEmptyReturnForm(form => ({ ...form, plannedDepartAt: event.target.value }))}/></label>
              <label><span>Keperluan kembali</span><textarea required rows="3" value={emptyReturnForm.reason} onChange={event => setEmptyReturnForm(form => ({ ...form, reason: event.target.value }))} placeholder="Contoh: kembali ke base untuk perbaikan rem"/></label>
              {selectedEmptyReturnTruck && selectedEmptyReturnBase && <div className={`empty-return-summary ${emptyReturnAlreadyAtBase ? "warning" : ""}`}><span>Rute kembali kosong</span><strong>{selectedEmptyReturnTruck.gpsLocation?.name || selectedEmptyReturnTruck.currentLocation || "Posisi armada"} <b>→</b> {selectedEmptyReturnBase.name}</strong><small>{emptyReturnAlreadyAtBase ? "Armada sudah berada di base tujuan. Pilih base lain atau armada lain." : "Tanpa muatan · pendapatan Rp0 · pengeluaran tetap dicatat ke armada"}</small></div>}
            </section>
          </div>
          {!emptyReturnBusy && !baseLocations.length && <div className="trip-action-error">Belum ada master lokasi berjenis BASE yang aktif.</div>}
          <footer><button type="button" className="secondary" disabled={emptyReturnBusy} onClick={() => setEmptyReturnOpen(false)}>Batal</button><button type="submit" disabled={emptyReturnBusy || !emptyReturnForm.truckId || !emptyReturnForm.destinationLocationId || emptyReturnAlreadyAtBase}>{emptyReturnBusy ? "Menyiapkan…" : "Buat Trip Kembali Kosong"}</button></footer>
        </form>
      </section>
    </div>}
    {actionTrip && <div className="ms-dialog-overlay trip-action-overlay" onMouseDown={event => event.target === event.currentTarget && setActionTrip(null)}><section className="ms-dialog trip-action-modal"><header><div><span>Pusat tindakan warning</span><h2>{actionTrip.truck?.plateNumber || actionTrip.plateNumberSnap}</h2><p>{actionWarning?.text} · {actionTrip.order?.orderNo || "Trip operasional"}</p></div><button type="button" onClick={() => setActionTrip(null)} aria-label="Tutup"><FiX /></button></header><div className="trip-action-context"><div><FiMapPin /><span><small>Lokasi / rute</small><strong>{actionTrip.truck?.currentLocation || actionTrip.toText || "Lokasi GPS belum tersedia"}</strong></span></div><div><FiUser /><span><small>Pengemudi</small><strong>{actionTrip.driverUser?.name || actionTrip.driverNameSnap || "Belum ditugaskan"}</strong></span></div><a href={`https://www.google.com/maps/search/?api=1&query=${actionTrip.truck?.latitude || actionTrip.destinationLat},${actionTrip.truck?.longitude || actionTrip.destinationLng}`} target="_blank" rel="noreferrer"><FiExternalLink /> Buka lokasi</a></div><form onSubmit={saveAction}><div className="trip-action-options">{ACTION_OPTIONS.map(option => {
              const Icon = option.icon;
              return <button type="button" key={option.value} className={actionForm.actionType === option.value ? "active" : ""} onClick={() => setActionForm(form => ({
                ...form,
                actionType: option.value
              }))}><Icon /><span><strong>{option.label}</strong><small>{option.note}</small></span></button>;
            })}</div><div className="trip-action-fields"><label><span>PIC penanganan</span><select value={actionForm.assignedToId} onChange={event => setActionForm(form => ({
                ...form,
                assignedToId: event.target.value
              }))}><option value="">Belum ditetapkan</option>{actionPics.map(pic => <option key={pic.id} value={pic.id}>{pic.name || pic.email} · {pic.role}</option>)}</select></label>{actionForm.actionType === "SEND_FUNDS" && <label><span>Jenis pengeluaran</span><select value={actionForm.expenseCategory} onChange={event => setActionForm(form => ({
                  ...form,
                  expenseCategory: event.target.value
                }))}>{FUND_CATEGORIES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>}{actionForm.actionType === "SEND_FUNDS" && <label><span>Nominal dana</span><div className="trip-action-money"><b>Rp</b><input required min="1" type="number" value={actionForm.amount} onChange={event => setActionForm(form => ({
                  ...form,
                  amount: event.target.value
                }))} placeholder="0" /></div></label>}<label className="wide"><span>Catatan tindakan</span><textarea required rows="3" value={actionForm.note} onChange={event => setActionForm(form => ({
                ...form,
                note: event.target.value
              }))} placeholder="Jelaskan tindakan atau hasil komunikasi…" /></label></div>{actionError && <div className="trip-action-error">{actionError}</div>}<footer><button type="button" className="secondary" onClick={() => nav(`/trips/${actionTrip.id}`)}>Lihat detail trip</button><button type="submit" disabled={actionBusy}>{actionBusy ? "Menyimpan…" : "Simpan tindakan"}</button></footer></form><div className="trip-action-history"><div><span>Riwayat penanganan</span><b>{actionHistory.length} catatan</b></div>{actionHistory.map(action => <article key={action.id}><i className={action.status === "RESOLVED" ? "resolved" : ""}><FiMessageSquare /></i><div><strong>{ACTION_OPTIONS.find(option => option.value === action.actionType)?.label || action.actionType}</strong><p>{action.note}</p><small>{action.createdBy?.name || "Sistem"} · {dateTime(action.createdAt)}{action.assignedTo?.name ? ` · PIC ${action.assignedTo.name}` : ""}</small></div>{action.amount > 0 && <b>Rp {Number(action.amount).toLocaleString("id-ID")}</b>}</article>)}{!actionHistory.length && <p className="empty">Belum ada tindak lanjut untuk warning ini.</p>}</div></section></div>}
  </div>;
}
