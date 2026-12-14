const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const url = process.env.STOCK_RETURN_TEST_URL;

test("Gunakan Stok returns to source once, including partial truck and office returns", { skip: !url }, async t => {
  const target = new URL(url);
  assert.equal(target.hostname, "localhost");
  assert.match(target.searchParams.get("host") || "", /^\/private\/tmp\/stocktest\.\w+$/);
  process.env.DATABASE_URL = url;
  process.env.JWT_SECRET = randomUUID();
  const { prisma: db } = require("../src/prisma");
  const app = require("express")();
  app.use(require("express").json(), require("../src/routes/inventory"));
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => { server.close(); await db.$disconnect(); });
  const name = randomUUID();
  const user = await db.user.create({ data: { email: name+"@example.test", password: "unused", role: "OWNER", status: "ACTIVE" } });
  const token = require("jsonwebtoken").sign({ id: user.id }, process.env.JWT_SECRET);
  const request = async (path, body) => {
    const res = await fetch("http://127.0.0.1:"+server.address().port+path, {
      method: body ? "POST" : "GET", headers: { Authorization: "Bearer "+token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return res.json();
  };
  await db.account.createMany({ data: [{ name, code: "1201", type: "ASSET" }, { name, code: "5001", type: "EXPENSE" }], skipDuplicates: true });
  const { id: truckId } = await db.truck.create({ data: { plateNumber: name } });
  const { id: itemId } = await db.item.create({ data: { name, sku: name } });
  const { id: locationId } = await db.inventoryLocation.create({ data: { name } });
  const source = { itemId, locationId };
  await db.inventoryStock.create({ data: { ...source, qty: 4 } });
  await db.inventoryBatch.create({ data: { ...source, receivedQty: 4, remainingQty: 4, unitPrice: 500, receivedAt: new Date() } });
  for (const destinationType of ["TRUCK", "OPERATIONAL"]) {
    const out = await request("/consume", { ...source, destinationType, truckId, qty: 3 });
    assert.ok(out.ok, out.error);
    const id = out.movement.id;
    const available = async () => (await request("/movements?returnOptions=true&itemId="+itemId)).movements.find(m => m.id === id).returnableQty;
    const send = (qty, reason = "Tidak dipakai") => request("/consume/"+id+"/return", { qty, reason });
    assert.equal(await available(), 3);
    assert.ok((await send(1, " ")).error);
    assert.ok((await send(1)).ok);
    assert.equal(await available(), 2);
    assert.ok((await send(3)).error);
    const results = await Promise.all([send(2), send(2)]);
    assert.equal(results.filter(r => r.ok).length, 1, JSON.stringify(results));
    assert.equal(await available(), undefined);
    assert.equal((await db.inventoryStock.findFirst({ where: source })).qty, 4);
    assert.equal((await db.inventoryBatch.findFirst({ where: source })).remainingQty, 4);
    assert.equal((await db.truckPartStock.findFirst({ where: { truckId, itemId } })).qty, 0);
    const credits = await db.stockMovement.findMany({ where: { itemId, type: "IN", note: { startsWith: "RETURN_OF:"+id } } });
    assert.equal(credits.reduce((sum, m) => sum + m.totalCost, 0), 1500);
    assert.equal(await db.journalEntry.count({ where: { sourceType: "INVENTORY_RETURN", sourceId: { in: credits.map(m => m.id) } } }), 2);
  }
});
