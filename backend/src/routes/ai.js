// Mitra AI — conversations, streaming chat (SSE), settings and logs.
// The assistant is read-only: tools receive a read-only Prisma view; this file
// only writes Mitra AI's own tables (conversations, messages, settings, logs).
const express = require("express");
const { prisma } = require("../prisma");
const { authRequired } = require("../middleware/authRequired");
const { rateLimit } = require("../middleware/rateLimit");
const { runAgent } = require("../ai/agent");
const { resolvePageContext } = require("../ai/context");
const { readOnlyPrisma } = require("../ai/readOnlyPrisma");
const { SUMMARY_INSTRUCTIONS } = require("../ai/prompt");
const { complete, config: providerConfig } = require("../ai/openai");
const S = require("../ai/settings");
const { jakartaDay, addDays, startOfDay } = require("../ai/time");
const { buildAnswerWorkbook, exportFileName } = require("../ai/excel");

const router = express.Router();
router.use(authRequired);

const HISTORY_MESSAGES = 8;
const SUMMARY_EVERY = 6;
const MAX_MESSAGE = 4000;
const titleFrom = (text) => { const t = String(text).replace(/\s+/g, " ").trim(); return t.length > 60 ? `${t.slice(0, 57)}…` : t || "Percakapan baru"; };
const ownerOnly = (req, res, next) => (req.user.role === "OWNER" ? next() : res.status(403).json({ error: "Hanya OWNER yang dapat mengatur Mitra AI" }));

async function requireAccess(req, res, next) {
  const settings = await S.loadSettings(prisma);
  if (!S.canUse(settings, req.user)) return res.status(403).json({ error: settings.enabled ? "Mitra AI belum diaktifkan untuk peran Anda" : "Mitra AI sedang dinonaktifkan" });
  req.aiSettings = settings;
  next();
}

async function ownConversation(req, res) {
  const c = await prisma.aiConversation.findFirst({ where: { id: String(req.params.id || req.body?.conversationId), userId: req.user.id } });
  if (!c) { res.status(404).json({ error: "Percakapan tidak ditemukan" }); return null; }
  return c;
}

async function writeLog(entry) {
  try {
    await prisma.aiToolLog.create({ data: {
      userId: entry.userId || null, conversationId: entry.conversationId || null, messageId: entry.messageId || null,
      kind: entry.kind, toolName: entry.toolName || null, args: entry.args ?? undefined, resultSummary: entry.resultSummary ? String(entry.resultSummary).slice(0, 500) : null,
      ok: entry.ok !== false, error: entry.error ? String(entry.error).slice(0, 4000) : null, durationMs: entry.durationMs ?? null,
    } });
  } catch (error) { console.error("[mitra-ai] log failed:", error.message); }
}

router.get("/access", async (req, res) => {
  const settings = await S.loadSettings(prisma);
  res.json({ enabled: settings.enabled, allowed: S.canUse(settings, req.user), canManage: req.user.role === "OWNER", configured: Boolean(providerConfig().apiKey) });
});

/* ------------------------------------------------------------ conversations */
router.get("/conversations", requireAccess, async (req, res) => {
  const items = await prisma.aiConversation.findMany({ where: { userId: req.user.id }, orderBy: { updatedAt: "desc" }, take: 100, select: { id: true, title: true, createdAt: true, updatedAt: true, _count: { select: { messages: true } } } });
  res.json({ items: items.map(({ _count, ...c }) => ({ ...c, messageCount: _count?.messages ?? 0 })) });
});

router.post("/conversations", requireAccess, async (req, res) => {
  const c = await prisma.aiConversation.create({ data: { userId: req.user.id, title: req.body?.title ? titleFrom(req.body.title) : "Percakapan baru" } });
  res.status(201).json({ conversation: c });
});

// Excel export of one assistant answer (own conversations only). Built from the
// stored visuals, i.e. validated tool data — never from model-written numbers.
router.get("/messages/:id/export.xlsx", requireAccess, async (req, res) => {
  const message = await prisma.aiMessage.findFirst({ where: { id: String(req.params.id), role: "ASSISTANT" } });
  const owner = message && await prisma.aiConversation.findFirst({ where: { id: message.conversationId, userId: req.user.id }, select: { id: true } });
  if (!message || !owner) return res.status(404).json({ error: "Jawaban tidak ditemukan" });
  const question = await prisma.aiMessage.findFirst({ where: { conversationId: message.conversationId, role: "USER", createdAt: { lte: message.createdAt } }, orderBy: { createdAt: "desc" }, select: { content: true } });
  const buffer = await buildAnswerWorkbook({ question: question?.content, answer: message.content, visuals: Array.isArray(message.visuals) ? message.visuals : [], createdAt: message.createdAt, userName: req.user.name });
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.attachment(exportFileName(message.createdAt)).send(buffer);
});

router.get("/conversations/:id", requireAccess, async (req, res) => {
  const c = await ownConversation(req, res);
  if (!c) return;
  const messages = await prisma.aiMessage.findMany({ where: { conversationId: c.id }, orderBy: { createdAt: "asc" }, take: 400, select: { id: true, role: true, content: true, visuals: true, sources: true, status: true, createdAt: true, model: true } });
  res.json({ conversation: { id: c.id, title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt }, messages });
});

router.patch("/conversations/:id", requireAccess, async (req, res) => {
  const c = await ownConversation(req, res);
  if (!c) return;
  const title = String(req.body?.title || "").trim();
  if (!title) return res.status(400).json({ error: "Judul wajib diisi" });
  const updated = await prisma.aiConversation.update({ where: { id: c.id }, data: { title: titleFrom(title) } });
  res.json({ conversation: { id: updated.id, title: updated.title, updatedAt: updated.updatedAt } });
});

router.delete("/conversations/:id", requireAccess, async (req, res) => {
  const c = await ownConversation(req, res);
  if (!c) return;
  await prisma.aiConversation.delete({ where: { id: c.id } });
  res.json({ ok: true });
});

/* --------------------------------------------------------------------- chat */
const chatLimit = rateLimit({ windowMs: 60 * 1000, max: 12, key: (req) => req.user?.id, message: "Terlalu banyak pertanyaan dalam satu menit. Tunggu sebentar." });

router.post("/chat", requireAccess, chatLimit, async (req, res) => {
  const settings = req.aiSettings;
  const regenerate = req.body?.regenerate === true;
  let message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  if (!regenerate && (!message || message.length > MAX_MESSAGE)) return res.status(400).json({ error: `Pertanyaan wajib diisi (maks ${MAX_MESSAGE} karakter)` });
  if (!providerConfig().apiKey) return res.status(503).json({ error: "Mitra AI belum dikonfigurasi: OPENAI_API_KEY belum diatur di server." });
  const usage = await S.usageCounters(prisma);
  const limitMessage = S.limitError(settings, usage);
  if (limitMessage) return res.status(429).json({ error: limitMessage });

  let conversation;
  if (req.body?.conversationId) {
    conversation = await ownConversation(req, res);
    if (!conversation) return;
  } else {
    if (regenerate) return res.status(400).json({ error: "Tidak ada jawaban untuk dibuat ulang" });
    conversation = await prisma.aiConversation.create({ data: { userId: req.user.id, title: titleFrom(message), model: settings.model } });
  }

  const db = readOnlyPrisma(prisma);
  let userMessage;
  if (regenerate) {
    const last = await prisma.aiMessage.findMany({ where: { conversationId: conversation.id }, orderBy: { createdAt: "desc" }, take: 2 });
    const lastUser = last.find((m) => m.role === "USER");
    if (!lastUser) return res.status(400).json({ error: "Tidak ada pertanyaan untuk diulang" });
    if (last[0]?.role === "ASSISTANT") await prisma.aiMessage.delete({ where: { id: last[0].id } });
    userMessage = lastUser;
    message = lastUser.content;
  }
  const page = await resolvePageContext(db, req.user, regenerate ? userMessage.pageContext : req.body?.pageContext).catch(() => ({ summary: null, entity: null, stored: {} }));
  if (!regenerate) {
    userMessage = await prisma.aiMessage.create({ data: { conversationId: conversation.id, role: "USER", content: message, pageContext: page.stored } });
    if (conversation.title === "Percakapan baru") await prisma.aiConversation.update({ where: { id: conversation.id }, data: { title: titleFrom(message) } });
  }
  const history = (await prisma.aiMessage.findMany({
    where: { conversationId: conversation.id, id: { not: userMessage.id }, createdAt: { lte: userMessage.createdAt }, status: { in: ["COMPLETE", "TRUNCATED"] } },
    orderBy: { createdAt: "desc" }, take: HISTORY_MESSAGES, select: { role: true, content: true },
  })).reverse();
  const remembered = Array.isArray(conversation.entityRefs) ? conversation.entityRefs : [];
  const entities = [...(page.entity ? [page.entity] : []), ...remembered].filter((e, i, all) => all.findIndex((x) => x.type === e.type && x.id === e.id) === i);

  // Server-sent events
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
  let closed = false;
  const controller = new AbortController();
  res.on("close", () => { closed = true; if (!res.writableFinished) controller.abort(); });
  const emit = (event, data) => { if (!closed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  const ping = setInterval(() => emit("ping", {}), 15000);
  emit("meta", { conversationId: conversation.id, title: conversation.title === "Percakapan baru" ? titleFrom(message) : conversation.title, userMessageId: userMessage.id });

  const started = Date.now();
  const logs = [];
  try {
    const result = await runAgent({
      prisma, user: req.user, settings, history, summary: conversation.summary, entities, pageSummary: page.summary,
      message, emit, signal: controller.signal, log: (entry) => logs.push(entry),
    });
    const cost = S.costMicroUsd(settings, result.usage);
    const saved = await prisma.aiMessage.create({ data: {
      conversationId: conversation.id, role: "ASSISTANT", content: result.content, visuals: result.visuals, sources: result.sources,
      toolCalls: result.toolCalls, entityRefs: result.entities, status: result.status, model: result.model,
      inputTokens: result.usage.input, outputTokens: result.usage.output, costMicroUsd: cost, latencyMs: Date.now() - started,
    } });
    const mergedEntities = [...result.entities, ...entities].filter((e, i, all) => all.findIndex((x) => x.type === e.type && x.id === e.id) === i).slice(0, 12);
    await prisma.aiConversation.update({ where: { id: conversation.id }, data: { entityRefs: mergedEntities, model: result.model, inputTokens: { increment: result.usage.input }, outputTokens: { increment: result.usage.output } } });
    emit("done", { message: { id: saved.id, role: "ASSISTANT", content: saved.content, visuals: saved.visuals, sources: saved.sources, status: saved.status, createdAt: saved.createdAt }, usage: result.usage });
    for (const entry of logs) await writeLog({ ...entry, userId: req.user.id, conversationId: conversation.id, messageId: saved.id });
    maybeSummarize(conversation.id, settings).catch((error) => writeLog({ kind: "ERROR", toolName: "summary", ok: false, error: error.message, userId: req.user.id, conversationId: conversation.id }));
  } catch (error) {
    const aborted = error?.code === "ABORTED" || controller.signal.aborted;
    const friendly = aborted ? "Jawaban dihentikan." : error?.code === "NO_KEY" ? "Mitra AI belum dikonfigurasi di server." : error?.code === "TIMEOUT" ? "Layanan AI terlalu lama merespons. Coba lagi atau sederhanakan pertanyaan." : "Maaf, Mitra AI sedang tidak dapat menjawab. Data ERP Anda tidak berubah. Silakan coba lagi.";
    const saved = await prisma.aiMessage.create({ data: { conversationId: conversation.id, role: "ASSISTANT", content: friendly, status: aborted ? "STOPPED" : "ERROR", model: settings.model, latencyMs: Date.now() - started } }).catch(() => null);
    for (const entry of logs) await writeLog({ ...entry, userId: req.user.id, conversationId: conversation.id, messageId: saved?.id });
    if (!aborted) await writeLog({ kind: "ERROR", toolName: "chat", ok: false, error: `${error?.name || "Error"}: ${error?.message || error}`, userId: req.user.id, conversationId: conversation.id, messageId: saved?.id });
    emit("error", { message: friendly, messageId: saved?.id || null });
  } finally {
    clearInterval(ping);
    if (!closed) res.end();
  }
});

// Fold older turns into a short summary so follow-ups keep context while the
// request to the AI provider stays small.
async function maybeSummarize(conversationId, settings) {
  const count = await prisma.aiMessage.count({ where: { conversationId } });
  if (count <= HISTORY_MESSAGES || count % SUMMARY_EVERY !== 0) return;
  const conv = await prisma.aiConversation.findUnique({ where: { id: conversationId }, select: { summary: true } });
  const older = await prisma.aiMessage.findMany({ where: { conversationId, status: { in: ["COMPLETE", "TRUNCATED"] } }, orderBy: { createdAt: "desc" }, skip: HISTORY_MESSAGES, take: 16, select: { role: true, content: true } });
  if (!older.length) return;
  const transcript = older.reverse().map((m) => `${m.role === "USER" ? "Pengguna" : "Mitra AI"}: ${m.content.replace(/\[\[visual:v\d+\]\]/g, "").slice(0, 800)}`).join("\n");
  const r = await complete({ model: settings.model, instructions: SUMMARY_INSTRUCTIONS, input: [{ role: "user", content: `${conv?.summary ? `Ringkasan lama:\n${conv.summary}\n\n` : ""}Percakapan:\n${transcript}` }], maxOutputTokens: 400 });
  if (r.text.trim()) await prisma.aiConversation.update({ where: { id: conversationId }, data: { summary: r.text.trim().slice(0, 3000), inputTokens: { increment: r.usage.input }, outputTokens: { increment: r.usage.output } } });
}

/* ------------------------------------------------------- settings & logs */
router.get("/settings", ownerOnly, async (req, res) => {
  const settings = await S.loadSettings(prisma, { fresh: true });
  const usage = await S.usageCounters(prisma);
  const since = startOfDay(addDays(jakartaDay(), -29));
  const recent = await prisma.aiMessage.findMany({ where: { role: "ASSISTANT", createdAt: { gte: since } }, select: { createdAt: true, inputTokens: true, outputTokens: true, costMicroUsd: true, status: true }, take: 20000 });
  const days = new Map(Array.from({ length: 30 }, (_, i) => { const d = addDays(jakartaDay(), i - 29); return [d, { date: d, requests: 0, tokens: 0, costUsd: 0, errors: 0 }]; }));
  for (const m of recent) { const d = days.get(jakartaDay(m.createdAt)); if (!d) continue; d.requests += 1; d.tokens += m.inputTokens + m.outputTokens; d.costUsd += m.costMicroUsd / 1e6; if (m.status === "ERROR") d.errors += 1; }
  const users = await prisma.aiConversation.groupBy({ by: ["userId"], _sum: { inputTokens: true, outputTokens: true }, _count: { _all: true } });
  const names = await prisma.user.findMany({ where: { id: { in: users.map((u) => u.userId) } }, select: { id: true, name: true, role: true } });
  const owners = await prisma.user.findMany({
    where: { role: "OWNER", status: "ACTIVE", isActive: true },
    select: { id: true, name: true }, orderBy: { name: "asc" },
  });
  const linked = require("../services/whatsappAi").identities();
  const whatsappOwners = await Promise.all(owners.map(async owner => {
    const identity = linked.find(row => row.userId === owner.id);
    if (!identity) return { ...owner, suffix: null };
    // Outbound notifications do not prove that inbound webhooks are working.
    const lastInbound = await prisma.whatsappAiEvent.findFirst({
      where: { scope: identity.scope, state: { not: "NOTICE" } },
      orderBy: { id: "desc" }, select: { state: true, createdAt: true },
    }).catch(() => ({ state: "UNAVAILABLE" }));
    return { ...owner, suffix: identity.phone.slice(-4), lastInbound };
  }));
  res.json({
    whatsapp: {
      webhookConfigured: Boolean(process.env.WHATSAPP_VERIFY_TOKEN && process.env.WHATSAPP_APP_SECRET),
      owners: whatsappOwners,
    },
    settings, roles: S.ROLES,
    provider: { configured: Boolean(providerConfig().apiKey), store: providerConfig().store, defaultModel: S.DEFAULTS.model },
    usage, daily: [...days.values()].map((d) => ({ ...d, costUsd: Math.round(d.costUsd * 10000) / 10000 })),
    byUser: users.map((u) => ({ user: names.find((n) => n.id === u.userId)?.name || "—", role: names.find((n) => n.id === u.userId)?.role || null, conversations: u._count._all, tokens: (u._sum.inputTokens || 0) + (u._sum.outputTokens || 0) })),
  });
});

router.put("/settings", ownerOnly, async (req, res) => {
  let data;
  try { data = S.validateSettings(req.body || {}); } catch (error) { return res.status(400).json({ error: error.message }); }
  const saved = await prisma.aiSetting.upsert({ where: { id: "default" }, create: { id: "default", ...data, updatedById: req.user.id }, update: { ...data, updatedById: req.user.id } });
  S.clearSettingsCache();
  res.json({ settings: saved });
});

router.get("/logs", ownerOnly, async (req, res) => {
  const kind = ["TOOL", "ERROR"].includes(req.query.kind) ? req.query.kind : undefined;
  const page = Math.max(1, Number(req.query.page) || 1);
  const where = kind ? { kind } : {};
  const [total, items] = await Promise.all([prisma.aiToolLog.count({ where }), prisma.aiToolLog.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * 50, take: 50 })]);
  res.json({ items, total, page, pages: Math.max(1, Math.ceil(total / 50)) });
});

module.exports = router;
