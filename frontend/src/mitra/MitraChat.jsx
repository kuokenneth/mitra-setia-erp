import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { LuSparkles } from "react-icons/lu";
import { FiArrowUp, FiCheck, FiCopy, FiCornerDownRight, FiDownload, FiExternalLink, FiLoader, FiRefreshCw, FiSquare, FiAlertTriangle } from "react-icons/fi";
import Markdown from "./Markdown";
import Visual from "./Visuals";
import { plainText, splitSuggestions } from "./format";
import { downloadAnswerExcel } from "./mitraApi";
import { WELCOME, suggestionsFor, useMitra } from "./mitraContext";

function Steps({ steps, streaming, hasText }) {
  if (!steps?.length && !(streaming && !hasText)) return null;
  return (
    <ul className="mitra-steps" aria-live="polite">
      {(steps || []).map((s, i) => (
        <li key={i} className={s.done ? (s.ok === false ? "is-failed" : "is-done") : "is-running"}>
          {s.done ? (s.ok === false ? <FiAlertTriangle aria-hidden="true" /> : <FiCheck aria-hidden="true" />) : <FiLoader className="mitra-spin" aria-hidden="true" />}
          {s.label}{s.done && s.ok === false ? " — data tidak bisa diambil" : ""}
        </li>
      ))}
      {streaming && !hasText && !(steps || []).some((s) => !s.done) && <li className="is-running"><FiLoader className="mitra-spin" aria-hidden="true" />Memahami pertanyaan…</li>}
    </ul>
  );
}

function AssistantMessage({ m, isLast, busy, onRegenerate, onAsk }) {
  const [copied, setCopied] = useState(false);
  const [excel, setExcel] = useState("");
  const visuals = m.visuals || [];
  const { body, suggestions } = splitSuggestions(m.content);
  const canExport = visuals.length > 0 && !String(m.id).startsWith("tmp-") && m.status !== "ERROR";
  const exportExcel = async () => {
    setExcel("busy");
    try { await downloadAnswerExcel(m.id); setExcel(""); } catch (e) { setExcel(e.message || "Gagal membuat file Excel"); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(plainText(m.content)); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ }
  };
  return (
    <div className={`mitra-msg is-ai${m.status === "ERROR" ? " is-error" : ""}`}>
      <span className="mitra-avatar" aria-hidden="true"><LuSparkles /></span>
      <div className="mitra-bubble">
        <Steps steps={m.steps} streaming={m.streaming} hasText={!!body} />
        {body && (
          <div className="mitra-md">
            <Markdown text={body} renderVisual={(id) => (m.streaming ? <div className="mitra-visual-placeholder">Menyiapkan visual…</div> : <Visual visual={visuals.find((v) => v.id === id)} />)} />
            {m.streaming && <span className="mitra-caret" aria-hidden="true" />}
          </div>
        )}
        {excel && excel !== "busy" && <p className="mitra-warn" role="alert">{excel}</p>}
        {m.status === "TRUNCATED" && <p className="mitra-warn">Jawaban terpotong karena batas panjang. Minta rincian yang lebih spesifik.</p>}
        {!m.streaming && m.sources?.length > 0 && (
          <div className="mitra-sources">
            <span>Sumber</span>
            {m.sources.map((s, i) => <Link key={`${s.type}-${s.id}-${i}`} to={s.href} className="mitra-source">{s.label}<FiExternalLink aria-hidden="true" /></Link>)}
          </div>
        )}
        {!m.streaming && m.content && (
          <div className="mitra-actions">
            <button type="button" className="mitra-act" onClick={copy} aria-label="Salin jawaban">{copied ? <FiCheck /> : <FiCopy />}<span>{copied ? "Tersalin" : "Salin"}</span></button>
            {canExport && <button type="button" className="mitra-act is-excel" onClick={exportExcel} disabled={excel === "busy"} aria-label="Unduh jawaban sebagai Excel">{excel === "busy" ? <FiLoader className="mitra-spin" /> : <FiDownload />}<span>{excel === "busy" ? "Membuat Excel…" : "Unduh Excel"}</span></button>}
            {isLast && <button type="button" className="mitra-act" onClick={onRegenerate} disabled={busy} aria-label="Buat ulang jawaban"><FiRefreshCw /><span>Ulangi</span></button>}
          </div>
        )}
        {isLast && !m.streaming && !busy && suggestions.length > 0 && (
          <div className="mitra-followups" aria-label="Pertanyaan lanjutan">
            {suggestions.map((q) => <button type="button" className="mitra-followup" key={q} onClick={() => onAsk(q)}><FiCornerDownRight aria-hidden="true" />{q}</button>)}
          </div>
        )}
      </div>
    </div>
  );
}

export default function MitraChat({ chat, compact = false, header = null }) {
  const { access, pathname } = useMitra();
  const [text, setText] = useState("");
  const scroller = useRef(null);
  const input = useRef(null);
  const stick = useRef(true);
  const { messages, busy, loading, send, regenerate, stop } = chat;

  // Follow the stream while the user is at the bottom; stop when they scroll up.
  const onScroll = () => {
    const el = scroller.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);
  useEffect(() => { stick.current = true; }, [chat.conversationId]);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text]);

  const submit = (value) => {
    const message = (value ?? text).trim();
    if (!message || busy) return;
    stick.current = true;
    send(message);
    setText("");
  };
  const onKey = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
  };
  const lastAssistant = [...messages].reverse().find((m) => m.role === "ASSISTANT");
  const unconfigured = access.configured === false;

  return (
    <section className={`mitra-chat${compact ? " is-compact" : ""}`} aria-label="Percakapan Mitra AI">
      {header}
      <div className="mitra-scroll" ref={scroller} onScroll={onScroll}>
        {loading && <p className="mitra-loading"><FiLoader className="mitra-spin" aria-hidden="true" /> Memuat percakapan…</p>}
        {!loading && messages.length === 0 && (
          <div className="mitra-welcome">
            <span className="mitra-welcome-icon" aria-hidden="true"><LuSparkles /></span>
            <p>{WELCOME}</p>
            {unconfigured && <p className="mitra-warn">Mitra AI belum dikonfigurasi di server (OPENAI_API_KEY belum diatur).</p>}
            <div className="mitra-suggest">
              {suggestionsFor(pathname).map((s) => <button type="button" className="mitra-chip" key={s} onClick={() => submit(s)} disabled={busy || unconfigured}>{s}</button>)}
            </div>
          </div>
        )}
        {messages.map((m) => (m.role === "USER"
          ? <div key={m.id} className="mitra-msg is-user"><div className="mitra-bubble">{m.content}</div></div>
          : <AssistantMessage key={m.id} m={m} isLast={m === lastAssistant} busy={busy} onRegenerate={regenerate} onAsk={submit} />))}
      </div>
      <form className="mitra-composer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="mitra-input">
          <textarea ref={input} rows={1} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} maxLength={4000}
            placeholder={compact || (typeof window !== "undefined" && window.matchMedia?.("(max-width: 743px)").matches) ? "Tanya Mitra AI…" : "Tanya Mitra AI… mis. pengeluaran BK 1234 bulan lalu"} aria-label="Pertanyaan untuk Mitra AI" disabled={unconfigured} />
          {busy
            ? <button type="button" className="mitra-send is-stop" onClick={stop} aria-label="Hentikan jawaban"><FiSquare /></button>
            : <button type="submit" className="mitra-send" disabled={!text.trim() || unconfigured} aria-label="Kirim pertanyaan"><FiArrowUp /></button>}
        </div>
        <p className="mitra-disclaimer">Mitra AI hanya membaca data ERP dan tidak dapat mengubah transaksi. Periksa kembali angka penting.</p>
      </form>
    </section>
  );
}
