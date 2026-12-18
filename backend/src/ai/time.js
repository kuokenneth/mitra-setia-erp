// Asia/Jakarta date helpers. Jakarta has no DST, so +07:00 is exact.
const TZ = "Asia/Jakarta";
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const stampFormat = new Intl.DateTimeFormat("id-ID", { timeZone: TZ, day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
const labelFormat = new Intl.DateTimeFormat("id-ID", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" });
const monthFormat = new Intl.DateTimeFormat("id-ID", { timeZone: TZ, month: "long", year: "numeric" });

const MAX_RANGE_DAYS = 800;

function jakartaDay(date = new Date()) {
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) return null;
  const parts = Object.fromEntries(dayFormat.formatToParts(value).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

const currentMonth = (now = new Date()) => jakartaDay(now).slice(0, 7);
const startOfDay = (day) => new Date(`${day}T00:00:00+07:00`);

function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function shiftMonth(month, offset) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + offset, 1)).toISOString().slice(0, 7);
}

const isDay = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const isMonth = (v) => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

/**
 * Resolve a period from { month } or { from, to } (inclusive dates, YYYY-MM-DD).
 * Returns { from, to, gte, lt, label } with Jakarta-midnight boundaries.
 * Throws a user-readable error for invalid or oversized ranges.
 */
function resolvePeriod({ month, from, to } = {}, { defaultMonth = true, now = new Date() } = {}) {
  if (month) {
    if (!isMonth(month)) throw new Error("Format bulan harus YYYY-MM");
    const first = `${month}-01`;
    const last = addDays(`${shiftMonth(month, 1)}-01`, -1);
    return build(first, last, monthFormat.format(startOfDay(first)));
  }
  if (from || to) {
    const start = from || to;
    const end = to || jakartaDay(now);
    if (!isDay(start) || !isDay(end)) throw new Error("Format tanggal harus YYYY-MM-DD");
    if (start > end) throw new Error("Tanggal awal tidak boleh setelah tanggal akhir");
    const days = (Date.parse(end) - Date.parse(start)) / 86400000 + 1;
    if (days > MAX_RANGE_DAYS) throw new Error(`Rentang maksimal ${MAX_RANGE_DAYS} hari`);
    return build(start, end, `${labelFormat.format(startOfDay(start))} – ${labelFormat.format(startOfDay(end))}`);
  }
  if (!defaultMonth) return null;
  return resolvePeriod({ month: currentMonth(now) });
}

function build(from, to, label) {
  return { from, to, gte: startOfDay(from), lt: startOfDay(addDays(to, 1)), label };
}

const stamp = (date = new Date()) => `${stampFormat.format(date)} WIB`;
const dateLabel = (date) => (date ? labelFormat.format(new Date(date)) : null);
const monthLabel = (month) => monthFormat.format(startOfDay(`${month}-01`));

module.exports = { TZ, jakartaDay, currentMonth, shiftMonth, addDays, resolvePeriod, stamp, dateLabel, monthLabel, isDay, isMonth, startOfDay };
