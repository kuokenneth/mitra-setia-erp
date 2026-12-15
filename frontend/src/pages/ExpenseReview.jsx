import { printReview } from "./printExpenseReview";
import { useState, useEffect } from "react";
import { api } from "../api";

const kinds = { OUT: "Pergi ½", BACK: "Pulang ½", CONTRACT: "Borongan" };
const types = {
  advance: "Panjar",
  allowance: "Uang jalan",
  remainder: "Sisa uang jalan",
  deposit: "Panjar borongan",
  settlement: "Sisa borongan",
  contract: "Borongan",
  salary: "Gaji sopir",
  other: "Lainnya",
};
const money = (n) => "Rp" + Number(n || 0).toLocaleString("id-ID");
const day = (t) => new Date(t.date).toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
const caption = (t) => [day(t), t.number, t.route, t.driver].filter(Boolean).join(" · ");
const due = (t) => t.agreement - (t.paid || 0) - (t.reserved || 0);
function useHistory(id, refresh, version) {
  const [state, set] = useState({});
  useEffect(() => {
    let current = true;
    if (id)
      api("/expenses/truck-review/" + encodeURIComponent(id))
        .then((data) => {
          if (current) set({ id, data });
        })
        .catch((e) => {
          if (current) set({ id, error: e.message });
        });
    return () => {
      current = false;
    };
  }, [id, refresh, version]);
  return state.id === id ? state : {};
}

function TripLine({ trip, refresh }) {
  const [kind, choose] = useState(trip.kind || "");
  const [agreement, update] = useState(trip.agreement || "");
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    fail("");
    try {
      await api("/expenses/trip-kind/" + trip.id, {
        method: "PATCH",
        body: JSON.stringify({
          kind: kind || null,
          agreement: kind === "CONTRACT" && agreement ? Number(agreement) : null,
        }),
      });
      refresh();
    } catch (e) {
      fail(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="er-line">
      <div className="er-text">
        <strong>{caption(trip)}</strong>
        <small>
          {trip.status === "COMPLETED" ? "Selesai" : "Belum selesai"}{" "}
          {trip.claimed ? " · Sudah masuk transaksi gaji" : ""}
        </small>
        {trip.kind === "CONTRACT" && (
          <small>
            Dibayar {money(trip.paid)} · Diajukan {money(trip.reserved)} ·{" "}
            {trip.agreement
              ? "Sisa belum dibayar " + money(trip.agreement - (trip.paid || 0))
              : "Kesepakatan belum diisi"}
          </small>
        )}
        {error && <span role="alert">{error}</span>}
      </div>
      <select
        aria-label={"Jenis " + trip.number}
        disabled={busy || trip.claimed}
        value={kind}
        onChange={(e) => choose(e.target.value)}
      >
        <option value="">Belum ditandai</option>
        {Object.entries(kinds)
          .filter(([k]) => trip.purpose !== "EMPTY_RETURN" || k === "CONTRACT")
          .map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
      </select>
      {kind === "CONTRACT" && (
        <input
          type="number"
          aria-label="Kesepakatan borongan"
          placeholder="Kesepakatan (Rp)"
          min="1"
          value={agreement}
          onChange={(e) => update(e.target.value)}
        />
      )}
      {(kind !== (trip.kind || "") || Number(agreement) !== Number(trip.agreement)) && (
        <button type="button" onClick={save} disabled={busy}>
          Simpan
        </button>
      )}
    </div>
  );
}

export function TruckReview({ truckId, month, items, refresh, onError }) {
  const [version, change] = useState(0);
  const { data, error } = useHistory(truckId, refresh, version);
  const trips = data?.trips.filter((t) => day(t).startsWith(month)) || [];
  const paid = items.filter((x) => ["PAID", "APPROVED"].includes(x.status));
  const dues =
    data?.trips.filter(
      (t) => t.kind === "CONTRACT" && !trips.includes(t) && (!t.agreement || t.agreement > (t.paid || 0)),
    ) || [];
  const seen = new Set();
  const warnings = paid.filter((x) => {
    const key = [day({ date: x.expenseDate }), x.category, x.amount].join("/");
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  });
  if (!truckId) return <div className="er-panel">Pilih mobil untuk melihat perjalanan dan pengeluaran.</div>;
  if (!data) return <div className="er-panel">{error || "Memuat perjalanan…"}</div>;
  return (
    <div className="er-panel">
      <div className="er-line">
        <strong className="er-text">
          {data.truck.plateNumber} · Kas keluar bulan ini {money(paid.reduce((n, x) => n + x.amount, 0))}
        </strong>
        <button type="button" disabled={!month} onClick={() => printReview({ month, truckId }, onError)}>
          Cetak per mobil
        </button>
      </div>
      {warnings.map((x) => (
        <div role="alert" key={x.id}>
          Cek kemungkinan ganda · {x.reason} · {money(x.amount)}
        </div>
      ))}
      {items
        .filter((x) => x.category === "DRIVER_SALARY" && !x.components?.some((p) => p.type === "salary"))
        .map((x) => (
          <div role="alert" key={x.id}>
            Gaji tanpa pasangan trip · {x.reason} · {money(x.amount)}
          </div>
        ))}
      <strong>Perjalanan bulan terpilih</strong>
      {trips.length === 0 && <p>Tidak ada perjalanan pada bulan ini.</p>}
      {trips.map((t) => (
        <TripLine key={[t.id, t.kind, t.agreement].join("/")} trip={t} refresh={() => change((v) => v + 1)} />
      ))}
      {trips.some((t) => t.kind && !t.driverId && t.kind !== "CONTRACT") && (
        <div role="alert">Perjalanan tanpa akun sopir tidak dapat dipasangkan otomatis.</div>
      )}
      {dues.length > 0 && (
        <details>
          <summary>Borongan bulan lain yang perlu dicek ({dues.length})</summary>
          {dues.map((t) => (
            <TripLine key={[t.id, t.kind, t.agreement].join("/")} trip={t} refresh={() => change((v) => v + 1)} />
          ))}
        </details>
      )}
      <div className="er-line">
        <b>Pasangan siap digaji · Semua bulan ({data.pairs.length})</b>
      </div>
      {data.pairs.map(([a, b]) => (
        <div key={a.id}>
          {caption(a)} + {caption(b)}
        </div>
      ))}
      <small>
        Hanya trip selesai yang ditandai pergi dan pulang yang dihitung. Periksa pembayaran lama tanpa rincian
        sebelum mengajukan gaji.
      </small>
    </div>
  );
}

export function ExpenseParts({ parts }) {
  if (!parts?.length) return null;
  return (
    <div className="er-panel">
      {parts.map((p, i) => (
        <div key={i}>
          <strong>
            {p.label} · {money(p.amount)}
          </strong>{" "}
          {p.number} {p.route}
          {p.pair?.map((t) => (
            <small key={t.id}>{caption(t)}</small>
          ))}
          {p.cut > 0 && (
            <small>
              Potong piutang {money(p.cut)} · Gaji bersih {money(p.amount - p.cut)}
            </small>
          )}
        </div>
      ))}
    </div>
  );
}
export function PartsForm({ truckId, parts, setParts, amount, setAmount, category, locked }) {
  const { data, error } = useHistory(parts.length ? truckId : null);
  const total = parts.reduce((n, p) => n + Number(p.amount) - Number(p.cut || 0), 0);
  function patch(i, values) {
    setParts(parts.map((p, j) => (i === j ? { ...p, ...values } : p)));
  }
  return (
    <div className="er-panel">
      <button
        type="button"
        onClick={() =>
          setParts([
            ...parts,
            {
              type: !parts.length && category === "DRIVER_SALARY" ? "salary" : "advance",
              amount: parts.length ? "" : amount,
            },
          ])
        }
      >
        + Rincian pembayaran mobil
      </button>
      {!parts.length && <small>Opsional untuk transfer gabungan, gaji per trip atau borongan.</small>}
      {error && <span role="alert">{error}</span>}
      {parts.map((p, i) => {
        const pair = data?.pairs.find(([a]) => a.id === p.out);
        const contract = data?.trips.find((t) => t.id === p.contractId);
        return (
          <div className="er-line" key={i}>
            <select
              aria-label="Jenis rincian"
              value={p.type}
              onChange={(e) => patch(i, { type: e.target.value, cut: 0, out: null, back: null, contractId: null })}
            >
              {Object.entries(types).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <label>
              {p.type === "salary" ? "Gaji bruto" : "Nominal"}
              <input
                type="number"
                required
                min="1"
                value={p.amount}
                onChange={(e) => patch(i, { amount: e.target.value })}
              />
            </label>
            <button type="button" onClick={() => setParts(parts.filter((_, j) => i !== j))}>
              Hapus rincian
            </button>
            {p.type === "salary" && (
              <>
                <select
                  required
                  aria-label="Pasangan trip"
                  value={p.out || ""}
                  onChange={(e) => {
                    const [a, b] = data?.pairs.find(([a]) => a.id === e.target.value) || [];
                    patch(i, { out: a?.id, back: b?.id, cut: 0 });
                  }}
                >
                  <option value="">Pilih pasangan trip reguler</option>
                  {data?.pairs.map(([a, b]) => (
                    <option key={a.id} value={a.id}>
                      {caption(a)} + {caption(b)}
                    </option>
                  ))}
                </select>
                {pair && (
                  <>
                    <small>
                      {caption(pair[0])} + {caption(pair[1])}
                    </small>
                    {!locked && (
                      <label>
                        Potong piutang · Saldo {money(data.balances[pair[0].driverId])}
                        <input
                          type="number"
                          min="0"
                          max={Math.min(Number(p.amount), data.balances[pair[0].driverId])}
                          value={p.cut ?? 0}
                          onChange={(e) => patch(i, { cut: e.target.value })}
                        />
                      </label>
                    )}
                  </>
                )}
              </>
            )}
            {["deposit", "settlement", "contract"].includes(p.type) && (
              <>
                <select
                  required
                  aria-label="Trip borongan"
                  value={p.contractId || ""}
                  onChange={(e) => patch(i, { contractId: e.target.value })}
                >
                  <option value="">Pilih borongan</option>
                  {data?.trips
                    .filter((t) => t.kind === "CONTRACT")
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {caption(t)} · {t.agreement ? "Tersedia " + money(due(t)) : "Belum ada nilai"}
                      </option>
                    ))}
                </select>
                {contract?.agreement && <small>Tersedia setelah pengajuan {money(due(contract))}</small>}
              </>
            )}
          </div>
        );
      })}
      {parts.length > 0 && (
        <>
          <small>Tandai jenis trip di Cek per Mobil agar muncul di pilihan gaji dan borongan.</small>
          <b>Total setelah potongan {money(total)}</b>
          {total !== Number(amount) && !setAmount && (
            <span role="alert">Selisih {money(Math.abs(total - Number(amount)))}</span>
          )}
          {total !== Number(amount) && setAmount && (
            <button type="button" disabled={total < 0} onClick={() => setAmount(String(total))}>
              Samakan jumlah transfer · Selisih {money(Math.abs(total - Number(amount)))}
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function ExistingParts({ item, onSaved }) {
  const [parts, setParts] = useState([]);
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const result = await api("/expenses/" + item.id + "/components", {
        method: "POST",
        body: JSON.stringify({
          components: parts.map((p) => ({ ...p, amount: Number(p.amount), cut: Number(p.cut || 0) })),
        }),
      });
      onSaved(result);
    } catch (e) {
      fail(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit}>
      <PartsForm
        truckId={item.truckId}
        category={item.category}
        parts={parts}
        setParts={setParts}
        amount={item.amount}
        locked={item.status !== "SUBMITTED"}
      />
      {parts.length > 0 && (
        <div className="er-tabs">
          <button type="submit" disabled={busy}>
            Simpan rincian
          </button>
          <small>Jumlah transaksi tetap. Rincian yang disimpan akan dikunci.</small>
          {error && <span role="alert">{error}</span>}
        </div>
      )}
    </form>
  );
}
