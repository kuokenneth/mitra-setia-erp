// Minimal OpenAI Responses API client (streaming, tool calling) on Node fetch.
// The API key is read from the environment on the server only.
const DEFAULT_BASE = "https://api.openai.com/v1";

class ProviderError extends Error {
  constructor(message, { status, retryable = false, code } = {}) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.retryable = retryable;
    this.code = code;
  }
}

function config() {
  return {
    apiKey: process.env.OPENAI_API_KEY || "",
    baseUrl: (process.env.OPENAI_BASE_URL || DEFAULT_BASE).replace(/\/$/, ""),
    // false (default): OpenAI does not retain responses; reasoning state is carried encrypted.
    store: String(process.env.OPENAI_STORE || "false") === "true",
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Parse a text/event-stream body into JSON events. */
async function* sseEvents(body) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
      if (!data || data === "[DONE]") continue;
      try { yield JSON.parse(data); } catch { /* ignore keep-alive noise */ }
    }
  }
}

/**
 * One streamed model turn.
 * @param {object} p { model, instructions, input, tools, maxOutputTokens, timeoutMs, signal, onTextDelta, fetchImpl }
 * @returns {Promise<{ output: any[], text: string, usage: { input: number, output: number }, status: string }>}
 */
async function streamTurn(p) {
  const cfg = config();
  if (!cfg.apiKey) throw new ProviderError("OPENAI_API_KEY belum diatur di server.", { code: "NO_KEY" });
  const fetchImpl = p.fetchImpl || fetch;
  const body = {
    model: p.model, instructions: p.instructions, input: p.input, stream: true, store: cfg.store,
    max_output_tokens: p.maxOutputTokens, parallel_tool_calls: true,
    ...(p.tools?.length ? { tools: p.tools, tool_choice: p.toolChoice || "auto" } : {}),
    // Groups this user's requests on the same cache shard (higher cache-hit rate).
    ...(p.cacheKey ? { prompt_cache_key: p.cacheKey } : {}),
    ...(cfg.store ? {} : { include: ["reasoning.encrypted_content"] }),
  };
  let attempt = 0;
  for (;;) {
    attempt += 1;
    const controller = new AbortController();
    const onAbort = () => controller.abort(p.signal?.reason);
    p.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new ProviderError("Waktu tunggu AI habis.", { code: "TIMEOUT", retryable: false })), p.timeoutMs || 60000);
    let streamed = false;
    try {
      const res = await fetchImpl(`${cfg.baseUrl}/responses`, {
        method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}`, Accept: "text/event-stream" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        let message = detail;
        try { message = JSON.parse(detail)?.error?.message || detail; } catch { /* plain text */ }
        // Optional cost hint not accepted by this model/endpoint: drop it and retry once.
        if (res.status === 400 && body.prompt_cache_key && /prompt_cache_key/i.test(String(message))) {
          delete body.prompt_cache_key;
          attempt -= 1;
          continue;
        }
        throw new ProviderError(`Layanan AI menolak permintaan (${res.status}): ${String(message).slice(0, 300)}`, { status: res.status, retryable: res.status === 429 || res.status >= 500 });
      }
      let text = "";
      let final = null;
      for await (const event of sseEvents(res.body)) {
        if (event.type === "response.output_text.delta" && event.delta) {
          streamed = true;
          text += event.delta;
          p.onTextDelta?.(event.delta);
        } else if (event.type === "response.completed" || event.type === "response.incomplete") {
          final = event.response;
        } else if (event.type === "response.failed" || event.type === "error") {
          const err = event.response?.error || event.error || event;
          throw new ProviderError(`Layanan AI gagal: ${String(err?.message || "tanpa keterangan").slice(0, 300)}`, { retryable: !streamed && /overload|rate|timeout|server/i.test(String(err?.code || err?.message)) });
        }
      }
      if (!final) throw new ProviderError("Respons AI terputus sebelum selesai.", { retryable: !streamed, code: "INCOMPLETE" });
      return {
        output: final.output || [], text, status: final.status,
        incompleteReason: final.incomplete_details?.reason || null,
        usage: { input: final.usage?.input_tokens || 0, output: final.usage?.output_tokens || 0, cached: final.usage?.input_tokens_details?.cached_tokens || 0 },
      };
    } catch (error) {
      const reason = controller.signal.aborted ? controller.signal.reason : null;
      const err = reason instanceof ProviderError ? reason : p.signal?.aborted ? new ProviderError("Dibatalkan pengguna.", { code: "ABORTED" }) : error instanceof ProviderError ? error : new ProviderError(`Koneksi ke layanan AI gagal: ${error?.message || error}`, { retryable: true, code: "NETWORK" });
      // Retry only when nothing has been shown to the user yet.
      if (err.retryable && !streamed && attempt < 3 && !p.signal?.aborted) { await sleep(600 * attempt ** 2); continue; }
      throw err;
    } finally {
      clearTimeout(timer);
      p.signal?.removeEventListener("abort", onAbort);
    }
  }
}

/** Non-streamed helper (used for conversation summaries). */
async function complete({ model, instructions, input, maxOutputTokens = 400, timeoutMs = 30000, fetchImpl }) {
  const r = await streamTurn({ model, instructions, input, maxOutputTokens, timeoutMs, fetchImpl });
  return { text: r.text, usage: r.usage };
}

module.exports = { streamTurn, complete, sseEvents, ProviderError, config };
