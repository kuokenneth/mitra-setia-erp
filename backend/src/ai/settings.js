// Mitra AI settings (singleton row) and usage limits.
const { jakartaDay, startOfDay, currentMonth } = require("./time");

const DEFAULTS = {
  id: "default", enabled: true, model: process.env.MITRA_AI_MODEL || "gpt-6.2-sol", allowedRoles: ["OWNER"],
  dailyRequestLimit: 200, monthlyRequestLimit: 3000, monthlyTokenLimit: 5000000, maxOutputTokens: 1600, requestTimeoutSec: 60,
  inputPricePerMTokUsd: 2, outputPricePerMTokUsd: 10, usdToIdr: 16500,
};
const ROLES = ["OWNER", "ADMIN", "SPAREPART_ADMIN", "STAFF"];

let cache = null;
async function loadSettings(prisma, { fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cache.at < 15000) return cache.value;
  let row = null;
  try { row = await prisma.aiSetting.findUnique({ where: { id: "default" } }); } catch { row = null; }
  const value = { ...DEFAULTS, ...(row || {}) };
  // OWNER always keeps access so the feature can never lock its own admin out.
  value.allowedRoles = [...new Set(["OWNER", ...(value.allowedRoles || [])])].filter((r) => ROLES.includes(r));
  cache = { at: Date.now(), value };
  return value;
}
const clearSettingsCache = () => { cache = null; };

function validateSettings(input) {
  const out = {};
  const int = (k, min, max) => { if (input[k] == null) return; const n = Math.round(Number(input[k])); if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${k} harus ${min}–${max}`); out[k] = n; };
  const num = (k, min, max) => { if (input[k] == null) return; const n = Number(input[k]); if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${k} harus ${min}–${max}`); out[k] = n; };
  if (input.enabled != null) out.enabled = Boolean(input.enabled);
  if (input.model != null) {
    const m = String(input.model).trim();
    if (!/^[a-zA-Z0-9._:-]{2,64}$/.test(m)) throw new Error("Nama model tidak valid");
    out.model = m;
  }
  if (input.allowedRoles != null) {
    if (!Array.isArray(input.allowedRoles)) throw new Error("allowedRoles harus daftar");
    out.allowedRoles = [...new Set(["OWNER", ...input.allowedRoles.filter((r) => ROLES.includes(r))])];
  }
  int("dailyRequestLimit", 1, 100000); int("monthlyRequestLimit", 1, 3000000); int("monthlyTokenLimit", 10000, 2000000000);
  int("maxOutputTokens", 200, 16000); int("requestTimeoutSec", 10, 300);
  num("inputPricePerMTokUsd", 0, 1000); num("outputPricePerMTokUsd", 0, 1000); int("usdToIdr", 1, 1000000);
  return out;
}

const canUse = (settings, user) => Boolean(user && settings.enabled && settings.allowedRoles.includes(user.role) && user.role !== "DRIVER");

/** Company-wide usage counters (assistant replies) for limits and the settings page. */
async function usageCounters(prisma, now = new Date()) {
  const dayStart = startOfDay(jakartaDay(now));
  const monthStart = startOfDay(`${currentMonth(now)}-01`);
  const [day, month] = await Promise.all([
    prisma.aiMessage.aggregate({ where: { role: "ASSISTANT", createdAt: { gte: dayStart } }, _count: { _all: true }, _sum: { inputTokens: true, outputTokens: true, costMicroUsd: true } }),
    prisma.aiMessage.aggregate({ where: { role: "ASSISTANT", createdAt: { gte: monthStart } }, _count: { _all: true }, _sum: { inputTokens: true, outputTokens: true, costMicroUsd: true } }),
  ]);
  const shape = (a) => ({ requests: a._count._all, inputTokens: a._sum.inputTokens || 0, outputTokens: a._sum.outputTokens || 0, costUsd: (a._sum.costMicroUsd || 0) / 1e6 });
  return { today: shape(day), month: shape(month) };
}

function limitError(settings, usage) {
  if (usage.today.requests >= settings.dailyRequestLimit) return "Batas permintaan Mitra AI hari ini sudah tercapai. Coba lagi besok atau naikkan batas di Pengaturan Mitra AI.";
  if (usage.month.requests >= settings.monthlyRequestLimit) return "Batas permintaan Mitra AI bulan ini sudah tercapai.";
  if (usage.month.inputTokens + usage.month.outputTokens >= settings.monthlyTokenLimit) return "Batas token Mitra AI bulan ini sudah tercapai.";
  return null;
}

// Cached input tokens (prompt cache hits) are billed at a fraction of the input
// price — 5% for GPT-6.2 Sol ($0.10 vs $2 per 1M). Override with MITRA_AI_CACHED_INPUT_RATIO.
const cachedRatio = () => {
  const r = Number(process.env.MITRA_AI_CACHED_INPUT_RATIO);
  return Number.isFinite(r) && r >= 0 && r <= 1 ? r : 0.05;
};
const costMicroUsd = (settings, usage) => {
  const cached = Math.min(usage.cached || 0, usage.input);
  return Math.round((usage.input - cached) * settings.inputPricePerMTokUsd + cached * settings.inputPricePerMTokUsd * cachedRatio() + usage.output * settings.outputPricePerMTokUsd);
};

module.exports = { DEFAULTS, ROLES, loadSettings, clearSettingsCache, validateSettings, canUse, usageCounters, limitError, costMicroUsd };
