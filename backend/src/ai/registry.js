// Mitra AI tool registry: one place that validates arguments, checks the
// caller's ERP permissions, runs the read-only handler with a time limit,
// caps the result size, assigns visual ids and logs every execution.
const { readOnlyPrisma } = require("./readOnlyPrisma");

const OPS = ["OWNER", "ADMIN", "STAFF"];
const WORKSHOP = ["OWNER", "ADMIN", "STAFF", "SPAREPART_ADMIN"];
const fleetReport = (u) => u.canViewFleetProfitability !== false;
const priceReport = (u) => u.canViewPriceAnalytics !== false;
const workshopPages = (u) => !u.allowedPages || ["/inventory", "/purchasing", "/maintenance"].some((p) => u.allowedPages.includes(p));
const fullPages = (u) => !u.allowedPages;

// Permission rules mirror the ERP routes each tool reads from.
const ACCESS = {
  searchOrders: { roles: OPS, check: fullPages }, getOrderProgress: { roles: OPS, check: fullPages },
  searchTrips: { roles: OPS, check: fullPages }, getTripDetails: { roles: OPS, check: fullPages },
  searchTrucks: { roles: OPS, check: fullPages }, getTruckOverview: { roles: OPS, check: fullPages },
  getTruckExpenses: { roles: OPS, check: fullPages }, getTruckMaintenanceHistory: { roles: WORKSHOP, check: workshopPages },
  compareFleetCosts: { roles: OPS, check: (u) => fullPages(u) && fleetReport(u) }, getDriverPerformance: { roles: OPS, check: fullPages },
  searchInventoryItems: { roles: WORKSHOP, check: workshopPages }, getInventoryMovements: { roles: WORKSHOP, check: workshopPages },
  getSparePartUsage: { roles: WORKSHOP, check: workshopPages }, getRestockRecommendations: { roles: WORKSHOP, check: workshopPages },
  getPurchaseOrders: { roles: WORKSHOP, check: workshopPages }, getSparePartPriceHistory: { roles: WORKSHOP, check: (u) => workshopPages(u) && priceReport(u) },
  getExpenseSummary: { roles: OPS, check: fullPages }, findExpensesByAmount: { roles: OPS, check: fullPages }, findAnomalies: { roles: OPS, check: fullPages }, compareExpenses: { roles: OPS, check: fullPages },
  getSupplierPayables: { roles: WORKSHOP, check: workshopPages }, getCustomerReceivables: { roles: OPS, check: fullPages },
  getRevenueSummary: { roles: ["OWNER", "ADMIN"], check: fullPages }, getOperationalSummary: { roles: OPS, check: fullPages },
  queryRecords: { roles: ["OWNER", "ADMIN"], check: fullPages },
};

const MODULES = ["orders", "trips", "trucks", "inventory", "finance", "operations", "anomalies", "query"];
const ALL = MODULES.flatMap((m) => require(`./tools/${m}`).definitions);
const BY_NAME = new Map(ALL.map((t) => [t.name, t]));

const DEFAULT_TIMEOUT_MS = 20000;
// Each tool result is resent on every later round of the same answer; keep it compact.
const MAX_RESULT_CHARS = 16000;

function allowed(tool, user) {
  const rule = ACCESS[tool.name];
  if (!rule) return false; // unregistered tools are never exposed
  return rule.roles.includes(user.role) && (!rule.check || rule.check(user));
}

/** Tool definitions in the Responses API format, filtered for this user. */
function toolsFor(user) {
  return ALL.filter((t) => allowed(t, user)).map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.parameters, strict: false }));
}

// Keep the payload small: shorten long arrays first, then hard-cut.
function capResult(data) {
  let text = JSON.stringify(data, (k, v) => (typeof v === "bigint" ? Number(v) : v));
  if (text.length <= MAX_RESULT_CHARS) return { text, truncated: false };
  const shrink = (v) => (Array.isArray(v) ? v.slice(0, 10).map(shrink) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shrink(x)])) : v);
  text = JSON.stringify(shrink(data), (k, v) => (typeof v === "bigint" ? Number(v) : v));
  if (text.length > MAX_RESULT_CHARS) text = `${text.slice(0, MAX_RESULT_CHARS)}…`;
  return { text, truncated: true };
}

function withTimeout(promise, ms, name) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(`Pengambilan data "${name}" melebihi batas waktu`), { code: "TOOL_TIMEOUT" })), ms); })]).finally(() => clearTimeout(timer));
}

/**
 * Execute one tool call.
 * @param {object} ctx { prisma, user, now, turn: { visualSeq, visuals, sources, entities }, log(entry) }
 * @returns {{ output: string, ok: boolean }} output is the JSON string sent back to the model
 */
async function runTool(ctx, name, rawArgs) {
  const started = Date.now();
  const tool = BY_NAME.get(name);
  const finish = (ok, payload, extra = {}) => {
    ctx.log?.({ kind: ok ? "TOOL" : "ERROR", toolName: name, args: safeArgs(rawArgs), ok, durationMs: Date.now() - started, ...extra });
    return { ok, output: JSON.stringify(payload) };
  };
  if (!tool || !allowed(tool, ctx.user)) {
    return finish(false, { status: "forbidden", message: "Alat ini tidak tersedia untuk peran pengguna. Sampaikan bahwa data tersebut tidak dapat diakses." }, { error: "forbidden" });
  }
  let args;
  try {
    args = typeof rawArgs === "string" ? (rawArgs.trim() ? JSON.parse(rawArgs) : {}) : rawArgs || {};
  } catch {
    return finish(false, { status: "invalid_arguments", message: "Argumen bukan JSON yang valid." }, { error: "bad json" });
  }
  const parsed = tool.schema.safeParse(args);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    return finish(false, { status: "invalid_arguments", issues }, { error: issues.join("; ") });
  }
  try {
    const db = readOnlyPrisma(ctx.prisma);
    const result = await withTimeout(tool.handler({ db, user: ctx.user, now: ctx.now || new Date() }, parsed.data), ctx.timeoutMs || DEFAULT_TIMEOUT_MS, name);
    const turn = ctx.turn;
    const visualIds = [];
    for (const v of result.visuals || []) {
      if (!v || (v.type === "cards" && !v.items?.length) || (v.type === "table" && !v.rows?.length) || (v.type === "progress" && !v.items?.length)) continue;
      const id = `v${++turn.visualSeq}`;
      turn.visuals.push({ id, tool: name, ...v });
      visualIds.push({ id, type: v.type, title: v.title });
    }
    for (const s of result.sources || []) if (s?.href && !turn.sources.some((x) => x.type === s.type && x.id === s.id)) turn.sources.push(s);
    for (const e of result.entities || []) if (e?.id) turn.entities.push(e);
    const payload = { ...result.data, ...(visualIds.length ? { visualsAvailable: visualIds } : {}), retrievedAt: ctx.stamp };
    const { text, truncated } = capResult(payload);
    const summary = result.data?.status ? `${result.data.status}` : `${visualIds.length} visual, ${text.length} chars${truncated ? " (dipotong)" : ""}`;
    ctx.log?.({ kind: "TOOL", toolName: name, args: parsed.data, ok: true, durationMs: Date.now() - started, resultSummary: summary });
    return { ok: true, output: text };
  } catch (error) {
    const message = error?.name === "ReadOnlyViolation" ? error.message : error?.code === "TOOL_TIMEOUT" ? error.message : `Gagal mengambil data: ${String(error?.message || error).slice(0, 200)}`;
    return finish(false, { status: "error", message, hint: "Sampaikan ke pengguna bahwa data tidak dapat diambil saat ini; jangan mengarang angka." }, { error: String(error?.stack || error).slice(0, 2000) });
  }
}

function safeArgs(raw) {
  try { return typeof raw === "string" ? JSON.parse(raw) : raw; } catch { return { raw: String(raw).slice(0, 500) }; }
}

module.exports = { toolsFor, runTool, allowed, ALL, BY_NAME, ACCESS, capResult };
