const test = require("node:test");
const assert = require("node:assert/strict");
const { sendOwnerNotification, ownerConfigured } = require("../src/services/ownerNotifications");
const payload = { event: "Servis", title: "BK", details: "Ban\nOli", path: "/maintenance" };

test.beforeEach(() => Object.assign(process.env, {
  EMAIL_NOTIFICATIONS_ENABLED: "false", WHATSAPP_ENABLED: "true",
  WHATSAPP_ACCESS_TOKEN: "test", WHATSAPP_GRAPH_VERSION: "v1.0",
  WHATSAPP_PHONE_NUMBER_ID: "123", WHATSAPP_OWNER_TEMPLATE: "erp",
  WHATSAPP_OWNER_NUMBERS: "", WHATSAPP_OWNER_NUMBER: "628111111111", WHATSAPP_KENNETH_NUMBER: "",
  FRONTEND_URL: "https://erp.example",
}));

test("WhatsApp works independently and formats four template fields", async t => {
  assert.ok(ownerConfigured());
  const mock = t.mock.method(global, "fetch", async () => Response.json({ messages: [{ id: "ok" }] }));
  assert.ok((await sendOwnerNotification(payload)).sent);
  const body = JSON.parse(mock.mock.calls[0].arguments[1].body);
  assert.equal(body.to, "628111111111");
  assert.deepEqual(body.template.components[0].parameters.map(p => p.text),
    ["Servis", "BK", "Ban · Oli", "https://erp.example/maintenance"]);
});

test("private approvals never fall back to owner", async t => {
  const mock = t.mock.method(global, "fetch", async () => Response.json({ messages: [{ id: "ok" }] }));
  process.env.WHATSAPP_OWNER_NUMBERS = "628111111111,628333333333";
  const privateMessage = { ...payload, kennethOnly: true };
  assert.equal((await sendOwnerNotification(privateMessage)).sent, false);
  assert.equal(mock.mock.callCount(), 0);
  process.env.WHATSAPP_KENNETH_NUMBER = "628222222222";
  await sendOwnerNotification(privateMessage);
  assert.equal(JSON.parse(mock.mock.calls[0].arguments[1].body).to, "628222222222");
});

test("total failure permits reminder retry, partial success preserves email", async t => {
  t.mock.method(console, "error", () => {});
  const mock = t.mock.method(global, "fetch", async url =>
    url.includes("resend.com") ? Response.json({ id: "mail" }) : new Response("", { status: 500 }));
  await assert.rejects(sendOwnerNotification(payload), /gagal/);
  Object.assign(process.env, { EMAIL_NOTIFICATIONS_ENABLED: "true", RESEND_API_KEY: "test",
    EMAIL_FROM: "erp@example.org", OWNER_NOTIFICATION_EMAIL: "owner@example.org" });
  assert.ok((await sendOwnerNotification(payload)).sent);
  assert.equal(mock.mock.callCount(), 3);
});

test("owners receive individual messages once even if another recipient fails", async t => {
  process.env.WHATSAPP_OWNER_NUMBERS = "628333333333, +628333333333,invalid,628444444444";
  const targets = [];
  t.mock.method(console, "error", () => {});
  t.mock.method(global, "fetch", async (_, options) => {
    const { to } = JSON.parse(options.body);
    targets.push(to);
    if (to === "628333333333") throw new Error("unavailable");
    return Response.json({ messages: [{ id: "ok" }] });
  });
  assert.ok((await sendOwnerNotification(payload)).sent);
  assert.deepEqual(targets, ["628333333333", "628444444444"]);
});

for (const status of [200, 400]) {
  test("photo upload shared by owners, upload status " + status, async t => {
    process.env.WHATSAPP_OWNER_IMAGE_TEMPLATE = "erp_photo";
    process.env.WHATSAPP_OWNER_NUMBERS = "628111111111,628222222222";
    const files = require("../src/prisma").prisma.storedFile;
    const original = files.findUnique;
    t.after(() => { files.findUnique = original; });
    files.findUnique = async () => ({ data: Buffer.from("mock"), mimeType: "image/jpeg" });
    const calls = t.mock.method(global, "fetch", async url => url.endsWith("/media")
      ? Response.json({ id: "image-id" }, { status }) : Response.json({ messages: [{ id: "ok" }] }));
    await sendOwnerNotification({ ...payload, proof: { url: "/api/uploads/example", mimeType: "image/jpeg" } });
    assert.equal(calls.mock.callCount(), 3);
    for (const call of calls.mock.calls.slice(1)) {
      const template = JSON.parse(call.arguments[1].body).template;
      assert.equal(template.name, status === 200 ? "erp_photo" : "erp");
      if (status === 200) assert.equal(template.components[0].parameters[0].image.id, "image-id");
      assert.equal(template.components.at(-1).parameters.length, 4);
    }
  });
}

test("mixed international recipients log masked API outcomes", async t => {
  process.env.WHATSAPP_OWNER_NUMBERS = "61400001740,628111112706";
  const logs = [];
  for (const method of ["info", "error"]) t.mock.method(console, method, line => logs.push(line));
  t.mock.method(global, "fetch", async (_, options) => JSON.parse(options.body).to.startsWith("61")
    ? Response.json({ error: { code: 131026, message: "private" } }, { status: 400 })
    : Response.json({ messages: [{ id: "ok" }] }));
  assert.ok((await sendOwnerNotification(payload)).sent);
  assert.ok(logs.includes("WhatsApp ***1740 status=rejected code=131026 http=400"));
  assert.ok(logs.includes("WhatsApp ***2706 status=accepted code=- http=-"));
  assert.doesNotMatch(logs.join(" "), /61400001740|628111112706|private/);
});
