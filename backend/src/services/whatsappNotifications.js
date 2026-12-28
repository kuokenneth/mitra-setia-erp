const { readProof } = require("./notificationProof");
const REQUIRED_CONFIG = [
  "WHATSAPP_ACCESS_TOKEN",
  "WHATSAPP_PHONE_NUMBER_ID",
  "WHATSAPP_OWNER_TEMPLATE",
  "WHATSAPP_GRAPH_VERSION",
];

function recipients({ kennethOnly } = {}) {
  const list = process.env.WHATSAPP_OWNER_NUMBERS?.trim() || process.env.WHATSAPP_OWNER_NUMBER || "";
  const values = kennethOnly ? [process.env.WHATSAPP_KENNETH_NUMBER || ""] : list.split(/[,;\n]/);
  return [...new Set(values.map(value => value.trim().replace(/^\+/, ""))
    .filter(phone => /^[1-9]\d{7,14}$/.test(phone)))];
}

function templateText(value, limit) {
  const text = String(value || "").replace(/[\r\n]+/g, " · ").replace(/\s+/g, " ").trim() || "-";
  return text.length > limit ? text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…" : text;
}

function frontendLink(path) {
  const base = String(process.env.FRONTEND_URL || "").replace(/\/$/, "");
  if (!base) return "Buka aplikasi ERP";
  return `${base}${String(path || "").startsWith("/") ? "" : "/"}${path || ""}`;
}

function whatsappOwnerConfigured(payload) {
  return process.env.WHATSAPP_ENABLED === "true" && recipients(payload).length > 0 && REQUIRED_CONFIG.every(key => String(process.env[key] || "").trim());
}

function graphBase() {
  const graphVersion = String(process.env.WHATSAPP_GRAPH_VERSION).trim();
  const phoneNumberId = String(process.env.WHATSAPP_PHONE_NUMBER_ID).trim();
  return `https://graph.facebook.com/${graphVersion}/${phoneNumberId}`;
}

async function uploadProof(proof) {
  if (!proof || !process.env.WHATSAPP_OWNER_IMAGE_TEMPLATE?.trim()) return null;
  const data = await readProof(proof);
  if (!data || data.content.length > 5000000) return null;
  const type = data.file.mimeType;
  if (!["image/jpeg", "image/png"].includes(type)) return null;
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("file", new Blob([data.content], { type }), type === "image/png" ? "proof.png" : "proof.jpg");
  const response = await fetch(graphBase() + "/media", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}` },
    signal: AbortSignal.timeout(15000),
    body: form,
  });
  if (!response.ok) throw new Error("Upload failed");
  return (await response.json()).id || null;
}

async function sendOwnerWhatsapp(payload) {
  if (!whatsappOwnerConfigured(payload)) return { sent: false, reason: "disabled" };

  const imageId = await uploadProof(payload.proof).catch(() => {
    console.warn("Upload foto WhatsApp gagal, menggunakan teks");
    return null;
  });
  const order = payload.orderConfirmation;
  const owners = order ? await require("./orderClaims").buyers().catch(() => []) : [];
  if (order && !owners.length) console.warn("WhatsApp tanpa tombol pemesanan, periksa konfigurasi pemilik dan template", payload.title);
  const results = await Promise.allSettled(recipients(payload).map(async to => {
    if (!owners.some(owner => owner.phone === to)) return sendTemplate(to, payload, imageId);
    try {
      await sendTemplate(to, {
        ...payload, event: payload.event + " · Tekan setelah memesan semua barang ke supplier",
        claim: `po:ordered:${order.id}:${order.version}`,
      });
    } catch (error) {
      if (error.httpStatus !== 400) throw error;
      console.warn("Template tombol ditolak, mengirim notifikasi biasa", payload.title);
      return sendTemplate(to, payload, imageId);
    }
    if (imageId) await sendTemplate(to, { ...payload, event: "Foto pendukung permintaan" }, imageId)
      .catch(() => console.warn("Foto pendukung gagal terkirim", payload.title));
  }));
  const failures = results.filter(result => result.status === "rejected");
  if (failures.length === results.length) throw failures[0].reason;
  if (failures.length) console.error("WhatsApp gagal untuk %d dari %d penerima", failures.length, results.length);
  return { sent: true, accepted: results.length - failures.length, failed: failures.length };
}

async function sendTemplate(to, payload, imageId) {
  try {
    const result = await submitTemplate(to, payload, imageId);
    logDelivery(to, "accepted");
    return result;
  } catch (error) {
    logDelivery(to, "rejected", error.metaCode, error.httpStatus);
    throw error;
  }
}

function logDelivery(phone, status, code, http) {
  const suffix = String(phone || "").replace(/\D/g, "").slice(-4);
  const safeStatus = ["accepted", "rejected", "failed", "sent", "delivered", "read"].includes(status) ? status : "unknown";
  const log = ["rejected", "failed"].includes(safeStatus) ? console.error : console.info;
  log(`WhatsApp ***${suffix} status=${safeStatus} code=${Number.isInteger(code) ? code : "-"} http=${http || "-"}`);
}

async function submitTemplate(to, payload, imageId) {
  const claim = payload.claim;

  const { event, title, details, path } = payload;
  const endpoint = graphBase() + "/messages";
  const response = await fetch(endpoint, {
    method: "POST",
    signal: AbortSignal.timeout(8000),
    headers: {
      Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "template",
      template: {
        name: (claim ? process.env.WHATSAPP_CLAIM_TEMPLATE : imageId ? process.env.WHATSAPP_OWNER_IMAGE_TEMPLATE : process.env.WHATSAPP_OWNER_TEMPLATE).trim(),
        language: { code: String(process.env.WHATSAPP_TEMPLATE_LANGUAGE || "id").trim() },
        components: [
          ...(imageId ? [{ type: "header", parameters: [{ type: "image", image: { id: imageId } }] }] : []),
          {
          type: "body",
          parameters: [templateText(event, 90), templateText(title, 140), templateText(details, 600), frontendLink(path)].map(text => ({
            type: "text",
            text,
          })),
        },
        ...(claim ? [{ type: "button", sub_type: "quick_reply", index: "0",
          parameters: [{ type: "payload", payload: claim }] }] : [])],
      },
    }),
  });

  if (imageId && response.status === 400) {
    console.warn("Template foto WhatsApp ditolak, menggunakan teks");
    return submitTemplate(to, payload, null);
  }
  if (!response.ok) {
    const error = new Error(`WhatsApp API ${response.status}`);
    error.httpStatus = response.status;
    try { error.metaCode = (await response.json()).error?.code; } catch { /* Non-JSON response */ }
    throw error;
  }
  const result = await response.json();
  if (!result.messages?.[0]?.id) throw new Error("WhatsApp API tidak mengembalikan ID pesan");
  // A context storage failure must never trigger a duplicate notification.
  if (process.env.WHATSAPP_AI_OWNERS?.trim()) {
    await require("./whatsappAi").rememberNotification(to, result.messages[0].id, {
      event: templateText(event, 90), title: templateText(title, 140), details: templateText(details, 600),
    }).catch(() => console.warn("WhatsApp AI: konteks notifikasi tidak tersimpan"));
  }
  return { sent: true };
}

module.exports = { logDelivery, graphBase, recipients, sendTemplate, sendOwnerWhatsapp, whatsappOwnerConfigured };
