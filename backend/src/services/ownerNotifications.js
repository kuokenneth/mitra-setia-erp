const { emailOwnerConfigured, sendOwnerEmail } = require("./emailNotifications");
const { whatsappOwnerConfigured, sendOwnerWhatsapp } = require("./whatsappNotifications");

function ownerConfigured(payload) {
  return emailOwnerConfigured() || whatsappOwnerConfigured(payload);
}

async function sendOwnerNotification(payload) {
  const channels = [];
  if (emailOwnerConfigured()) channels.push(["Email", sendOwnerEmail]);
  if (whatsappOwnerConfigured(payload)) channels.push(["WhatsApp", sendOwnerWhatsapp]);
  if (!channels.length) return { sent: false, reason: "disabled" };

  const results = await Promise.allSettled(channels.map(([, send]) => send(payload)));
  results.forEach((result, index) => {
    if (result.status === "rejected") console.error(channels[index][0], "notification failed:", result.reason.message);
  });
  // A reminder has one shared claim. Retry only if no provider accepted it.
  if (!results.some(result => result.value?.sent)) throw new Error("Semua kanal notifikasi gagal");
  return { sent: true };
}

async function notifyOwnerSafely(payload) {
  if (!ownerConfigured(payload)) return { sent: false, reason: "disabled" };
  setImmediate(() => sendOwnerNotification(payload).catch(error => console.error(error.message)));
  return { sent: false, queued: true };
}

module.exports = { ownerConfigured, sendOwnerNotification, notifyOwnerSafely };
