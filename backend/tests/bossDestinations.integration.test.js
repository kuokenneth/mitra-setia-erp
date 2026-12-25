const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const url = process.env.BOSS_TEST_DATABASE_URL;

test("Boss approval splits repeated SKUs, serialized goods and services across destinations", { skip: !url }, async t => {
  const target = new URL(url);
  assert.equal(target.hostname, "localhost");
  assert.match(target.pathname, /^\/boss_test\w*$/);
  process.env.DATABASE_URL = url;
  const { prisma: db } = require("../src/prisma");
  t.after(() => db.$disconnect());
  t.mock.method(require("../src/services/ownerNotifications"), "notifyOwnerSafely", async () => {});
  const router = require("../src/routes/purchasing");
  const name = randomUUID();
  const user = await db.user.create({ data: { email: name+"@example.test", password: "unused", role: "OWNER" } });
  const { id: supplierId } = await db.supplier.create({ data: { name } });
  const { id: locationId } = await db.inventoryLocation.create({ data: { name } });
  await db.account.createMany({ data: [["1201","ASSET"],["5001","EXPENSE"],["2001","LIABILITY"]].map(([code,type])=>({code,type,name:code})), skipDuplicates:true });
  const trucks = await Promise.all(["a","b"].map(s => db.truck.create({data:{plateNumber:name+s}})));
  const {id:itemId} = await db.item.create({data:{name,sku:name}});
  const unit = await db.item.create({data:{name:name+"serial",sku:name+"serial",isSerialized:true}});
  const goods = { itemId, qty:1, unitPrice:100 };
  const service = { kind:"SERVICE", serviceName:name+"service", qty:1, unitPrice:500 };
  const items = [goods, {...goods,truckId:trucks[0].id,discountBps:1000}, {...goods,truckId:trucks[1].id,qty:2},
    {...goods,itemId:unit.id,truckId:trucks[1].id,serials:[name]}, service,{...service, truckId:trucks[0].id}];
  const fields = { supplierId,locationId,deliveryNote:name,receivedDate:"2026-11-18",proof:{url:"/test",mimeType:"image/jpeg"} };
  async function call(path,body,id) {
    const res = { status(code) { this.code=code; return this; }, json(data) { this.data=data; } };
    await router.stack.find(l => l.route?.path === path && !l.route.methods.get).route.stack.at(-1).handle({user,body,params:{id}},res);
    return res.data;
  }
  const submit = rows => call("/boss-purchases",{...fields,items:rows});
  assert.ok((await submit([{...goods,truckId:"missing"}])).error);
  assert.ok((await submit([{...items[3],serials:[]}])).error);
  const job = await db.truckMaintenance.create({data:{truckId:trucks[1].id, number:name, title:"Servis aktif"}});
  await db.truckMaintenance.create({data:{truckId:trucks[0].id, number:name+"old", title:"Servis lama",status:"DONE"}});
  const result = await submit(items);
  assert.ok(result.entry,result.error);
  assert.equal(await db.inventoryStock.count({where:{itemId}}),0);
  const approve = () => call("/boss-purchases/:id/review",{decision:"approve"},result.entry.id);
  const approved = await approve();
  assert.ok(approved.receipt,approved.error);
  assert.ok((await approve()).error);
  const issues = await db.stockMovement.findMany({where:{type:"OUT", toTruckId:{in:trucks.map(t=>t.id)}}});
  assert.equal(issues.length,3);
  for (const row of issues) assert.equal(row.maintenanceId, row.toTruckId === trucks[1].id ? job.id : null);
  assert.equal(await db.truckSparePartAssignment.count({where:{maintenanceId:job.id,truckId:trucks[1].id}}),1);
  const receiptId = approved.receipt.id;
  const lines = await db.goodsReceiptItem.findMany({where:{receiptId},include:{purchaseOrderItem:true}});
  assert.equal(lines.length,6);
  assert.equal(await db.inventoryBatch.count({where:{goodsReceiptId:receiptId}}),4);
  assert.equal((await db.inventoryStock.findFirst({where:{itemId}})).qty,1);
  for (const [i,truck] of trucks.entries()) {
    const stock = await db.truckPartStock.findFirst({where:{truckId:truck.id,itemId}});
    assert.equal(stock.qty,i+1);
    assert.equal(stock.unitPrice,i===0?90:100);
  }
  assert.equal(await db.truckSparePartAssignment.count({where:{truckId:trucks[1].id}}),1);
  const journal = await db.journalEntry.findFirst({where:{sourceId:receiptId},include:{lines:{include:{account:true}}}});
  assert.equal(journal.lines.find(l=>l.account.code==="1201").debit,100n);
  assert.equal(journal.lines.find(l=>l.account.code==="5001").debit,1390n);
  const services = await require("../src/services/bossTruckServices").bossTruckServices(db,{gte:new Date("2026-11-01")});
  assert.equal(services.get(trucks[0].id)[0].totalCost,500);
  const invoice = await call("/bills",{supplierId,invoiceNumber:name,invoiceDate:"2026-11-18",receiptIds:[receiptId],
    itemIds:lines.map(l=>l.id),itemPrices:Object.fromEntries(lines.map(l=>[l.id,l.purchaseOrderItem.unitPrice]))});
  assert.ok(invoice.bill,invoice.error);
  assert.equal(invoice.bill.amount,1490);

  // 4 wheels in the warehouse + 3 for a truck. A third item is excluded.
  const wheelB = await db.item.create({ data: { name:name+"B", sku:name+"B" } });
  const shared = await submit([{...goods, qty:4}, {...goods, itemId:wheelB.id, qty:3, unitPrice:200, truckId:trucks[1].id},
    {...goods, qty:2}, {...service, unitPrice:700, shared:true}]);
  assert.ok(shared.entry, shared.error);
  const receive = targetIndexes => call("/boss-purchases/:id/review", {decision:"approve", targetIndexes}, shared.entry.id);
  for (const invalid of [[], [0,0], [3], [9]]) assert.ok((await receive(invalid)).error);
  const accepted = await receive([0,1]);
  assert.ok(accepted.receipt, accepted.error);
  const readRows = () => db.goodsReceiptItem.findMany({where:{receiptId:accepted.receipt.id},include:{inventoryBatch:true,purchaseOrderItem:true}});
  const rows = await readRows();
  const verify = list => {
    assert.equal(list.find(r=>r.qty===4).inventoryBatch.unitPrice,200);
    assert.equal(list.find(r=>r.qty===3).inventoryBatch.unitPrice,300);
    assert.equal(list.find(r=>r.qty===2).inventoryBatch.unitPrice,100);
    assert.equal(list.find(r=>r.qty===1).inventoryBatch,null);
  };
  verify(rows);
  const posting = await db.journalEntry.findFirst({where:{sourceId:accepted.receipt.id},include:{lines:{include:{account:true}}}});
  assert.equal(posting.lines.find(l=>l.account.code==="1201").debit,1000n);
  assert.equal(posting.lines.find(l=>l.account.code==="5001").debit,900n);
  const matched = await call("/bills",{supplierId,invoiceNumber:name+"B",invoiceDate:"2026-11-18",receiptIds:[accepted.receipt.id],
    itemIds:rows.map(l=>l.id),itemPrices:Object.fromEntries(rows.map(l=>[l.id,l.purchaseOrderItem.unitPrice]))});
  assert.ok(matched.bill,matched.error);
  assert.equal(matched.bill.amount,1900);
  verify(await readRows());
  assert.equal(matched.bill.items.filter(i=>i.serviceAllocation?.perUnit===100).length,2);
});
