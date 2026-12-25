const test = require("node:test");
const assert = require("node:assert/strict");
const claims = require("../src/services/orderClaims");
const wa = require("../src/services/whatsappNotifications");
const dad = { id: "d", name: "Ayah" }, me = { id: "k", name: "Kenneth" };
function fakeTx() {
  let row = { id: "req", number: "PR1", claimVersion: 0, buyerId: null };
  return {
    async $queryRaw() {},
    purchaseRequest: {
      async findFirst() { return row; },
      async update({ data }) {
        row = { ...row, ...data, claimVersion: row.claimVersion + data.claimVersion.increment };
        return row;
      },
    },
  };
}

test("only claimant can confirm or record PO, repeated taps are safe", async () => {
  const tx = fakeTx();
  const act = (op, who, version) => claims.transition(tx, "req", version, op, who);
  assert.ok((await act("take", dad, 0)).controls);
  assert.match((await act("take", me, 0)).text, /Ayah/);
  assert.ok((await act("take", dad, 0)).controls);
  assert.match((await act("done", me, 1)).text, /Ayah/);
  assert.match((await act("release", me, 1)).text, /Ayah/);
  assert.ok((await act("done", dad, 1)).row.orderedAt);
  assert.match((await act("release", dad, 1)).text, /sudah dipesan/);
  await assert.rejects(claims.guardOrders(tx, ["req"], me.id), /Ayah/);
  await claims.guardOrders(tx, ["req"], dad.id);
});

test("release invalidates stale controls and permits fresh claim", async () => {
  const tx = fakeTx();
  await claims.transition(tx, "req", 0, "take", dad);
  await claims.transition(tx, "req", 1, "release", dad);
  assert.match((await claims.transition(tx, "req", 0, "take", me)).text, /kedaluwarsa/);
  assert.ok((await claims.transition(tx, "req", 2, "take", me)).controls);
  tx.purchaseRequest.findFirst = async () => null;
  await assert.rejects(claims.guardOrders(tx, ["req"], me.id), /PO/);
  assert.match((await claims.transition(tx, "req", 3, "done", me)).text, /PO/);
});

test("claim template uses one quick reply and four positional values", async t => {
  process.env.WHATSAPP_CLAIM_TEMPLATE = "claim";
  const mock = t.mock.method(global, "fetch", async () => Response.json({ messages: [{ id: "ok" }] }));
  await wa.sendTemplate("628123456789", { claim: "po:take:req:0" });
  const { template } = JSON.parse(mock.mock.calls[0].arguments[1].body);
  assert.equal(template.name, "claim");
  assert.equal(template.components[0].parameters.length, 4);
  assert.equal(template.components[1].parameters[0].payload, "po:take:req:0");
});

test("webhook rejects invalid signatures and ignores other phone IDs", async t => {
  const router = require("../src/routes/whatsapp");
  const post = router.stack.find(layer => layer.route.methods.post).route.stack.at(-1).handle;
  const mock = t.mock.method(claims, "handle", async () => {});
  process.env.WHATSAPP_APP_SECRET = "test";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "our-id";
  const value = phone_number_id => ({ field: "messages", value: { metadata: { phone_number_id }, messages: [{ type: "button" }] } });
  const body = Buffer.from(JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [value("other"), value("our-id")] }] }));
  const res = { sendStatus(code) { this.code = code; } };
  await post({ body, get: () => "bad" }, res);
  assert.equal(res.code, 403);
  assert.equal(mock.mock.callCount(), 0);
  await post({ body, get: () => "sha256=" + require("node:crypto").createHmac("sha256", "test").update(body).digest("hex") }, res);
  assert.equal(res.code, 200);
  assert.equal(mock.mock.callCount(), 1);
});
