import { useState } from "react";
import { api } from "../api";

export default function ReceivedSacks({ trip, allocation, onSaved }) {
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const count = (allocation || trip).receivedSackCount ?? saved;
  if (count != null) return <span>{count.toLocaleString("id-ID")} sak</span>;

  async function save(event) {
    event.preventDefault();
    if (busy || !value) return;
    setBusy(true);
    setError("");
    try {
      await api(`/trips/${trip.id}/received-sacks`, {
        method: "PATCH",
        body: JSON.stringify({ allocationId: allocation?.id, receivedSackCount: Number(value) }),
      });
      setSaved(Number(value));
      onSaved?.();
    } catch (err) {
      setError(err.message || "Gagal menyimpan jumlah sak.");
    } finally {
      setBusy(false);
    }
  }

  return <form onSubmit={save} style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
    <input required type="number" inputMode="numeric" min="0" max="2147483647" step="1"
      aria-label={`Sak tiba ${trip.truck?.plateNumber || trip.plateNumberSnap || ""}`}
      placeholder="Sak tiba" value={value} disabled={busy} onChange={e => setValue(e.target.value)}
      style={{ width: 100, padding: 7, border: "1px solid #cbd5e1", borderRadius: 6 }} />
    <button type="submit" disabled={busy || !value} style={{ background: "#12854f", color: "white", borderRadius: 6, padding: "7px 12px", opacity: busy || !value ? 0.6 : 1 }}>
      {busy ? "Menyimpan…" : "Simpan"}
    </button>
    {error && <small role="alert" style={{ color: "#b91c1c" }}>{error}</small>}
  </form>;
}
