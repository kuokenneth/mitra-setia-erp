import { useEffect, useRef, useState } from "react";
import { apiAssetUrl, getAccessToken } from "../api";

const cache = new Map(); // url -> Promise<objectURL>

function load(url) {
  if (!cache.has(url)) {
    const token = getAccessToken();
    cache.set(url, fetch(apiAssetUrl(url), { credentials: "include", headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.blob(); })
      .then((b) => URL.createObjectURL(b))
      .catch((e) => { cache.delete(url); throw e; }));
  }
  return cache.get(url);
}

/** Plain (non-interactive) thumbnail of a protected image — safe to place inside a button. */
export default function ArchiveThumb({ url, alt = "" }) {
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    let alive = true;
    const el = ref.current;
    const start = () => load(url).then((s) => alive && setSrc(s)).catch(() => alive && setFailed(true));
    if (!el || typeof IntersectionObserver === "undefined") { start(); return () => { alive = false; }; }
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { io.disconnect(); start(); } }, { rootMargin: "200px" });
    io.observe(el);
    return () => { alive = false; io.disconnect(); };
  }, [url]);
  return (
    <span ref={ref} className={`arc-thumb-img${src ? " is-loaded" : ""}${failed ? " is-failed" : ""}`}>
      {src ? <img src={src} alt={alt} decoding="async" /> : null}
    </span>
  );
}
