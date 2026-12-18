import { API_BASE, api, getAccessToken } from "../api";

export const mitraApi = {
  access: () => api("/ai/access"),
  list: () => api("/ai/conversations"),
  create: () => api("/ai/conversations", { method: "POST", body: JSON.stringify({}) }),
  get: (id) => api(`/ai/conversations/${encodeURIComponent(id)}`),
  rename: (id, title) => api(`/ai/conversations/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ title }) }),
  remove: (id) => api(`/ai/conversations/${encodeURIComponent(id)}`, { method: "DELETE" }),
  settings: () => api("/ai/settings"),
  saveSettings: (data) => api("/ai/settings", { method: "PUT", body: JSON.stringify(data) }),
  logs: (kind, page = 1) => api(`/ai/logs?${new URLSearchParams({ ...(kind ? { kind } : {}), page: String(page) })}`),
};

/**
 * POST /ai/chat and read the server-sent events as they arrive.
 * onEvent(name, data) is called for meta | tool | tool_done | delta | done | error.
 */
export async function streamChat({ body, signal, onEvent }) {
  const token = getAccessToken();
  const res = await fetch(`${API_BASE}/ai/chat`, {
    method: "POST",
    credentials: "include",
    signal,
    headers: { "Content-Type": "application/json", Accept: "text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let message = `Permintaan gagal (${res.status})`;
    try { const data = await res.json(); message = data?.error || data?.message || message; } catch { /* not json */ }
    const error = new Error(message);
    error.status = res.status;
    throw error;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const event = block.match(/^event: (.*)$/m)?.[1] || "message";
      const raw = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
      if (!raw) continue;
      let data = null;
      try { data = JSON.parse(raw); } catch { continue; }
      onEvent(event, data);
    }
  }
}
