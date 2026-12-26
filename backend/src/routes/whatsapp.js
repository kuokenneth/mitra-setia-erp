const { logDelivery } = require("../services/whatsappNotifications");
const express = require("express");
const { createHmac, timingSafeEqual } = require("node:crypto");
const claims = require("../services/orderClaims");
const whatsappAi = require("../services/whatsappAi");
const router = express.Router();

function matches(value, expected) {
  if (!expected || typeof value !== "string") return false;
  const a = Buffer.from(value), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

router.get("/", (req, res) => {
  if (req.query["hub.mode"] !== "subscribe" || !matches(req.query["hub.verify_token"], process.env.WHATSAPP_VERIFY_TOKEN))
    return res.sendStatus(403);
  res.type("text/plain").send(String(req.query["hub.challenge"] || ""));
});

// Mounted ahead of Morgan. Never log the verify token, signature or message body.
router.post("/", (req, res, next) => {
  res.once("finish", () => console.info("[WA webhook] POST /webhooks/whatsapp status=%d", res.statusCode));
  next();
}, express.raw({ type: "application/json", limit: "1mb" }), async (req, res) => {
  const secret = process.env.WHATSAPP_APP_SECRET?.trim();
  if (!secret || !Buffer.isBuffer(req.body)) {
    console.warn("[WA webhook]", !secret ? "WHATSAPP_APP_SECRET missing" : "expected JSON");
    return res.sendStatus(403);
  }
  const signature = "sha256=" + createHmac("sha256", secret).update(req.body).digest("hex");
  if (!matches(req.get("x-hub-signature-256"), signature)) {
    console.warn("[WA webhook] invalid signature");
    return res.sendStatus(403);
  }
  try {
    const body = JSON.parse(req.body.toString());
    if (body.object === "whatsapp_business_account") {
      for (const entry of body.entry || []) for (const change of entry.changes || []) {
        if (change.field !== "messages") continue;
        const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
        if (!phoneId || change.value?.metadata?.phone_number_id !== phoneId) {
          console.warn("[WA webhook] phone_number_id mismatch");
          continue;
        }
        for (const update of change.value.statuses || []) {
          logDelivery(update.recipient_id, update.status, update.errors?.[0]?.code);
        }
        for (const message of change.value.messages || []) {
          if (await whatsappAi.receive(message)) continue;
          await claims.handle(message);
          await require("../services/expenseIntake").inbound(message, change.value.contacts);
        }
      }
    }
    res.sendStatus(200);
  } catch (error) {
    console.error("[WA webhook] callback failed", error.code || error.name);
    res.sendStatus(500);
  }
});
module.exports = router;
