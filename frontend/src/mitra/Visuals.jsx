import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { compactValue, formatValue } from "./format";

// Visuals are rendered from validated backend data only; the model chooses
// where they appear but never supplies the numbers.
const PALETTE = ["#138b53", "#2563eb", "#d97706", "#7c3aed", "#0891b2", "#be123c"];

function Cards({ v }) {
  return (
    <div className="mitra-cards">
      {v.items.map((c, i) => (
        <div key={i} className={`mitra-card${c.tone ? ` is-${c.tone}` : ""}`}>
          <span>{c.label}</span>
          <strong>{formatValue(c.value, c.format)}</strong>
          {c.hint && <small>{c.hint}</small>}
        </div>
      ))}
    </div>
  );
}

function Table({ v }) {
  const [sort, setSort] = useState(null);
  const rows = useMemo(() => {
    if (!sort) return v.rows;
    return [...v.rows].sort((a, b) => {
      const x = a[sort.key]; const y = b[sort.key];
      if (x == null) return 1;
      if (y == null) return -1;
      const d = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "id");
      return sort.dir === "asc" ? d : -d;
    });
  }, [v.rows, sort]);
  const toggle = (key) => setSort((s) => (s?.key === key ? (s.dir === "desc" ? { key, dir: "asc" } : null) : { key, dir: "desc" }));
  return (
    <div className="mitra-table-wrap" data-keep-table="">
      <table className="mitra-table">
        <thead><tr>{v.columns.map((c) => (
          <th key={c.key} className={c.align === "right" ? "is-num" : undefined}>
            <button type="button" className="mitra-sort" onClick={() => toggle(c.key)} aria-label={`Urutkan ${c.label}`}>{c.label}{sort?.key === c.key ? (sort.dir === "desc" ? " ↓" : " ↑") : ""}</button>
          </th>
        ))}</tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i}>{v.columns.map((c, j) => (
            <td key={c.key} className={c.align === "right" ? "is-num" : undefined}>
              {j === 0 && r._href ? <Link to={r._href} className="mitra-link">{formatValue(r[c.key], c.format)}</Link> : formatValue(r[c.key], c.format)}
            </td>
          ))}</tr>
        ))}</tbody>
      </table>
      {v.truncated && <p className="mitra-note">Menampilkan 50 dari {v.truncated} baris.</p>}
      {v.note && <p className="mitra-note">{v.note}</p>}
    </div>
  );
}

function Chart({ v }) {
  const [hover, setHover] = useState(null);
  const box = useRef(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(260, Math.round(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const W = width; const H = width < 480 ? 200 : 230; const pad = { l: 58, r: 8, t: 12, b: 30 };
  const values = v.series.flatMap((s) => s.values).filter((x) => x != null);
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const span = max - min || 1;
  const n = v.labels.length;
  const iw = W - pad.l - pad.r; const ih = H - pad.t - pad.b;
  const y = (val) => pad.t + ih - ((val - min) / span) * ih;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => min + span * f);
  const step = Math.max(1, Math.ceil(n / Math.max(3, Math.floor(iw / 64))));
  const band = iw / Math.max(n, 1);
  return (
    <div className="mitra-chart" ref={box}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={v.title} preserveAspectRatio="xMidYMid meet">
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} className="mitra-grid" />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" className="mitra-axis">{compactValue(t, v.format)}</text>
          </g>
        ))}
        {v.labels.map((label, i) => (i % step === 0 ? (
          <text key={i} x={pad.l + band * i + band / 2} y={H - pad.b + 16} textAnchor="middle" className="mitra-axis">{String(label).length > 12 ? `${String(label).slice(0, 11)}…` : label}</text>
        ) : null))}
        {v.type === "bar" && v.series.map((s, si) => {
          const bw = Math.max(2, Math.min(56, band * 0.64) / v.series.length);
          return s.values.map((val, i) => val == null ? null : (
            <rect key={`${si}-${i}`} x={pad.l + band * i + (band - bw * v.series.length) / 2 + bw * si} y={Math.min(y(val), y(0))} width={bw} height={Math.max(1, Math.abs(y(val) - y(0)))} rx="2"
              fill={PALETTE[si % PALETTE.length]} opacity={hover == null || hover === i ? 1 : 0.45} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} />
          ));
        })}
        {v.type === "line" && v.series.map((s, si) => {
          const pts = s.values.map((val, i) => (val == null ? null : [pad.l + band * i + band / 2, y(val)])).filter(Boolean);
          return (
            <g key={si}>
              <polyline points={pts.map((p) => p.join(",")).join(" ")} fill="none" stroke={PALETTE[si % PALETTE.length]} strokeWidth="2.5" strokeLinejoin="round" />
              {pts.map((p, i) => <circle key={i} cx={p[0]} cy={p[1]} r={hover === i ? 5 : 3.5} fill="#fff" stroke={PALETTE[si % PALETTE.length]} strokeWidth="2" />)}
            </g>
          );
        })}
        {v.labels.map((_, i) => <rect key={`h${i}`} x={pad.l + band * i} y={pad.t} width={band} height={ih} fill="transparent" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onTouchStart={() => setHover(i)} />)}
      </svg>
      <div className="mitra-chart-foot">
        {v.series.length > 1 && <span className="mitra-legend">{v.series.map((s, i) => <span key={i}><i style={{ background: PALETTE[i % PALETTE.length] }} />{s.name}</span>)}</span>}
        <span className="mitra-chart-hover" aria-live="polite">{hover != null ? `${v.labels[hover]}: ${v.series.map((s) => `${v.series.length > 1 ? `${s.name} ` : ""}${formatValue(s.values[hover], v.format)}`).join(" · ")}` : "Arahkan ke grafik untuk melihat nilai"}</span>
      </div>
    </div>
  );
}

function Progress({ v }) {
  return (
    <div className="mitra-progress">
      {v.items.map((p, i) => {
        const ratio = p.max ? Math.max(0, Math.min(1, Number(p.value || 0) / Number(p.max))) : 0;
        return (
          <div key={i} className="mitra-progress-row">
            <div><span>{p.label}</span><strong>{formatValue(p.value, p.format)}{p.hint ? ` ${p.hint}` : ""}<small> · {Math.round(ratio * 100)}%</small></strong></div>
            <span className="mitra-progress-track"><i style={{ width: `${ratio * 100}%`, background: PALETTE[i % PALETTE.length] }} /></span>
          </div>
        );
      })}
    </div>
  );
}

export default function Visual({ visual }) {
  if (!visual) return null;
  const body = visual.type === "cards" ? <Cards v={visual} />
    : visual.type === "table" ? <Table v={visual} />
    : visual.type === "bar" || visual.type === "line" ? <Chart v={visual} />
    : visual.type === "progress" ? <Progress v={visual} /> : null;
  if (!body) return null;
  return (
    <figure className={`mitra-visual is-${visual.type}`}>
      {visual.title && <figcaption>{visual.title}</figcaption>}
      {body}
    </figure>
  );
}

export { Chart as MitraChart };
