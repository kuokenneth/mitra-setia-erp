const { prisma } = require("../prisma");
const wa = require("./whatsappNotifications");

// Map explicit international numbers to ERP owner IDs. Never infer identity from a display name.
async function buyers() {
  const env = process.env;
  if (!wa.whatsappOwnerConfigured() || !env.WHATSAPP_APP_SECRET || !env.WHATSAPP_VERIFY_TOKEN ||
      !env.WHATSAPP_CLAIM_TEMPLATE || !env.WHATSAPP_BUYERS) return [];
  const map = JSON.parse(env.WHATSAPP_BUYERS);
  const phones = Object.keys(map).filter(phone => wa.recipients().includes(phone));
  if (!phones.length || phones.some(p => typeof map[p] !== "string")) return [];
  if (new Set(phones.map(p => map[p])).size !== phones.length) throw new Error("Duplicate owner mapping");
  const users = await prisma.user.findMany({ where: { id: { in: phones.map(p => map[p]) },
    role: "OWNER", isActive: true, status: "ACTIVE" }, select: { id: true, name: true } });
  return phones.flatMap(phone => users.filter(u => u.id === map[phone]).map(u => ({ ...u, phone })));
}

const open = {
  status: "APPROVED",
  purchaseOrders: { none: { status: { not: "CANCELLED" } } },
  purchaseOrderLinks: { none: { purchaseOrder: { status: { not: "CANCELLED" } } } },
};
async function lock(tx, id) {
  await tx.$queryRaw`SELECT id FROM "PurchaseRequest" WHERE id = ${id} FOR UPDATE`;
  return tx.purchaseRequest.findFirst({ where: { id, ...open } });
}

async function guardOrders(tx, ids, userId) {
  const rows = [];
  for (const id of [...ids].sort()) {
    const row = await lock(tx, id);
    if (!row) throw new Error("Permintaan belum disetujui, sudah ditutup atau sudah memiliki PO");
    if (row.buyerId && row.buyerId !== userId) throw new Error(row.number + " ditangani " + row.buyerName + ". Jangan pesan ulang.");
    rows.push(row);
  }
  return rows;
}

function background(work) {
  setImmediate(() => work().catch(() => console.error("Gagal mengirim status pemesanan WhatsApp")));
}

async function announce(id, event, offer = false, reminder = false, expectedVersion) {
  const owners = await buyers();
  if (!owners.length) return;
  const row = await prisma.purchaseRequest.findFirst({ where: { id, claimVersion: expectedVersion,
    ...(offer || reminder || expectedVersion !== undefined ? open : {}) },
    include: { items: { include: { item: true } }, maintenance: { include: { truck: true } } } });
  if (!row || row.status !== "APPROVED") return;
  if (offer && row?.buyerId) return;
  const details = row.items.map(i => i.item.name + (row.purpose === "STOCK" ? "" : " × " + (i.approvedQty ?? i.originalQty) + " " + i.item.unit)).join(", ");
  const results = await Promise.allSettled(owners.map(owner => wa.sendTemplate(owner.phone, {
    event, title: [row.number, row.maintenance?.truck?.plateNumber].filter(Boolean).join(" · "),
    details: [row.buyerName, details, row.reason].filter(Boolean).join(" · "), path: "/purchasing",
    claim: (offer && !row.buyerId) || (reminder && owner.id === row.buyerId)
      ? `po:take:${id}:${row.claimVersion}` : undefined,
  })));
  if (results.some(r => r.status === "rejected")) throw new Error("Status tidak terkirim ke semua pemesan");
}

async function transition(tx, id, version, action, owner) {
  const row = await lock(tx, id);
  if (!row) return { text: "Permintaan tidak tersedia atau sudah memiliki PO. Jangan pesan ulang." };
  if (row.orderedAt) return { text: row.number + " sudah dipesan oleh " + row.buyerName };
  if (row.buyerId && row.buyerId !== owner.id) return { text: row.number + " ditangani " + row.buyerName + ". Jangan pesan ulang." };
  if (action === "take" && row.buyerId === owner.id && (version === row.claimVersion || version === row.claimVersion - 1))
    return { row, controls: true };
  if (row.claimVersion !== version || (action === "take" ? row.buyerId : row.buyerId !== owner.id))
    return { text: row.number + " · Tombol kedaluwarsa. Gunakan pesan terbaru." };
  const changes = {
    take: { buyerId: owner.id, buyerName: owner.name || "Owner " + owner.phone.slice(-4), claimedAt: new Date() },
    done: { orderedAt: new Date() },
    release: { buyerId: null, buyerName: null, claimedAt: null, claimReminderAt: null },
  };
  if (!Object.hasOwn(changes, action)) throw new Error("Invalid action");
  const updated = await tx.purchaseRequest.update({ where: { id }, data: { ...changes[action], claimVersion: { increment: 1 } } });
  return { row: updated, controls: action === "take", event: {
    take: "Sedang ditangani · jangan pesan ulang", done: "Sudah dipesan · jangan pesan ulang",
    release: "Penugasan dilepas · tersedia kembali",
  }[action] };
}

async function handle(message) {
  const key = message.type === "button" ? message.button?.payload : message.interactive?.button_reply?.id;
  const match = /^po:(take|done|release):([\w-]{1,80}):(\d{1,9})$/.exec(key || "");
  if (!match) return;
  const owner = (await buyers()).find(o => o.phone === message.from);
  if (!owner) return;
  const [, action, id, version] = match;
  const result = await prisma.$transaction(tx => transition(tx, id, Number(version), action, owner));
  if (result.event) background(() => announce(id, result.event, action === "release", false, result.row.claimVersion));
  if (!result.controls && !result.text) return;
  const body = result.controls ? { type: "interactive", interactive: {
    type: "button", body: { text: result.row.number + " · Anda yang menangani seluruh permintaan ini. Setelah memesan ke supplier, konfirmasi di sini. PO tetap dicatat di ERP. Lepaskan hanya jika belum memesan." },
    action: { buttons: [["done", "Sudah dipesan"], ["release", "Lepas tugas"]].map(([op, title]) =>
      ({ type: "reply", reply: { id: `po:${op}:${id}:${result.row.claimVersion}`, title } })) },
  } } : { type: "text", text: { body: result.text } };
  const response = await fetch(wa.graphBase() + "/messages", {
    method: "POST", signal: AbortSignal.timeout(8000),
    headers: { Authorization: "Bearer " + process.env.WHATSAPP_ACCESS_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: owner.phone, ...body }),
  });
  if (!response.ok) throw new Error("WhatsApp reply failed");
}

async function remind() {
  if (!(await buyers()).length) return;
  const where = { ...open, orderedAt: null, claimReminderAt: null, claimedAt: { lte: new Date(Date.now() - 3600000) } };
  const rows = await prisma.purchaseRequest.findMany({ where, take: 50, select: { id: true, claimVersion: true } });
  for (const { id, claimVersion } of rows) {
    const now = new Date();
    const claimed = await prisma.purchaseRequest.updateMany({ where: { ...where, id, claimVersion }, data: { claimReminderAt: now } });
    if (claimed.count) await announce(id, "Belum dikonfirmasi setelah 1 jam · jangan pesan ulang", false, true, claimVersion)
      .catch(() => console.error("Pengingat pemesanan gagal", id));
  }
}
module.exports = { guardOrders, transition, announce, background, handle, remind };
