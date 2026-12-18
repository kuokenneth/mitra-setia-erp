// One Mitra AI turn: model ↔ tools loop with streaming. Pure orchestration —
// persistence and HTTP live in routes/ai.js so this can be tested in isolation.
const { toolsFor, runTool } = require("./registry");
const { instructions } = require("./prompt");
const { streamTurn } = require("./openai");
const { stamp } = require("./time");

const MAX_ROUNDS = 6;
const MAX_CALLS_PER_ROUND = 6;
const MAX_TOTAL_CALLS = 16;

const TOOL_LABELS = {
  searchOrders: "Mencari pesanan", getOrderProgress: "Menghitung progres pesanan", searchTrips: "Mencari perjalanan", getTripDetails: "Mengambil detail & biaya trip",
  searchTrucks: "Mengecek armada", getTruckOverview: "Mengecek mobil", getTruckExpenses: "Menghitung pengeluaran mobil", getTruckMaintenanceHistory: "Membaca riwayat servis",
  compareFleetCosts: "Membandingkan biaya armada", getDriverPerformance: "Menganalisis kinerja supir", searchInventoryItems: "Mengecek stok", getInventoryMovements: "Membaca pergerakan stok",
  getSparePartUsage: "Menghitung pemakaian sparepart", getRestockRecommendations: "Menghitung saran beli ulang", getExpenseSummary: "Merangkum pengeluaran", findExpensesByAmount: "Mencari pengeluaran berdasarkan nominal", compareExpenses: "Membandingkan pengeluaran",
  getSupplierPayables: "Menghitung utang pemasok", getCustomerReceivables: "Menghitung piutang", getRevenueSummary: "Merangkum pendapatan", getPurchaseOrders: "Mengecek purchase order",
  getSparePartPriceHistory: "Membaca riwayat harga", getOperationalSummary: "Merangkum operasional", queryRecords: "Menjalankan kueri data",
};

const MARKER = /\[\[visual:(v\d+)\]\]/g;

/** Keep only visuals the answer places; fall back to one when none are placed. */
function selectVisuals(content, visuals) {
  const ids = [...content.matchAll(MARKER)].map((m) => m[1]);
  const placed = ids.filter((id, i) => ids.indexOf(id) === i).map((id) => visuals.find((v) => v.id === id)).filter(Boolean).slice(0, 4);
  if (placed.length || !visuals.length || /\n\|.+\|\n/.test(content)) return { visuals: placed, content: content.replace(MARKER, (m, id) => (placed.some((v) => v.id === id) ? m : "")) };
  const fallback = visuals.find((v) => v.type === "cards") || visuals.find((v) => v.type === "progress") || visuals[0];
  return { visuals: [fallback], content: `${content.trimEnd()}\n\n[[visual:${fallback.id}]]` };
}

/**
 * @param {object} p
 *   prisma, user, settings, history [{role, content}], summary, entities, pageSummary,
 *   message, emit(event, data), signal, now, streamTurnImpl, log(entry)
 */
async function runAgent(p) {
  const now = p.now || new Date();
  const turn = { visualSeq: 0, visuals: [], sources: [], entities: [] };
  const tools = toolsFor(p.user);
  const sys = instructions({ user: p.user, now, pageSummary: p.pageSummary, entities: p.entities, summary: p.summary });
  const input = [
    ...(p.history || []).map((m) => ({ role: m.role === "USER" ? "user" : "assistant", content: String(m.content || "").slice(0, 2400) })),
    { role: "user", content: p.message },
  ];
  const callTurn = p.streamTurnImpl || streamTurn;
  const usage = { input: 0, output: 0 };
  const toolCalls = [];
  let content = "";
  let totalCalls = 0;
  let status = "COMPLETE";
  const ctx = { prisma: p.prisma, user: p.user, now, turn, stamp: stamp(now), log: p.log, timeoutMs: 20000 };

  for (let round = 1; round <= MAX_ROUNDS; round += 1) {
    const lastRound = round === MAX_ROUNDS || totalCalls >= MAX_TOTAL_CALLS;
    if (content && !content.endsWith("\n\n")) { const gap = content.endsWith("\n") ? "\n" : "\n\n"; content += gap; p.emit?.("delta", { text: gap }); }
    const r = await callTurn({
      model: p.settings.model, instructions: sys, input, tools: lastRound ? [] : tools,
      maxOutputTokens: p.settings.maxOutputTokens, timeoutMs: p.settings.requestTimeoutSec * 1000, signal: p.signal,
      onTextDelta: (d) => { content += d; p.emit?.("delta", { text: d }); },
    });
    usage.input += r.usage.input;
    usage.output += r.usage.output;
    if (r.status === "incomplete" && r.incompleteReason === "max_output_tokens") status = "TRUNCATED";
    const calls = (r.output || []).filter((i) => i.type === "function_call");
    if (!calls.length || lastRound) break;
    input.push(...r.output);
    for (const [index, call] of calls.entries()) {
      if (index >= MAX_CALLS_PER_ROUND || totalCalls >= MAX_TOTAL_CALLS) {
        input.push({ type: "function_call_output", call_id: call.call_id, output: JSON.stringify({ status: "skipped", message: "Terlalu banyak panggilan alat dalam satu jawaban. Jawab dengan data yang sudah ada." }) });
        continue;
      }
      totalCalls += 1;
      p.emit?.("tool", { name: call.name, label: TOOL_LABELS[call.name] || "Mengambil data" });
      const res = await runTool(ctx, call.name, call.arguments);
      input.push({ type: "function_call_output", call_id: call.call_id, output: res.output });
      toolCalls.push({ name: call.name, args: safeParse(call.arguments), ok: res.ok });
      p.emit?.("tool_done", { name: call.name, ok: res.ok });
    }
  }

  const picked = selectVisuals(content.trim() ? content : "Maaf, saya belum bisa menyusun jawaban. Silakan ulangi pertanyaan.", turn.visuals);
  const dedupEntities = [];
  for (const e of turn.entities.reverse()) if (!dedupEntities.some((x) => x.type === e.type && x.id === e.id)) dedupEntities.push(e);
  return {
    content: picked.content, visuals: picked.visuals, sources: turn.sources.slice(0, 12), entities: dedupEntities.slice(0, 10),
    toolCalls, usage, model: p.settings.model, status,
  };
}

function safeParse(s) { try { return typeof s === "string" ? JSON.parse(s) : s; } catch { return null; } }

module.exports = { runAgent, selectVisuals, TOOL_LABELS, MAX_ROUNDS };
