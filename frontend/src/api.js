export const API_BASE =
  (import.meta.env.VITE_API_URL || "http://localhost:4000").replace(/\/$/, "");

export function getAccessToken() {
  return sessionStorage.getItem("accessToken");
}

export function apiAssetUrl(value) {
  const url = String(value || "").trim();
  if (!url) return "";
  if (/^(https?:|data:|blob:)/i.test(url)) return url;
  return `${API_BASE}${url.startsWith("/") ? "" : "/"}${url}`;
}

export async function uploadFiles(fileList, options = {}) {
  const files = Array.from(fileList || []);
  if (!files.length) return [];

  const fd = new FormData();
  files.forEach((file) => fd.append("files", file));
  const token = getAccessToken();
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE}/api/uploads`);
    xhr.withCredentials = true;
    if (options.timeoutMs) {
      xhr.timeout = options.timeoutMs;
      xhr.ontimeout = () => reject(new Error("Server belum mengonfirmasi foto. Penerimaan belum dikirim. Periksa koneksi lalu coba lagi."));
    }
    xhr.upload.onload = () => options.onSent?.();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || typeof options.onProgress !== "function") return;
      options.onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)), event.loaded, event.total);
    };
    xhr.onerror = () => reject(new Error("Upload gagal karena koneksi terputus"));
    xhr.onabort = () => reject(new Error("Upload dibatalkan"));
    xhr.onload = () => {
      let data = {};
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : {};
      } catch {
        data = { raw: xhr.responseText };
      }
      if (xhr.status < 200 || xhr.status >= 300) return reject(new Error(data?.error || data?.message || `Upload gagal (${xhr.status})`));
      if (typeof options.onProgress === "function") options.onProgress(100, files.reduce((sum, file) => sum + file.size, 0), files.reduce((sum, file) => sum + file.size, 0));
      resolve(data?.items || []);
    };
    xhr.send(fd);
  });
}

export async function api(path, options = {}) {
  const url = `${API_BASE}${path.startsWith("/") ? "" : "/"}${path}`;

  const token = getAccessToken();
  const res = await fetch(url, {
    method: options.method || "GET",
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
    credentials: "include", // keep this (works for Chrome cookie too)
  });

  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }

  if (!res.ok) throw new Error(data?.error || data?.message || `Request failed (${res.status})`);
  return data;
}

export async function openPrintDocument(path, existingPopup = null, { writeToPopup = false, printData } = {}) {
  const popup = existingPopup || window.open("", "_blank");
  try {
    if (!popup) throw new Error("Popup diblokir browser");
    popup.document.open();
    popup.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Menyiapkan dokumen…</title></head><body style="font-family:Arial,sans-serif;padding:24px;color:#334c3e">Menyiapkan dokumen cetak…</body></html>');
    popup.document.close();
    const token = getAccessToken();
    const url = `${API_BASE}${path.startsWith("/") ? "" : "/"}${path}`;
    const response = await fetch(url, {
      cache: "no-store",
      credentials: "include",
      ...(printData ? { method: "POST", body: JSON.stringify(printData) } : {}),
      headers: { ...(printData ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    if (response.ok && response.headers.get("content-type")?.includes("application/pdf")) {
      const pdfUrl = URL.createObjectURL(await response.blob());
      popup.location.replace(pdfUrl);
      window.setTimeout(() => URL.revokeObjectURL(pdfUrl), 60000);
      return;
    }
    const html = await response.text();
    if (!response.ok) {
      let message = `Dokumen tidak dapat dibuat (${response.status}). Silakan coba lagi.`;
      try {
        const data = JSON.parse(html);
        message = data?.error || data?.message || message;
      } catch {
        if (html.trim() && !/<[^>]+>/.test(html)) message = html;
      }
      throw new Error(message);
    }
    if (!html.trim()) throw new Error("Dokumen cetak kosong");
    if (writeToPopup) {
      popup.document.open();
      popup.document.write(html);
      popup.document.close();
      return;
    }
    const documentUrl = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    popup.location.replace(documentUrl);
    window.setTimeout(() => URL.revokeObjectURL(documentUrl), 60000);
  } catch (error) {
    popup?.close();
    throw error;
  }
}


// ✅ Profile APIs
export function getMe() {
  return api("/users/me");
}

export function updateMe(payload) {
  return api("/users/me", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}
