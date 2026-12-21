import { API_BASE, api, getAccessToken, uploadFiles } from "../api";

const qs = (params) => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "")).toString();

export const archiveApi = {
  folders: () => api("/archive/folders"),
  createFolder: (name) => api("/archive/folders", { method: "POST", body: JSON.stringify({ name }) }),
  renameFolder: (id, name) => api(`/archive/folders/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
  deleteFolder: (id) => api(`/archive/folders/${id}`, { method: "DELETE" }),
  list: (params) => api(`/archive/documents?${qs(params)}`),
  get: (id) => api(`/archive/documents/${id}`),
  create: (data) => api("/archive/documents", { method: "POST", body: JSON.stringify(data) }),
  update: (id, data) => api(`/archive/documents/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  remove: (id) => api(`/archive/documents/${id}`, { method: "DELETE" }),
  restore: (id) => api(`/archive/documents/${id}/restore`, { method: "POST" }),
  email: (id, data) => api(`/archive/documents/${id}/email`, { method: "POST", body: JSON.stringify(data) }),
  lookup: (q) => api(`/archive/lookup?${qs({ q })}`),
};

export const TYPE_OPTIONS = [
  ["BERITA_ACARA", "Berita Acara"],
  ["SURAT_JALAN", "Surat Jalan"],
  ["INVOICE", "Invoice / Tagihan"],
  ["BUKTI_BAYAR", "Bukti Bayar"],
  ["FAKTUR_PAJAK", "Faktur Pajak"],
  ["KONTRAK", "Kontrak / Perjanjian"],
  ["SURAT_LEGAL", "Surat Legal / Izin"],
  ["LAINNYA", "Lainnya"],
];
export const typeLabel = (t) => TYPE_OPTIONS.find(([k]) => k === t)?.[1] || "Lainnya";

export const isImageType = (mime) => /^image\//i.test(mime || "");
export const isPdfType = (mime) => /pdf/i.test(mime || "");

export const dateLabel = (d) => (d ? new Date(d).toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "short", year: "numeric" }) : "");
export const dayValue = (d) => (d ? new Date(new Date(d).getTime() + 7 * 3600e3).toISOString().slice(0, 10) : "");
export const sizeLabel = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Download (or open) the combined PDF of a document. */
export async function fetchDocumentPdf(id, { withInfo = false } = {}) {
  const token = getAccessToken();
  const res = await fetch(`${API_BASE}/archive/documents/${encodeURIComponent(id)}/pdf?${qs({ info: withInfo ? "1" : "" })}`, {
    credentials: "include",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    let message = `Gagal membuat PDF (${res.status})`;
    try { message = (await res.json()).error || message; } catch { /* binary */ }
    throw new Error(message);
  }
  const name = res.headers.get("content-disposition")?.match(/filename="?([^";]+)"?/)?.[1] || "dokumen.pdf";
  return { blob: await res.blob(), name };
}

export function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Phone photos are large: scale down to max 2000px JPEG (still sharp enough for documents). */
export async function compressImage(file) {
  if (!file?.type?.startsWith("image/") || file.size < 1.2 * 1024 * 1024 || typeof createImageBitmap !== "function") return file;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "foto"}.jpg`, { type: "image/jpeg", lastModified: Date.now() });
  } catch {
    return file;
  }
}

/** Upload new local files (max 10 per request) and return [{ storedFileId, fileName, mimeType, size }]. */
export async function uploadLocalFiles(files, onProgress) {
  const prepared = [];
  for (const f of files) prepared.push(await compressImage(f));
  const out = [];
  for (let i = 0; i < prepared.length; i += 10) {
    const batch = prepared.slice(i, i + 10);
    const items = await uploadFiles(batch, { onProgress: (p) => onProgress?.(Math.round(((i + (p / 100) * batch.length) / prepared.length) * 100)) });
    for (const it of items) out.push({ storedFileId: String(it.url || "").split("/").pop(), fileName: it.fileName, mimeType: it.mimeType, size: it.size });
  }
  return out;
}
