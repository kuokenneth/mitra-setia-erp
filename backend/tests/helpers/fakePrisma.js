// In-memory stand-in for the Prisma client used by Mitra AI tests.
// Records are plain objects with relations embedded (denormalised fixtures).
// Supports the subset of Prisma filtering the AI code uses; unknown relation
// filters are treated as "match" unless a test supplies a custom handler.
const { randomUUID } = require("node:crypto");

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date);
const cmp = (a, b) => (a instanceof Date ? a.getTime() : a) - (b instanceof Date ? b.getTime() : b);
const lower = (v, mode) => (mode === "insensitive" ? String(v).toLowerCase() : String(v));

function matchField(value, cond) {
  if (!isObj(cond)) {
    if (cond === null) return value == null;
    if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
    return value === cond;
  }
  if (Array.isArray(value) && (cond.some || cond.every || cond.none)) {
    if (cond.some) return value.some((v) => matches(v, cond.some));
    if (cond.none) return !value.some((v) => matches(v, cond.none));
    return value.every((v) => matches(v, cond.every));
  }
  if ("is" in cond || "isNot" in cond) {
    if ("is" in cond) return cond.is === null ? value == null : value != null && matches(value, cond.is);
    return cond.isNot === null ? value != null : value == null || !matches(value, cond.isNot);
  }
  const ops = Object.keys(cond);
  const known = ["equals", "in", "notIn", "not", "contains", "startsWith", "endsWith", "gt", "gte", "lt", "lte", "mode", "has"];
  if (!ops.every((k) => known.includes(k))) return value != null && matches(value, cond); // nested relation object
  for (const op of ops) {
    const c = cond[op];
    if (op === "mode") continue;
    if (op === "equals" && (value == null ? c !== null : lower(value, cond.mode) !== lower(c, cond.mode))) return false;
    if (op === "in" && !c.includes(value)) return false;
    if (op === "notIn" && c.includes(value)) return false;
    if (op === "not" && (isObj(c) ? matchField(value, c) : (value ?? null) === c)) return false;
    if (op === "contains" && (value == null || !lower(value, cond.mode).includes(lower(c, cond.mode)))) return false;
    if (op === "startsWith" && (value == null || !lower(value, cond.mode).startsWith(lower(c, cond.mode)))) return false;
    if (op === "endsWith" && (value == null || !lower(value, cond.mode).endsWith(lower(c, cond.mode)))) return false;
    if (["gt", "gte", "lt", "lte"].includes(op)) {
      if (value == null) return false;
      const d = cmp(value, c);
      if ((op === "gt" && !(d > 0)) || (op === "gte" && !(d >= 0)) || (op === "lt" && !(d < 0)) || (op === "lte" && !(d <= 0))) return false;
    }
    if (op === "has" && !(value || []).includes(c)) return false;
  }
  return true;
}

function matches(row, where) {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
    if (key === "AND") { if (!(Array.isArray(cond) ? cond : [cond]).every((w) => matches(row, w))) return false; continue; }
    if (key === "OR") { if (cond.length && !cond.some((w) => matches(row, w))) return false; continue; }
    if (key === "NOT") { if ((Array.isArray(cond) ? cond : [cond]).some((w) => matches(row, w))) return false; continue; }
    if (!matchField(row[key], cond)) return false;
  }
  return true;
}

function sortRows(rows, orderBy) {
  const list = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
  return [...rows].sort((a, b) => {
    for (const o of list) {
      const [k, spec] = Object.entries(o)[0];
      const dir = typeof spec === "string" ? spec : spec?.sort;
      if (typeof dir !== "string") continue;
      const av = a[k]; const bv = b[k];
      if (av == null && bv == null) continue;
      if (av == null) return 1;
      if (bv == null) return -1;
      const d = typeof av === "string" ? av.localeCompare(bv) : cmp(av, bv);
      if (d) return dir === "desc" ? -d : d;
    }
    return 0;
  });
}

/**
 * @param seed      initial rows per model
 * @param relations optional normalised relations, e.g.
 *   { archiveDocument: { folder: { model: "archiveFolder", fk: "folderId" },
 *                        files: { model: "archiveDocumentFile", fk: "documentId", many: true } } }
 *   With relations, filters/includes resolve them and nested `create` /
 *   `deleteMany` writes are applied to the child table.
 */
function createFakePrisma(seed = {}, { writes = true, relations = {} } = {}) {
  const tables = Object.fromEntries(Object.entries(seed).map(([k, v]) => [k, v.map((r) => ({ ...r }))]));
  const calls = [];
  const table = (name) => (tables[name] ||= []);
  const rel = (name) => relations[name] || {};
  // Attach related rows (one level) so relation filters and includes work.
  const hydrate = (name, row) => {
    const r = rel(name);
    if (!Object.keys(r).length) return row;
    const out = { ...row };
    for (const [field, d] of Object.entries(r)) {
      out[field] = d.many ? table(d.model).filter((c) => c[d.fk] === row.id) : (row[d.fk] == null ? null : table(d.model).find((c) => c.id === row[d.fk]) || null);
    }
    return out;
  };
  const project = (name, row, include) => {
    const base = { ...row };
    for (const field of Object.keys(rel(name))) delete base[field];
    if (!include) return base;
    const h = hydrate(name, row);
    for (const [field, spec] of Object.entries(include)) {
      if (!spec || !(field in rel(name))) continue;
      let v = h[field];
      if (Array.isArray(v)) {
        v = sortRows(v.filter((c) => matches(c, spec.where)), spec.orderBy);
        if (spec.take != null) v = v.slice(0, spec.take);
        v = v.map((c) => ({ ...c }));
      } else if (v) v = { ...v };
      base[field] = v;
    }
    return base;
  };
  const filtered = (name, where) => table(name).filter((r) => matches(hydrate(name, r), where));
  const nestedWrites = (name, row, data) => {
    for (const [field, d] of Object.entries(rel(name))) {
      const op = data[field];
      if (!isObj(op) || !d.many) continue;
      if (op.deleteMany) tables[d.model] = table(d.model).filter((c) => !(c[d.fk] === row.id && matches(c, op.deleteMany)));
      for (const child of [].concat(op.create || [])) table(d.model).push({ id: randomUUID().replace(/-/g, "").slice(0, 24), createdAt: new Date(), ...plain(child), [d.fk]: row.id });
    }
  };
  const ownData = (name, data) => Object.fromEntries(Object.entries(data).filter(([k]) => !(k in rel(name))));
  const model = (name) => ({
    async findMany(args = {}) { calls.push([name, "findMany", args]); let rows = filtered(name, args.where); rows = sortRows(rows, args.orderBy); if (args.skip) rows = rows.slice(args.skip); if (args.take != null) rows = args.take < 0 ? rows.slice(args.take) : rows.slice(0, args.take); return rows.map((r) => project(name, r, args.include)); },
    async findFirst(args = {}) { calls.push([name, "findFirst", args]); const rows = sortRows(filtered(name, args.where), args.orderBy); return rows[0] ? project(name, rows[0], args.include) : null; },
    async findUnique(args = {}) { calls.push([name, "findUnique", args]); const r = filtered(name, args.where)[0]; return r ? project(name, r, args.include) : null; },
    async count(args = {}) { calls.push([name, "count", args]); return filtered(name, args.where).length; },
    async aggregate(args = {}) {
      calls.push([name, "aggregate", args]);
      const rows = table(name).filter((r) => matches(r, args.where));
      const out = { _count: { _all: rows.length } };
      for (const kind of ["_sum", "_avg", "_min", "_max"]) {
        if (!args[kind]) continue;
        out[kind] = {};
        for (const f of Object.keys(args[kind])) {
          const vals = rows.map((r) => r[f]).filter((v) => v != null);
          out[kind][f] = !vals.length ? null : kind === "_sum" ? vals.reduce((s, v) => s + v, 0) : kind === "_avg" ? vals.reduce((s, v) => s + v, 0) / vals.length : kind === "_min" ? vals.reduce((m, v) => (cmp(v, m) < 0 ? v : m)) : vals.reduce((m, v) => (cmp(v, m) > 0 ? v : m));
        }
      }
      return out;
    },
    async groupBy(args = {}) {
      calls.push([name, "groupBy", args]);
      const groups = new Map();
      for (const r of table(name).filter((x) => matches(x, args.where))) {
        const key = JSON.stringify(args.by.map((b) => r[b]));
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(r);
      }
      return [...groups.values()].map((rows) => {
        const out = Object.fromEntries(args.by.map((b) => [b, rows[0][b]]));
        out._count = { _all: rows.length };
        for (const kind of ["_sum", "_avg", "_min", "_max"]) {
          if (!args[kind]) continue;
          out[kind] = {};
          for (const f of Object.keys(args[kind])) { const vals = rows.map((r) => r[f]).filter((v) => v != null); out[kind][f] = vals.length ? (kind === "_sum" ? vals.reduce((s, v) => s + v, 0) : kind === "_avg" ? vals.reduce((s, v) => s + v, 0) / vals.length : kind === "_min" ? Math.min(...vals) : Math.max(...vals)) : null; }
        }
        return out;
      }).slice(0, args.take ?? Infinity);
    },
    ...(writes ? {
      async create({ data, include }) { calls.push([name, "create", data]); const row = { id: data.id || randomUUID().replace(/-/g, "").slice(0, 24), createdAt: new Date(Date.now() + table(name).length), updatedAt: new Date(), ...defaults(name), ...plain(ownData(name, data)) }; table(name).push(row); nestedWrites(name, row, data); return project(name, row, include); },
      async update({ where, data, include }) { calls.push([name, "update", { where, data }]); const row = table(name).find((r) => matches(r, where)); if (!row) throw new Error("not found"); applyData(row, ownData(name, data)); nestedWrites(name, row, data); return project(name, row, include); },
      async upsert({ where, create, update }) { const row = table(name).find((r) => matches(r, where)); if (row) { applyData(row, update); return { ...row }; } return this.create({ data: create }); },
      async delete({ where }) { calls.push([name, "delete", where]); const i = table(name).findIndex((r) => matches(r, where)); if (i < 0) throw new Error("not found"); const [row] = table(name).splice(i, 1); if (name === "aiConversation") tables.aiMessage = table("aiMessage").filter((m) => m.conversationId !== row.id); return row; },
      async deleteMany({ where }) { const before = table(name).length; tables[name] = table(name).filter((r) => !matches(r, where)); return { count: before - tables[name].length }; },
      async updateMany({ where, data }) { calls.push([name, "updateMany", { where, data }]); const rows = filtered(name, where); for (const r of rows) applyData(table(name).find((x) => x.id === r.id), data); return { count: rows.length }; },
    } : {}),
  });
  const defaults = (name) => ({ aiMessage: { status: "COMPLETE", inputTokens: 0, outputTokens: 0, costMicroUsd: 0 }, aiConversation: { title: "Percakapan baru", inputTokens: 0, outputTokens: 0, summary: null, entityRefs: null }, aiToolLog: { ok: true } }[name] || {});
  const plain = (data) => Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
  const applyData = (row, data) => { for (const [k, v] of Object.entries(data)) { if (v === undefined) continue; if (isObj(v) && "increment" in v) row[k] = (row[k] || 0) + v.increment; else row[k] = v; } row.updatedAt = new Date(); };
  const models = new Map();
  const client = new Proxy({ tables, calls }, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop !== "string") return undefined;
      if (prop === "$queryRaw" || prop === "$executeRaw" || prop === "$transaction") return async () => { throw new Error("raw not supported"); };
      if (!models.has(prop)) models.set(prop, model(prop));
      return models.get(prop);
    },
  });
  return client;
}

module.exports = { createFakePrisma, matches };
