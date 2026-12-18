// Resolve the user's wording ("bk1234", "mobil 1234", "oli 15w40", "PT MAL")
// to concrete records. Never guesses: several close matches come back as an
// ambiguity the assistant must ask the user to settle.
const norm = (value) => String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const words = (value) => String(value || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

// Damerau-free Levenshtein, enough to forgive one or two typos.
function distance(a, b) {
  if (a === b) return 0;
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

/** Score 0..100 for how well `query` names `candidate` (normalised alphanumerics). */
function matchScore(query, candidate) {
  const q = norm(query);
  const c = norm(candidate);
  if (!q || !c) return 0;
  if (q === c) return 100;
  if (c.startsWith(q) || c.endsWith(q)) return 90;
  if (c.includes(q)) return 80;
  if (q.length >= 4 && q.includes(c) && c.length >= 4) return 70;
  const tolerance = q.length >= 8 ? 2 : q.length >= 4 ? 1 : 0;
  if (tolerance && Math.abs(q.length - c.length) <= tolerance && distance(q, c) <= tolerance) return 65;
  // Word overlap ("oli mesin 15w 40" vs "Oli Mesin 15W-40 Meditran")
  const qw = words(query);
  const cw = new Set(words(candidate));
  if (qw.length) {
    // A query word counts when it appears in the candidate even across
    // punctuation ("15w40" in "15W-40") or as a prefix of a longer word.
    const hit = qw.filter((w) => cw.has(w) || (w.length >= 2 && c.includes(norm(w))) || [...cw].some((x) => x.length > 3 && w.length > 3 && (x.startsWith(w) || w.startsWith(x)))).length;
    if (hit === qw.length) return 60;
    if (hit / qw.length >= 0.6) return 40;
  }
  return 0;
}

/**
 * Pick from scored candidates.
 * @returns {{status:"found", record} | {status:"ambiguous", candidates} | {status:"not_found"}}
 */
function choose(scored, { label = (r) => r.id, minScore = 40 } = {}) {
  const ranked = scored.filter((s) => s.score >= minScore).sort((a, b) => b.score - a.score);
  if (!ranked.length) return { status: "not_found" };
  const best = ranked[0];
  const tied = ranked.filter((s) => s.score === best.score);
  if (best.score === 100 && tied.length === 1) return { status: "found", record: best.record };
  if (tied.length === 1 && (ranked.length === 1 || best.score - ranked[1].score >= 20)) return { status: "found", record: best.record };
  return { status: "ambiguous", candidates: ranked.slice(0, 8).map((s) => ({ id: s.record.id, label: label(s.record), score: s.score })) };
}

// Plates are short; "1234" alone should match "BK 1234 XY" but also report
// every truck sharing those digits.
async function resolveTruck(db, ref) {
  if (!ref) return { status: "not_found" };
  const byId = await db.truck.findFirst({ where: { id: String(ref) }, select: truckSelect });
  if (byId) return { status: "found", record: byId };
  const trucks = await db.truck.findMany({ select: truckSelect, take: 1000 });
  const q = norm(ref).replace(/^(MOBIL|TRUK|TRUCK)/, "");
  const scored = trucks.map((t) => {
    const plate = norm(t.plateNumber);
    let score = matchScore(q, t.plateNumber);
    const digits = q.replace(/\D/g, "");
    if (digits.length >= 3 && q === digits && plate.replace(/\D/g, "") === digits) score = Math.max(score, 85);
    if (t.gpsDeviceId && norm(t.gpsDeviceId) === q) score = 100;
    return { record: t, score };
  });
  return choose(scored, { label: (t) => `${t.plateNumber}${t.brand ? ` · ${t.brand}` : ""}${t.model ? ` ${t.model}` : ""}`, minScore: 60 });
}
const truckSelect = { id: true, plateNumber: true, brand: true, model: true, status: true, gpsDeviceId: true };

async function resolveOrder(db, ref) {
  if (!ref) return { status: "not_found" };
  const exact = await db.order.findFirst({
    where: { OR: [{ id: String(ref) }, { orderNo: { equals: String(ref), mode: "insensitive" } }, { deliveryOrderNo: { equals: String(ref), mode: "insensitive" } }, { spkNo: { equals: String(ref), mode: "insensitive" } }] },
    select: orderSelect,
  });
  if (exact) return { status: "found", record: exact };
  const text = String(ref).trim();
  const rows = await db.order.findMany({
    where: { OR: [
      { orderNo: { contains: text, mode: "insensitive" } }, { deliveryOrderNo: { contains: text, mode: "insensitive" } },
      { spkNo: { contains: text, mode: "insensitive" } }, { customerName: { contains: text, mode: "insensitive" } },
      { customer: { is: { name: { contains: text, mode: "insensitive" } } } }, { cargoName: { contains: text, mode: "insensitive" } },
    ] },
    select: orderSelect, orderBy: { createdAt: "desc" }, take: 40,
  });
  const scored = rows.map((o) => ({ record: o, score: Math.max(matchScore(text, o.orderNo), matchScore(text, o.deliveryOrderNo), matchScore(text, o.customer?.name || o.customerName) - 10, 50) }));
  return choose(scored, { label: orderLabel, minScore: 40 });
}
const orderSelect = { id: true, orderNo: true, deliveryOrderNo: true, customerName: true, status: true, qty: true, unit: true, createdAt: true, customer: { select: { name: true } } };
const orderLabel = (o) => `${o.orderNo} · ${o.customer?.name || o.customerName || "Tanpa pelanggan"} · ${o.status}`;

async function resolveTrip(db, ref) {
  if (!ref) return { status: "not_found" };
  const exact = await db.trip.findFirst({ where: { OR: [{ id: String(ref) }, { tripNo: { equals: String(ref), mode: "insensitive" } }] }, select: tripSelect });
  if (exact) return { status: "found", record: exact };
  const rows = await db.trip.findMany({ where: { tripNo: { contains: String(ref), mode: "insensitive" } }, select: tripSelect, take: 20, orderBy: { createdAt: "desc" } });
  return choose(rows.map((t) => ({ record: t, score: matchScore(ref, t.tripNo) })), { label: (t) => `${t.tripNo || t.id} · ${t.plateNumberSnap || ""} · ${t.status}`, minScore: 60 });
}
const tripSelect = { id: true, tripNo: true, status: true, plateNumberSnap: true, createdAt: true };

async function resolveItem(db, ref) {
  if (!ref) return { status: "not_found" };
  const exact = await db.item.findFirst({ where: { OR: [{ id: String(ref) }, { sku: { equals: String(ref), mode: "insensitive" } }] }, select: itemSelect });
  if (exact) return { status: "found", record: exact };
  const items = await db.item.findMany({ select: itemSelect, take: 2000 });
  const scored = items.map((it) => ({
    record: it,
    score: Math.max(matchScore(ref, it.name), matchScore(ref, it.sku), matchScore(ref, it.partNumber), ...(it.aliases || []).map((a) => matchScore(ref, a)), it.brand ? matchScore(ref, `${it.brand} ${it.name}`) : 0),
  }));
  return choose(scored, { label: (it) => `${it.name} (${it.sku})`, minScore: 60 });
}
const itemSelect = { id: true, name: true, sku: true, brand: true, partNumber: true, aliases: true, unit: true, category: true, isSerialized: true };

async function resolveByName(db, model, ref, { field = "name", minScore = 60 } = {}) {
  if (!ref) return { status: "not_found" };
  const byId = await db[model].findFirst({ where: { id: String(ref) }, select: { id: true, [field]: true } });
  if (byId) return { status: "found", record: byId };
  const rows = await db[model].findMany({ select: { id: true, [field]: true }, take: 2000 });
  // Company prefixes ("PT", "CV", "UD") rarely help to tell customers apart.
  const strip = (v) => String(v || "").replace(/\b(PT|CV|UD|TB|TOKO)\b\.?/gi, " ");
  return choose(rows.map((r) => ({ record: r, score: Math.max(matchScore(strip(ref), strip(r[field])), matchScore(ref, r[field])) })), { label: (r) => r[field], minScore });
}

async function resolveDriver(db, ref) {
  if (!ref) return { status: "not_found" };
  const rows = await db.user.findMany({ where: { role: "DRIVER" }, select: { id: true, name: true, status: true, isActive: true }, take: 1000 });
  const byId = rows.find((r) => r.id === ref);
  if (byId) return { status: "found", record: byId };
  return choose(rows.map((r) => ({ record: r, score: matchScore(ref, r.name) })), { label: (r) => r.name, minScore: 60 });
}

/** Shape a non-found resolution into a tool result the model can act on. */
function unresolved(kind, ref, result) {
  if (result.status === "ambiguous") {
    return { status: "ambiguous", message: `Ada beberapa ${kind} yang cocok dengan "${ref}". Minta pengguna memilih salah satu; jangan menebak.`, candidates: result.candidates };
  }
  return { status: "not_found", message: `Tidak ada ${kind} yang cocok dengan "${ref}" di database.` };
}

module.exports = { norm, matchScore, distance, choose, resolveTruck, resolveOrder, resolveTrip, resolveItem, resolveByName, resolveDriver, unresolved, orderLabel };
