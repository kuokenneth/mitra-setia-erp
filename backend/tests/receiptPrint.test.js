const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { Prisma } = require('@prisma/client');
const { prisma } = require('../src/prisma');
let records = [], query;
prisma.goodsReceipt.findMany = async args => {
  query = args;
  const fields = new Set(Prisma.dmmf.datamodel.models.find(model => model.name === 'GoodsReceipt').fields.map(field => field.name));
  for (const sort of args.orderBy) for (const field of Object.keys(sort)) assert.ok(fields.has(field), `Unknown GoodsReceipt sort field ${field}`);
  return records;
};
const route = require('../src/routes/purchasing').stack.find(layer => layer.route?.path === '/receipts/group/print').route.stack.at(-1).handle;
const receipt = (id, supplierId = 'supplier') => ({ id, number: `GR-${id}`, purchaseOrderId: `po-${id}`, purchaseOrder: { number: `PO-${id}`, supplierId, supplier: { name: 'SINAR BINTANG' } }, receivedAt: new Date('2026-11-18T02:00:00Z'), location: { name: 'Gudang sparepart' }, createdBy: { name: 'Staff' }, deliveryNote: 'SB1628', items: [{ qty: 6, condition: 'GOOD', purchaseOrderItem: { item: { sku: 'RMH_BUSHING_NO_MRK', name: 'RUMAH BUSHING (GK ADA MEREK)', unit: 'PCS' } } }] });
async function print(ids) {
  const result = { status: 200 };
  await route({ query: { ids } }, { status(code) { result.status = code; return this; }, json(body) { result.body = body; return this; }, type(type) { result.type = type; return this; }, send(body) { result.body = body; return this; } });
  return result;
}
test('single receipt from the group print action renders using valid Prisma sorting', async () => {
  records = [receipt('one')]; const result = await print('one');
  assert.equal(result.status, 200); assert.equal(result.type, 'html');
  assert.match(result.body, /BUKTI PENERIMAAN BARANG/); assert.match(result.body, /SB1628/); assert.match(result.body, /RUMAH BUSHING/);
  assert.deepEqual(query.orderBy, [{ receivedAt: 'asc' }, { id: 'asc' }]);
});
test('multiple POs print together while missing receipts and mixed suppliers are rejected', async () => {
  records = [receipt('one'), receipt('two')];
  assert.match((await print('one,two')).body, /2 penerimaan/);
  assert.equal((await print('one,two,missing')).status, 404);
  records = [receipt('one'), receipt('two', 'different')];
  assert.equal((await print('one,two')).status, 400);
  assert.equal((await print('')).status, 400);
});
test('receipt print uses saved prices and discounts and extracts included PPN', async () => {
  const first = receipt('one');
  first.discount = 45_000;
  Object.assign(first.items[0], { qty: 2, originalUnitPrice: 550_000, originalAmount: 1_100_000, discountBps: 500 });
  first.items[0].purchaseOrderItem.unitPrice = 600_000;
  records = [first];
  const { body } = await print('one');
  assert.match(body, />Harga\/Unit<\/th>/);
  assert.match(body, />Rp\s*550\.000<\/td>/);
  assert.match(body, />Subtotal<\/th><td class="right">Rp\s*1\.100\.000<\/td>/);
  assert.match(body, />Diskon<\/th><th class="right">Total<\/th>/);
  assert.match(body, />5%<\/td><td class="right">Rp\s*1\.045\.000<\/td>/);
  assert.match(body, />Diskon barang<\/th><td class="right">-Rp\s*55\.000<\/td>/);
  assert.match(body, />Diskon tambahan<\/th><td class="right">-Rp\s*45\.000<\/td>/);
  assert.match(body, />Harga sebelum PPN<\/th><td class="right">Rp\s*900\.901<\/td>/);
  assert.match(body, />PPN<\/th><td class="right">Rp\s*99\.099<\/td>/);
  assert.match(body, />Total akhir<\/th><td class="right">Rp\s*1\.000\.000<\/td>/);
  assert.doesNotMatch(body, /GR \/ PO|Kondisi|Rincian penerimaan|PPN 11%/);
});
test('batch receipt saves one discount proportionally and rejects an excessive discount', async t => {
  const router = require('../src/routes/purchasing');
  const saveBatch = router.stack.find(layer => layer.route?.path === '/receipts/batch').route.stack.at(-1).handle;
  const orderIds = ['one', 'two'];
  const updates = [];
  const lines = [];
  const tx = {
    purchaseOrder: {
      findMany: async () => orderIds.map(id => ({ id, supplierId: 'supplier' })),
      findUnique: async ({ where }) => ({
        status: 'SENT_TO_SUPPLIER', supplier: {}, items: [
          { id: where.id, qty: 1, receivedQty: 0, item: { unit: 'PCS' } },
        ],
      }),
      update: async () => {},
    },
    purchaseOrderItem: { findMany: async () => [{ qty: 1, receivedQty: 1 }], update: async () => {} },
    goodsReceipt: {
      findFirst: async () => null,
      create: async ({ data }) => ({ id: data.purchaseOrderId, discount: 0 }),
      update: async ({ where, data }) => {
        const record = { id: where.id, ...data };
        updates.push(record);
        return record;
      },
    },
    goodsReceiptItem: { create: async ({ data }) => {
      lines.push(data);
      return { id: 'line' };
    } },
    inventoryBatch: { create: async () => ({ id: 'batch' }) },
    inventoryStock: { upsert: async () => {} },
    stockMovement: { create: async () => {} },
    journalEntry: { findUnique: async () => ({ id: 'journal' }) },
  };
  const transaction = prisma.$transaction;
  prisma.$transaction = async callback => callback(tx);
  t.after(() => { prisma.$transaction = transaction; });
  const submit = async (discount, firstItemDiscount = 2000) => {
    const result = { status: 200 };
    await saveBatch({
      user: { id: 'staff' },
      body: {
        locationId: 'warehouse', deliveryNoteProofUrl: '/proof.jpg', deliveryNoteMimeType: 'image/jpeg', discount,
        receipts: orderIds.map((id, index) => ({
          purchaseOrderId: id, items: [{ purchaseOrderItemId: id, qty: 1, totalAmount: (index + 1) * 100, discountBps: index === 0 ? firstItemDiscount : 200 }],
        })),
      },
    }, { status(code) { result.status = code; return this; }, json(body) { result.body = body; } });
    return result;
  };
  const accepted = await submit(100);
  assert.equal(accepted.status, 200);
  assert.deepEqual(accepted.body.receipts, [{ id: 'one', discount: 29 }, { id: 'two', discount: 71 }]);
  assert.deepEqual(lines.map(line => line.discountBps), [2000, 200]);
  assert.equal((await submit(277)).status, 400);
  assert.equal((await submit(10, 10001)).status, 400);
  assert.equal(updates.length, 2);
});
after(async () => prisma.$disconnect());
