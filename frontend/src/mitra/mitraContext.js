import { createContext, useContext, useEffect } from "react";

export const MitraCtx = createContext(null);

/** Mitra AI state shared by the sidebar link, floating panel and full page. */
export function useMitra() {
  return useContext(MitraCtx) || { access: { allowed: false }, enabled: false };
}

/**
 * Let a page tell Mitra AI what the user is looking at beyond the URL
 * (e.g. the selected truck or month). The server re-validates everything.
 *   useMitraPageContext({ filters: { truckId, month }, dateRange: { month } })
 */
export function useMitraPageContext(extra) {
  const ctx = useContext(MitraCtx);
  const key = JSON.stringify(extra || {});
  useEffect(() => {
    if (!ctx?.setPageExtra) return undefined;
    ctx.setPageExtra(JSON.parse(key));
    return () => ctx.setPageExtra(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ctx?.setPageExtra]);
}

export const WELCOME = "Halo! Saya Mitra AI, asisten perusahaan Anda. Tanyakan apa saja mengenai pesanan, perjalanan, pengeluaran, kendaraan, stok sparepart, dan operasional perusahaan.";

/** Suggested questions, tuned to the page the user is on. */
export function suggestionsFor(pathname = "") {
  if (/^\/orders\/[^/]+$/.test(pathname) && pathname !== "/orders/new") return ["Pesanan ini masih sisa berapa?", "Berapa trip yang masih jalan untuk pesanan ini?", "Kapan perkiraan pesanan ini selesai?"];
  if (/^\/trips\/[^/]+$/.test(pathname)) return ["Pengeluaran trip ini berapa?", "Berapa laba trip ini?", "Panjar trip ini berapa dan sudah dipakai untuk apa?"];
  if (pathname.startsWith("/expenses")) return ["Bandingkan pengeluaran bulan ini dengan bulan lalu.", "Ada pengeluaran yang aneh atau dobel bulan ini?", "Mobil mana yang paling boros bulan ini?"];
  if (pathname.startsWith("/inventory") || pathname.startsWith("/price-analytics")) return ["Stok apa saja yang hampir habis?", "Oli 15W-40 masih ada berapa?", "Mobil mana yang paling banyak menghabiskan oli dibanding jumlah trip 3 bulan terakhir?"];
  if (pathname.startsWith("/purchasing")) return ["Berapa total utang supplier kita?", "PO apa saja yang barangnya belum datang?", "Tagihan pemasok yang jatuh tempo minggu ini?"];
  if (pathname.startsWith("/trucks") || pathname.startsWith("/fleet")) return ["Ada berapa mobil yang belum pulang?", "STNK mobil mana yang habis dalam 30 hari?", "Bandingkan biaya armada bulan lalu."];
  return ["Bagaimana ringkasan operasional hari ini?", "Bandingkan pengeluaran bulan ini dengan bulan lalu.", "Ada yang perlu dicek dari pengeluaran 30 hari terakhir?", "Berapa total utang supplier kita?"];
}
