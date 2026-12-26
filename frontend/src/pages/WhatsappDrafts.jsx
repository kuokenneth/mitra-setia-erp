import { useState, useEffect } from "react";
import { api, uploadFiles } from "../api";
import { ProtectedFilePreview } from "../components/ProtectedFile";
import { confirmDialog } from "../ui/dialogService";
import "./WhatsappDrafts.css";

const base = "/expenses/whatsapp-drafts";
const money = (n) => "Rp" + Number(n).toLocaleString("id-ID");
const date = (t) =>
  new Date(t).toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
const post = (path, body) => api(base + path, { method: "POST", body: JSON.stringify(body) });
const hasProof = (d) => d.sources.some((s) => s.proofs.length);
const summary = (d) =>
  [
    d.form.accountName,
    d.form.rows
      .map((r) => r.plate)
      .filter(Boolean)
      .join(", "),
    d.sources[0].text || "Foto transfer",
  ]
    .filter(Boolean)
    .join(" · ")
    .slice(0, 95);
const tabs = { OPEN: "Draft", CONFIRMED: "Dikonfirmasi", REJECTED: "Ditolak" };
const blank = {
  plate: "",
  truckId: "",
  tripId: "",
  amount: 0,
  reason: "",
  clientName: "",
  category: "OTHER",
  notes: "",
};
function Field({ label, value, change, children, type = "text" }) {
  const props = { value: value ?? "", onChange: (e) => change(e.target.value) };
  return (
    <label>
      {label}
      {children ? (
        <select {...props}>{children}</select>
      ) : type === "money" ? (
        <input
          inputMode="numeric"
          value={value ? Number(value).toLocaleString("id-ID") : ""}
          placeholder="0"
          onChange={(e) => change(Number(e.target.value.replace(/\D/g, "").slice(0, 10)))}
        />
      ) : (
        <input type={type} {...props} />
      )}
    </label>
  );
}
function Trip({ row, change }) {
  const [state, set] = useState({});
  useEffect(() => {
    if (!row.truckId) return;
    let active = true;
    api(base + "/trips/" + encodeURIComponent(row.truckId))
      .then((data) => {
        if (active) set({ id: row.truckId, items: data.items });
      })
      .catch((e) => {
        if (active) set({ id: row.truckId, error: e.message });
      });
    return () => {
      active = false;
    };
  }, [row.truckId]);
  if (!row.truckId) return null;
  const trips = state.id === row.truckId ? state.items : null;
  if (!trips) return <small>{(state.id === row.truckId && state.error) || "Memuat trip…"}</small>;
  const label = (t) =>
    [
      t.tripNo,
      (t.dispatchedAt || t.plannedDepartAt) && date(t.dispatchedAt || t.plannedDepartAt),
      t.order?.customerName,
      [t.order?.fromText || t.fromText, t.order?.toText || t.toText].filter(Boolean).join(" → "),
      t.driverUser?.name,
      t.status,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <div className="wa-wide">
      <Field label="Trip (opsional)" value={row.tripId} change={(tripId) => change({ tripId })}>
        <option value="">Tanpa trip</option>
        {trips.map((t) => (
          <option key={t.id} value={t.id}>
            {label(t)}
          </option>
        ))}
      </Field>
      {row.tripId && (
        <small>
          {trips.find((t) => t.id === row.tripId)
            ? label(trips.find((t) => t.id === row.tripId))
            : "Trip tidak tersedia. Pilih ulang."}
        </small>
      )}
    </div>
  );
}

export default function WhatsappDrafts({ categories, back }) {
  const [data, setData] = useState({ items: [], trucks: [] });
  const [tab, setTab] = useState("OPEN"),
    [draft, select] = useState(null),
    [form, set] = useState(null);
  const [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [notice, notify] = useState("");
  const [text, chat] = useState(""),
    [files, attach] = useState([]),
    [other, pair] = useState("");
  const [verified, verify] = useState(false),
    [filter, search] = useState("");
  const [auto, balance] = useState(true);
  async function run(fn) {
    wait(true);
    fail("");
    notify("");
    try {
      await fn();
    } catch (e) {
      fail(e.message);
    } finally {
      wait(false);
    }
  }
  async function reload(status = tab) {
    const list = await api(base + "?status=" + status);
    setData(list);
    setTab(status);
  }
  useEffect(() => {
    let active = true;
    api(base)
      .then((d) => {
        if (active) setData(d);
      })
      .catch((e) => {
        if (active) fail(e.message);
      });
    return () => {
      active = false;
    };
  }, []);
  const open = (d) => {
    select(d);
    set(d?.form);
    verify(false);
    pair("");
    balance(true);
    fail("");
    notify("");
  };
  const dirty = draft && JSON.stringify(form) !== JSON.stringify(draft.form);
  async function leave(fn) {
    if (
      !dirty ||
      (await confirmDialog({
        title: "Tinggalkan draft?",
        message: "Perubahan yang belum disimpan akan hilang.",
        confirmLabel: "Tinggalkan",
      }))
    )
      fn();
  }
  const update = (patch) => {
    set({ ...form, ...patch });
    verify(false);
    notify("");
  };
  function edit(i, patch) {
    const rows = form.rows.map((r, j) => (i === j ? { ...r, ...patch } : r));
    if (auto && rows.length === 2 && patch.amount !== undefined)
      rows[1 - i] = { ...rows[1 - i], amount: Math.max(0, form.total - patch.amount) };
    update({ rows, ...(patch.amount !== undefined ? { split: false } : {}) });
  }
  async function act(action, mergedId) {
    if (
      ["confirm", "reject"].includes(action) &&
      !(await confirmDialog({
        title: action === "reject" ? "Tolak draft?" : "Catat pembayaran " + money(form.total) + "?",
        message:
          action === "reject"
            ? "Draft tetap tersimpan di riwayat."
            : "Pengeluaran dan jurnal akan dibuat. Persetujuan owner tetap terpisah.",
        confirmLabel: action === "reject" ? "Tolak" : "Catat pembayaran",
      }))
    )
      return;
    await run(async () => {
      const target = data.items.find((x) => x.id === other);
      const result = await post("/" + draft.id, {
        action,
        mergedId,
        version: draft.version,
        form,
        verified,
        other: target ? { id: other, version: target.version } : undefined,
      });
      open(result.status === "OPEN" ? result : null);
      notify(
        {
          save: "Draft tersimpan.",
          confirm: "Pengeluaran dicatat. Menunggu persetujuan owner.",
          reject: "Draft ditolak.",
          detach: "Pesan dipisahkan. Periksa kembali rekening dan nominal draft ini.",
          merge: "Pesan digabung. Periksa kembali rincian pembayaran.",
        }[action],
      );
      await reload();
    });
  }
  const remaining = form && form.total - form.rows.reduce((a, b) => a + b.amount, 0);
  const editable = draft?.status === "OPEN";
  const showFiles = (s) =>
    s.proofs.map((p) => (
      <ProtectedFilePreview
        key={p.url}
        {...p}
        imageStyle={{ width: "100%", maxHeight: 320, objectFit: "contain" }}
        onError={(e) => fail(e.message)}
      />
    ));
  return (
    <div className="exp-page wa-drafts">
      <header className="exp-head">
        <div>
          <h1>Draft WhatsApp</h1>
          <p>Pengeluaran · Transfer bank</p>
        </div>
        <button className="exp-btn" disabled={busy} onClick={() => leave(() => (draft ? open(null) : back()))}>
          ← {draft ? "Daftar draft" : "Pengeluaran"}
        </button>
      </header>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Memproses…</p>}
      {!draft ? (
        <>
          <div className="wa-tools">
            {Object.entries(tabs).map(([k, v]) => (
              <button
                disabled={busy}
                className={"exp-btn " + (tab === k ? "primary" : "")}
                key={k}
                onClick={() => run(() => reload(k))}
              >
                {v}
              </button>
            ))}
            <button disabled={busy} className="exp-btn" onClick={() => run(() => reload())}>
              Muat ulang
            </button>
          </div>
          {tab === "OPEN" && (
            <details className="wa-card">
              <summary>+ Impor chat atau foto secara manual</summary>
              <p>
                {data.group
                  ? "ID grup dan pengirim telah diatur."
                  : "Grup belum dikonfigurasi. Tempel chat dari WhatsApp di sini."}{" "}
                {data.ai
                  ? "Foto pertama dikirim ke layanan AI untuk dibaca."
                  : "Pembacaan foto otomatis nonaktif. Periksa bukti secara manual."}
              </p>
              <textarea
                value={text}
                placeholder="Panjar PT ARM 8 jt 8771 8772"
                onChange={(e) => chat(e.target.value)}
                aria-label="Chat asli"
              />
              <div className="wa-tools">
                <input
                  aria-label="Bukti transfer"
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => attach(Array.from(e.target.files))}
                />
                <button
                  className="exp-btn primary"
                  disabled={busy || (!text.trim() && !files.length)}
                  onClick={() =>
                    run(async () => {
                      if (files.length > 6) throw new Error("Maksimal 6 foto.");
                      const uploads = await uploadFiles(files);
                      const d = await post("", { text, files: uploads.map((f) => f.url) });
                      chat("");
                      attach([]);
                      open(d);
                      await reload();
                    })
                  }
                >
                  Buat draft
                </button>
              </div>
            </details>
          )}
          <div className="wa-card">
            <div className="wa-tools">
              <h2>
                {tabs[tab]} ({data.items.length})
              </h2>
              <input
                aria-label="Cari draft"
                placeholder="Cari mobil, nama, chat…"
                value={filter}
                onChange={(e) => search(e.target.value)}
              />
            </div>
            {!data.items.length && <p>Belum ada data.</p>}
            {data.items
              .filter((d) =>
                JSON.stringify([d.form, d.sources.map((s) => [s.name, s.text])])
                  .toLowerCase()
                  .includes(filter.toLowerCase()),
              )
              .map((d) => (
                <button className="wa-item" disabled={busy} key={d.id} onClick={() => open(d)}>
                  <span>
                    <small>
                      {date(d.createdAt)} · {d.sources[0].name}
                    </small>
                    <br />
                    {summary(d)}
                  </span>
                  <span>
                    <strong>{money(d.form.total)}</strong>
                    <br />
                    <small>
                      {tab === "OPEN" ? (hasProof(d) ? "Periksa bukti" : "Menunggu bukti") : tabs[tab]}
                    </small>
                  </span>
                </button>
              ))}
          </div>
        </>
      ) : (
        <div className="wa-layout">
          <aside className="wa-card">
            <h2>Chat & bukti asli</h2>
            {draft.sources.map((s, i) => (
              <article key={i}>
                <strong>{s.name}</strong> · {date(s.at)}
                <p>{s.text}</p>
                {showFiles(s)}
                {editable && s.mergedId && (
                  <button className="exp-btn" disabled={busy} onClick={() => act("detach", s.mergedId)}>
                    Pisahkan draft gabungan
                  </button>
                )}
                {s.scanFailed && <p role="alert">Foto belum terbaca. Periksa manual.</p>}
                {s.receipt && (
                  <>
                    <small>
                      Hasil baca foto · {money(s.receipt.amount)} · {s.receipt.accountName}{" "}
                      {s.receipt.accountNumber} · {s.receipt.reference}
                    </small>
                    {(!s.receipt.success ||
                      s.receipt.amount !== form.total ||
                      (s.receipt.accountNumber && s.receipt.accountNumber !== form.accountNumber)) && (
                      <p role="alert">Periksa status, nominal dan rekening pada foto.</p>
                    )}
                  </>
                )}
                {((s.requested > 0 && s.requested !== form.total) ||
                  (s.requestAccount && s.requestAccount !== form.accountNumber)) && (
                  <p role="alert">Rincian chat berbeda dari draft.</p>
                )}
              </article>
            ))}
            {editable && (
              <>
                <Field label="Gabungkan chat / bukti lain" value={other} change={pair}>
                  <option value="">Pilih draft lain</option>
                  {data.items
                    .filter((d) => d.id !== draft.id)
                    .map((d) => (
                      <option key={d.id} value={d.id}>
                        {date(d.createdAt)} · {d.sources[0].name} · {money(d.form.total)} · {summary(d)}
                      </option>
                    ))}
                </Field>
                <button className="exp-btn" disabled={!other || busy} onClick={() => act("merge")}>
                  Gabungkan ke draft ini
                </button>
              </>
            )}
          </aside>
          <fieldset disabled={!editable || busy}>
            <div className="wa-card">
              <h2>Rincian transfer</h2>
              <div className="wa-grid">
                {[
                  ["expenseDate", "Tanggal", "date"],
                  ["total", "Nominal transfer (Rp)", "money"],
                  ["bankName", "Bank tujuan"],
                  ["accountNumber", "Nomor rekening"],
                  ["accountName", "Nama penerima"],
                  ["reference", "ID transaksi bank"],
                ].map(([key, label, type]) => (
                  <Field
                    key={key}
                    label={label}
                    type={type}
                    value={form[key]}
                    change={(v) => update({ [key]: v })}
                  />
                ))}
              </div>
            </div>
            <div className="wa-card">
              <div className="wa-tools">
                <h2>Alokasi biaya</h2>
                {editable && (
                  <button
                    className="exp-btn"
                    onClick={() =>
                      update({
                        rows: [
                          ...form.rows,
                          {
                            ...blank,
                            reason: form.rows[0].reason,
                            category: form.rows[0].category,
                            amount: Math.max(0, remaining),
                          },
                        ],
                      })
                    }
                  >
                    + Mobil
                  </button>
                )}
              </div>
              {form.split && <p>Dibagi rata otomatis. Periksa nominal per mobil.</p>}
              {editable && form.rows.length === 2 && (
                <label className="wa-check">
                  <input type="checkbox" checked={auto} onChange={(e) => balance(e.target.checked)} />
                  Sesuaikan sisa ke mobil lainnya
                </label>
              )}
              {form.rows.map((row, i) => (
                <article key={i}>
                  <div className="wa-tools">
                    <strong>Alokasi {i + 1}</strong>
                    {editable && form.rows.length > 1 && (
                      <button
                        className="exp-btn"
                        onClick={() => update({ rows: form.rows.filter((_, j) => i !== j), split: false })}
                      >
                        Hapus
                      </button>
                    )}
                  </div>
                  <div className="wa-grid">
                    <Field
                      label="Mobil"
                      value={row.truckId}
                      change={(truckId) =>
                        edit(i, {
                          truckId,
                          tripId: "",
                          plate: data.trucks.find((t) => t.id === truckId)?.plateNumber || "",
                        })
                      }
                    >
                      <option value="">
                        {row.plate && !row.truckId ? "Pilih mobil · " + row.plate : "Tanpa mobil"}
                      </option>
                      {data.trucks.map((t) => (
                        <option value={t.id} key={t.id}>
                          {t.plateNumber}
                        </option>
                      ))}
                    </Field>
                    <Field
                      label="Nominal (Rp)"
                      type="money"
                      value={row.amount}
                      change={(amount) => edit(i, { amount })}
                    />
                    <Trip row={row} change={(patch) => edit(i, patch)} />
                    <Field label="Kategori" value={row.category} change={(category) => edit(i, { category })}>
                      {Object.entries(categories)
                        .filter(([k]) => !["FINANCE_DEBT_PAYMENT", "EMPLOYEE_RECEIVABLE"].includes(k))
                        .map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                    </Field>
                    <Field
                      label="Customer"
                      value={row.clientName}
                      change={(clientName) => edit(i, { clientName })}
                    />
                    <div className="wa-wide">
                      <Field label="Keterangan" value={row.reason} change={(reason) => edit(i, { reason })} />
                    </div>
                    <label className="wa-wide">
                      Catatan tambahan
                      <textarea value={row.notes} onChange={(e) => edit(i, { notes: e.target.value })} />
                    </label>
                  </div>
                </article>
              ))}
            </div>
            <div className="wa-card">
              <div className="wa-tools">
                <strong>Total alokasi {money(form.total - remaining)}</strong>
                <strong style={{ color: remaining ? "#a43610" : "#107948" }}>Selisih {money(remaining)}</strong>
              </div>
              {editable ? (
                <>
                  {!hasProof(draft) ? (
                    <p>Gabungkan bukti transfer sebelum konfirmasi.</p>
                  ) : (
                    <label className="wa-check">
                      <input type="checkbox" checked={verified} onChange={(e) => verify(e.target.checked)} />
                      Saya sudah memeriksa pembayaran, bukti, dan alokasi.
                    </label>
                  )}
                  <div className="wa-tools">
                    <button className="exp-btn" onClick={() => act("reject")}>
                      Tolak
                    </button>
                    <button className="exp-btn" onClick={() => act("save")}>
                      Simpan draft
                    </button>
                    <button
                      className="exp-btn primary"
                      disabled={!verified || !!remaining || !form.total || !hasProof(draft)}
                      onClick={() => act("confirm")}
                    >
                      Konfirmasi pengeluaran
                    </button>
                  </div>
                  {error && <p role="alert">{error}</p>}
                </>
              ) : (
                <strong>{tabs[tab]}</strong>
              )}
            </div>
          </fieldset>
        </div>
      )}
    </div>
  );
}
