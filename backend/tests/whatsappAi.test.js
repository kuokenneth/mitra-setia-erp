const test = require("node:test");
const assert = require("node:assert/strict");
const { createFakePrisma } = require("./helpers/fakePrisma");
const { createHmac } = require("node:crypto");
const a = "61400000001",
  b = "62800000002";
const db = createFakePrisma({
  user: ["alice", "bob"].map((id) => ({ id, role: "OWNER", status: "ACTIVE", isActive: true })),
  whatsappAiEvent: [],
  aiMessage: [],
  aiConversation: [],
  aiSetting: [],
  aiToolLog: [],
});
db.$transaction = (fn) => fn(db);
for (const name of ["whatsappAiEvent", "aiToolLog"]) {
  db[name].createMany = async ({ data }) => {
    let count = 0;
    for (const item of data) {
      if (
        item.messageId &&
        name === "whatsappAiEvent" &&
        db.tables[name].some((r) => r.messageId === item.messageId)
      )
        continue;
      await db[name].create({ data: { ...item, id: db.tables[name].length + 1, attempts: 0 } });
      count++;
    }
    return { count };
  };
}
require.cache[require.resolve("../src/prisma")] = { exports: { prisma: db } };
const ai = require("../src/services/whatsappAi");
const agent = require("../src/ai/agent");
const handler = require("../src/routes/whatsapp")
  .stack.find((l) => l.route?.methods.post)
  .route.stack.at(-1).handle;
const map = JSON.stringify({ [a]: "alice", [b]: "bob" });
test.beforeEach(() => {
  Object.assign(process.env, {
    WHATSAPP_ENABLED: "true",
    WHATSAPP_PHONE_NUMBER_ID: "100",
    WHATSAPP_GRAPH_VERSION: "v1.0",
    WHATSAPP_ACCESS_TOKEN: "test",
    WHATSAPP_APP_SECRET: "test",
    WHATSAPP_OWNER_NUMBERS: a + "," + b,
    WHATSAPP_AI_OWNERS: map,
    OPENAI_API_KEY: "fake",
  });
});
async function inbound(from, id, body, quote) {
  const message = { type: "text", from, id, text: { body }, context: { id: quote } };
  const payload = Buffer.from(
    JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            { field: "messages", value: { metadata: { phone_number_id: "100" }, messages: [message] } },
          ],
        },
      ],
    }),
  );
  const signature = "sha256=" + createHmac("sha256", "test").update(payload).digest("hex");
  let status;
  await handler(
    { body: payload, get: () => signature },
    {
      sendStatus: (code) => {
        status = code;
      },
    },
  );
  assert.equal(status, 200);
}
test("identity requires explicit owner mapping and notification allowlist", async () => {
  assert.equal(ai.identities().length, 2);
  for (const bad of [
    "",
    "invalid",
    JSON.stringify({ [a]: "alice", [b]: "alice" }),
    JSON.stringify({ 628999999999: "bob" }),
  ]) {
    process.env.WHATSAPP_AI_OWNERS = bad;
    assert.deepEqual(ai.identities(), []);
  }
});
test("groups, buttons, photos and unregistered numbers stay out of AI", async () => {
  const message = { type: "text", from: a, id: "1", text: { body: "hello" } };
  for (const overrides of [
    { group_id: "group" },
    { type: "button" },
    { type: "image" },
    { from: "628999999999" },
  ])
    assert.equal(await ai.receive({ ...message, ...overrides }), false);
});
test("signed webhook isolates owner history, keeps replies scoped and deduplicates", async (t) => {
  const sent = [],
    calls = [];
  t.mock.method(global, "fetch", async (url, options) => {
    const payload = JSON.parse(options.body);
    sent.push(payload);
    return Response.json({ messages: [{ id: "sent" + sent.length }] });
  });
  t.mock.method(agent, "runAgent", async (ctx) => {
    calls.push(ctx);
    return {
      content: "**Siap** [[visual:v1]] [[saran: lanjut]]",
      entities: [],
      usage: { input: 12, output: 6 },
      model: "test",
      status: "COMPLETE",
    };
  });
  const [first, second] = ai.identities();
  await ai.rememberNotification(a, "notice", { title: "PR-001" });
  await inbound(a, "1", "barang ini?", "notice");
  await inbound(a, "1", "barang ini?", "notice");
  await inbound(a, "2", "berapa harganya?");
  await ai.drain(first);
  await inbound(b, "3", "apa ini?", "notice");
  await ai.drain(second);
  assert.deepEqual(
    sent.map((r) => r.to),
    [a, a, b],
  );
  assert.equal(sent[0].text.body, "*Siap*");
  assert.equal(sent[0].context.message_id, "1");
  assert.match(calls[0].message, /PR-001/);
  assert.equal(calls[1].history.length, 2);
  assert.doesNotMatch(calls[2].message, /PR-001/);
  assert.equal(calls[2].history.length, 0);
  await inbound(a, "4", "/baru");
  await inbound(a, "5", "topik lain");
  await ai.drain(first);
  assert.equal(calls[3].history.length, 0);
  db.tables.user[1].isActive = false;
  await inbound(b, "6", "test");
  await ai.drain(second);
  assert.equal(calls.length, 4);
  assert.equal(sent.length, 5);
  assert.equal(db.tables.whatsappAiEvent.find((row) => row.messageId === "6").state, "IGNORED");
});
test("long plain text replies keep emoji intact", () => {
  const content = "a".repeat(3799) + "🚚" + "b".repeat(4100);
  const parts = ai.chunks(content);
  assert.equal(parts.join(""), content);
  assert.ok(parts.every((s) => s.length <= 3800 && !/[\uD800-\uDBFF]$/.test(s)));
});

test("AI disabled or quota exceeded never invokes a model", async (t) => {
  const run = t.mock.method(agent, "runAgent", async () => {
    throw Error("unexpected call");
  });
  const messages = [];
  t.mock.method(global, "fetch", async (url, options) => {
    messages.push(JSON.parse(options.body).text.body);
    return Response.json({ messages: [{ id: "info" }] });
  });
  const [first] = ai.identities();
  db.tables.aiSetting.push({ id: "default", enabled: false });
  await inbound(a, "disabled", "ada berapa mobil?");
  await ai.drain(first);
  db.tables.aiSetting[0] = { id: "default", enabled: true, dailyRequestLimit: 0 };
  await inbound(a, "quota", "ada berapa mobil?");
  await ai.drain(first);
  db.tables.aiSetting.length = 0;
  assert.equal(run.mock.callCount(), 0);
  assert.match(messages[0], /dinonaktifkan/);
  assert.match(messages[1], /Batas permintaan/);
});
