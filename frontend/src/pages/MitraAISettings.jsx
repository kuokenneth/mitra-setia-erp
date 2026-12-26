import { useCallback, useEffect, useState } from "react";
import { FiActivity, FiAlertTriangle, FiCpu, FiDollarSign, FiSave } from "react-icons/fi";
import { Badge, Button, Card, EmptyState, FormField, Input, LoadingSkeleton, Page, PageHeader, Pagination, PrimaryButton, StatCard, Tabs, useToasts } from "../ui";
import { mitraApi } from "../mitra/mitraApi";
import { MitraChart } from "../mitra/Visuals";
import { formatValue, rupiah } from "../mitra/format";
import { useAuth } from "../AuthContext";
import "../mitra/mitra.css";

const inboundLabels = {
  QUEUED: "Dalam antrean", RUNNING: "Sedang diproses", SENDING: "Mengirim balasan",
  DONE: "Jawaban diterima API WhatsApp", RESET: "Balasan percakapan baru diterima API WhatsApp",
  INFO: "Balasan informasi diterima API WhatsApp", FAILED: "Gagal diproses atau dikirim, cek log Render",
  IGNORED: "Dilewati, cek izin akun atau usia pesan", UNAVAILABLE: "Antrean tidak dapat dibaca, cek migrasi database",
};
const ROLE_LABELS = { OWNER: "Pemilik", ADMIN: "Admin", STAFF: "Staf", SPAREPART_ADMIN: "Admin Sparepart", DRIVER: "Pengemudi" };
const FIELDS = [
  ["dailyRequestLimit", "Batas permintaan per hari", "Seluruh pengguna, dihitung per jawaban."],
  ["monthlyRequestLimit", "Batas permintaan per bulan", null],
  ["monthlyTokenLimit", "Batas token per bulan", "Input + output."],
  ["maxOutputTokens", "Maks. token per jawaban", "200–16.000."],
  ["requestTimeoutSec", "Batas waktu (detik)", "10–300 detik per panggilan model."],
  ["inputPricePerMTokUsd", "Harga input (USD / 1 jt token)", "Untuk estimasi biaya."],
  ["outputPricePerMTokUsd", "Harga output (USD / 1 jt token)", null],
  ["usdToIdr", "Kurs USD → IDR", "Untuk tampilan biaya dalam Rupiah."],
];
const usd = (v) => `$${Number(v || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
const when = (d) => new Date(d).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

function Logs() {
  const [kind, setKind] = useState("TOOL");
  const [page, setPage] = useState(1);
  const [loaded, setLoaded] = useState(null);
  const [open, setOpen] = useState(null);
  const key = `${kind}:${page}`;
  useEffect(() => {
    let alive = true;
    mitraApi.logs(kind, page).then((d) => alive && setLoaded({ key, d })).catch(() => alive && setLoaded({ key, d: { items: [], total: 0, pages: 1 } }));
    return () => { alive = false; };
  }, [kind, page, key]);
  const data = loaded?.key === key ? loaded.d : null;
  return (
    <Card title="Log aktivitas" subtitle="Setiap pengambilan data dan galat dicatat. Argumen disimpan apa adanya, hasil hanya ringkasan." flush
      action={<Tabs label="Jenis log" value={kind} onChange={(v) => { setKind(v); setPage(1); }} items={[{ value: "TOOL", label: "Alat data" }, { value: "ERROR", label: "Galat" }]} />}>
      {!data ? <LoadingSkeleton rows={5} /> : !data.items.length ? <EmptyState title="Belum ada log" description={kind === "ERROR" ? "Tidak ada galat tercatat." : "Belum ada pertanyaan yang memakai data ERP."} /> : (
        <div className="mitra-log-list">
          {data.items.map((l) => (
            <div key={l.id} className="mitra-log">
              <button type="button" className="mitra-log-row" onClick={() => setOpen(open === l.id ? null : l.id)} aria-expanded={open === l.id}>
                <Badge tone={l.ok ? "success" : "danger"} dot>{l.ok ? "OK" : "Gagal"}</Badge>
                <strong>{l.toolName || "—"}</strong>
                <span className="mitra-log-msg">{l.error || l.resultSummary || ""}</span>
                <small>{l.durationMs != null ? `${l.durationMs} ms · ` : ""}{when(l.createdAt)}</small>
              </button>
              {open === l.id && <pre className="mitra-code">{JSON.stringify({ args: l.args, result: l.resultSummary, error: l.error, conversationId: l.conversationId }, null, 2)}</pre>}
            </div>
          ))}
        </div>
      )}
      {data?.total > 0 && <Pagination page={page} pageCount={data.pages} total={data.total} onPage={setPage} label="log" />}
    </Card>
  );
}

export default function MitraAISettings() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const { push, node } = useToasts();

  const load = useCallback(() => mitraApi.settings().then((d) => { setData(d); setForm(d.settings); }).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  if (user?.role !== "OWNER") return <Page><EmptyState title="Khusus pemilik" description="Pengaturan Mitra AI hanya dapat diubah oleh pemilik." /></Page>;
  if (error && !data) return <Page><EmptyState title="Gagal memuat pengaturan" description={error} action={<Button onClick={load}>Coba lagi</Button>} /></Page>;
  if (!data || !form) return <Page><LoadingSkeleton rows={8} label="Memuat pengaturan Mitra AI" /></Page>;

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const toggleRole = (role) => set("allowedRoles", form.allowedRoles.includes(role) ? form.allowedRoles.filter((r) => r !== role) : [...form.allowedRoles, role]);
  const save = async () => {
    setSaving(true);
    setError("");
    try {
      const body = { enabled: form.enabled, model: form.model, allowedRoles: form.allowedRoles };
      for (const [k] of FIELDS) body[k] = Number(form[k]);
      await mitraApi.saveSettings(body);
      await load();
      push("Pengaturan Mitra AI disimpan");
    } catch (e) { setError(e.message); } finally { setSaving(false); }
  };
  const { usage, provider, daily, byUser } = data;
  const rate = Number(data.settings.usdToIdr) || 0;
  const monthTokens = usage.month.inputTokens + usage.month.outputTokens;

  return (
    <Page className="mitra-settings">
      <PageHeader title="Pengaturan Mitra AI" description="Atur akses, model, batas pemakaian, dan pantau biaya asisten AI. Mitra AI hanya membaca data dan tidak dapat mengubah transaksi."
        actions={<PrimaryButton icon={<FiSave />} loading={saving} onClick={save}>Simpan</PrimaryButton>} />
      {node}
      {!provider.configured && <div className="mitra-banner is-warn"><FiAlertTriangle aria-hidden="true" /> OPENAI_API_KEY belum diatur di server backend. Mitra AI tidak dapat menjawab sampai kunci API ditambahkan di environment Render.</div>}
      {error && <div className="mitra-banner is-error" role="alert"><FiAlertTriangle aria-hidden="true" /> {error}</div>}

      <div className="mitra-stat-grid">
        <StatCard label="Permintaan hari ini" icon={<FiActivity />} value={formatValue(usage.today.requests, "number")} sub={`dari ${formatValue(data.settings.dailyRequestLimit, "number")} per hari`} />
        <StatCard label="Permintaan bulan ini" icon={<FiActivity />} value={formatValue(usage.month.requests, "number")} sub={`dari ${formatValue(data.settings.monthlyRequestLimit, "number")} per bulan`} />
        <StatCard label="Token bulan ini" icon={<FiCpu />} value={formatValue(monthTokens, "number")} sub={`${Math.round((monthTokens / data.settings.monthlyTokenLimit) * 100)}% dari batas`} />
        <StatCard label="Estimasi biaya bulan ini" icon={<FiDollarSign />} tone="success" value={usd(usage.month.costUsd)} sub={`≈ ${rupiah(usage.month.costUsd * rate)} · hari ini ${usd(usage.today.costUsd)}`} />
      </div>

      {data.whatsapp && (
        <Card title="Mitra AI di WhatsApp" subtitle="Kirim pertanyaan lewat chat pribadi ke nomor notifikasi. Ketik /baru untuk mengganti topik.">
          {data.whatsapp.owners.map(owner => (
            <div className="mitra-wa-owner" key={owner.id}>
              <strong>{owner.name || "Pemilik"}</strong>
              <code>{owner.id}</code>
              <Badge tone={owner.suffix ? "success" : "neutral"}>{owner.suffix ? "Nomor •••• " + owner.suffix : "Belum dipasangkan"}</Badge>
              {owner.suffix && <small style={{flexBasis: "100%"}}>
                {owner.lastInbound?.createdAt && <>Pesan terakhir · {when(owner.lastInbound.createdAt)} WIB · </>}
                {owner.lastInbound ? inboundLabels[owner.lastInbound.state] || owner.lastInbound.state : "Belum ada pesan masuk tercatat dalam 30 hari. Periksa webhook dan langganan akun bisnis di Meta."}
              </small>}
            </div>
          ))}
          <details className="mitra-note">
            <summary>Cara menghubungkan nomor pemilik</summary>
            <p>Di Render, isi <code>WHATSAPP_AI_OWNERS</code> dengan pasangan nomor dan ID pemilik di atas. Gunakan nomor yang terdaftar di <code>WHATSAPP_OWNER_NUMBERS</code>, tanpa tanda + atau spasi.</p>
            <pre className="mitra-code">{JSON.stringify({ "628111111111": "ID_PEMILIK_1", "61400000000": "ID_PEMILIK_2" })}</pre>
            <p>Pastikan webhook Meta menerima <code>messages</code> di <code>/webhooks/whatsapp</code>. Simpan konfigurasi dan deploy ulang backend. Nomor yang dipasangkan memakai chat pribadi untuk pertanyaan AI.</p>
            {!data.whatsapp.webhookConfigured && <p>Periksa WHATSAPP_VERIFY_TOKEN dan WHATSAPP_APP_SECRET di backend.</p>}
          </details>
        </Card>
      )}

      <div className="mitra-settings-grid">
        <Card title="Akses & model">
          <label className="mitra-switch">
            <input type="checkbox" checked={form.enabled} onChange={(e) => set("enabled", e.target.checked)} />
            <span><strong>Mitra AI aktif</strong><small>Jika dimatikan, tombol dan menu Mitra AI disembunyikan untuk semua pengguna.</small></span>
          </label>
          <FormField label="Model OpenAI" hint={`Default server: ${provider.defaultModel}. Pastikan model mendukung function calling di Responses API.`}>
            {(id) => <Input id={id} value={form.model} onChange={(e) => set("model", e.target.value)} spellCheck={false} />}
          </FormField>
          <fieldset className="mitra-roles">
            <legend>Peran yang boleh memakai</legend>
            {data.roles.filter((r) => r !== "DRIVER").map((r) => (
              <label key={r} className="mitra-check">
                <input type="checkbox" checked={form.allowedRoles.includes(r)} disabled={r === "OWNER"} onChange={() => toggleRole(r)} />
                {ROLE_LABELS[r] || r}{r === "OWNER" ? " (selalu)" : ""}
              </label>
            ))}
            <small>Izin data tetap mengikuti hak akses masing-masing peran. Pengemudi tidak dapat memakai Mitra AI.</small>
          </fieldset>
          <p className="mitra-note">Status penyedia: {provider.configured ? <Badge tone="success" dot>Kunci API terpasang</Badge> : <Badge tone="danger" dot>Belum dikonfigurasi</Badge>} · penyimpanan respons di OpenAI: {provider.store ? "aktif" : "nonaktif"}</p>
        </Card>
        <Card title="Batas & biaya">
          <div className="mitra-field-grid">
            {FIELDS.map(([k, label, hint]) => (
              <FormField key={k} label={label} hint={hint}>{(id) => <Input id={id} type="number" inputMode="decimal" step="any" min="0" value={form[k]} onChange={(e) => set(k, e.target.value)} />}</FormField>
            ))}
          </div>
        </Card>
      </div>

      <Card title="Pemakaian 30 hari terakhir" subtitle="Jumlah jawaban per hari (zona waktu Asia/Jakarta).">
        <MitraChart v={{ type: "bar", title: "Permintaan per hari", format: "number", labels: daily.map((d) => d.date.slice(5)), series: [{ name: "Permintaan", values: daily.map((d) => d.requests) }] }} />
        <p className="mitra-note">Total 30 hari: {formatValue(daily.reduce((s, d) => s + d.requests, 0), "number")} permintaan · {formatValue(daily.reduce((s, d) => s + d.tokens, 0), "number")} token · {usd(daily.reduce((s, d) => s + d.costUsd, 0))} · {daily.reduce((s, d) => s + d.errors, 0)} galat</p>
      </Card>

      <Card title="Pemakaian per pengguna" flush>
        {!byUser.length ? <EmptyState title="Belum ada pemakaian" /> : (
          <div className="mitra-table-wrap"><table className="mitra-table">
            <thead><tr><th>Pengguna</th><th>Peran</th><th className="is-num">Percakapan</th><th className="is-num">Token</th></tr></thead>
            <tbody>{byUser.sort((a, b) => b.tokens - a.tokens).map((u, i) => <tr key={i}><td>{u.user}</td><td>{ROLE_LABELS[u.role] || u.role || "—"}</td><td className="is-num">{formatValue(u.conversations, "number")}</td><td className="is-num">{formatValue(u.tokens, "number")}</td></tr>)}</tbody>
          </table></div>
        )}
      </Card>

      <Logs />
    </Page>
  );
}
