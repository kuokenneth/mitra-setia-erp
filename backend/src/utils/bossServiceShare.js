// Indexes refer to the immutable submission, before PR and PO IDs are generated.
function splitBossServices(items, indexes = []) {
  const sources = items.filter(line => line.shared);
  if (!sources.length) return;
  if (!Array.isArray(indexes) || !indexes.length || new Set(indexes).size !== indexes.length ||
      indexes.some(i => !Number.isInteger(i) || items[i]?.kind !== "GOODS")) {
    throw new Error("Pilih barang untuk pembagian biaya jasa tanpa duplikasi.");
  }
  const total = sources.reduce((sum, row) => sum + row.unitPrice, 0);
  const quantity = indexes.reduce((sum, i) => sum + items[i].qty, 0);
  const perUnit = total / quantity;
  // Round cumulative rupiah so individual movement totals add up to the invoice.
  let units = 0, allocated = 0;
  for (const i of indexes) {
    units += items[i].qty;
    const cumulative = Math.round(units * perUnit);
    items[i].serviceShare = { total, quantity, perUnit, amount: cumulative - allocated };
    allocated = cumulative;
  }
}

function bossLine(receipt, item) {
  return receipt.bossPurchaseReceipt?.payload.items.find(row => row.purchaseOrderItemId === item.purchaseOrderItemId);
}
module.exports = { splitBossServices, bossLine };
