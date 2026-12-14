const money = value => "Rp" + value.toLocaleString("id-ID", { maximumFractionDigits: 2 });

export function allocationOptions(rows, repairs, form) {
  const sources = repairs.map(row => ({ id: row.id, name: row.item?.name, ref: row.maintenance?.number, amount: Number(row.totalCost) }));
  const targets = [];
  for (const { item, receipt } of rows) {
    const poi = item.purchaseOrderItem;
    const product = poi.item;
    const qty = Number(form.itemQuantities[item.id]);
    const price = Number(form.itemPrices[item.id]);
    const row = { id: item.id, name: product.name, ref: receipt.number, qty, price, unit: product.unit };
    if (product.unit === "JASA" && product.sku?.startsWith("JASA_REPAIR_") && !product.isSerialized) {
      sources.push({ ...row, amount: Math.round(qty * price) });
    } else if (product.unit !== "JASA" && !poi.partRepairId && !poi.tireRetreadId) {
      targets.push({ ...row, disabled: qty !== item.qty || !!item.returnedQty });
    }
  }
  const selection = form.serviceAllocation;
  const chosen = sources.filter(row => selection?.sourceIds.includes(row.id));
  const goods = targets.filter(row => !row.disabled && selection?.targetIds.includes(row.id));
  const total = chosen.reduce((sum, row) => sum + row.amount, 0);
  const qty = goods.reduce((sum, row) => sum + row.qty, 0);
  const valid = !selection || (total > 0 && qty > 0 && chosen.length === selection.sourceIds.length && goods.length === selection.targetIds.length);
  return { sources, targets, valid, total, qty, perUnit: qty ? total / qty : 0 };
}

export default function ServiceAllocation({ options, selection, onChange }) {
  const { sources, targets, total, qty, perUnit, valid } = options;
  if (!selection && (!sources.length || !targets.length)) return null;
  function toggle(field, id) {
    const ids = selection[field];
    onChange({ ...selection, [field]: ids.includes(id) ? ids.filter(key => key !== id) : [...ids, id] });
  }
  return <section className="service-cost">
    <label><input type="checkbox" checked={!!selection} onChange={() => onChange(selection ? null : {
      sourceIds: sources.length === 1 ? [sources[0].id] : [], targetIds: [],
    })}/><strong>Alokasikan biaya jasa ke barang</strong></label>
    {selection && <>
      <p>Biaya dibagi rata per unit yang dipilih. Total invoice tetap sama.</p>
      <h4>Biaya jasa</h4>
      {sources.map(row => <label key={row.id}>
        <input type="checkbox" checked={selection.sourceIds.includes(row.id)} onChange={() => toggle("sourceIds", row.id)}/>
        <span>{row.name}<small>{row.ref}</small></span><b>{money(row.amount)}</b>
      </label>)}
      <h4>Barang tujuan</h4>
      {targets.map(row => {
        const checked = selection.targetIds.includes(row.id);
        return <label key={row.id}>
          <input type="checkbox" disabled={row.disabled} checked={checked} onChange={() => toggle("targetIds", row.id)}/>
          <span>{row.name} · {row.qty} {row.unit}<small>{row.ref} · {row.disabled ? "Harus ditagihkan penuh tanpa retur" : money(row.price) + " / " + row.unit}</small></span>
          {checked && valid && <b>Modal {money(row.price + perUnit)} / {row.unit}</b>}
        </label>;
      })}
      {valid ? <p className="service-result">{money(total)} ÷ {qty} unit = tambahan {money(perUnit)} per unit</p>
        : <p role="alert">Pilih jasa dan barang yang ditagihkan penuh. Jika rincian berubah, matikan lalu aktifkan kembali alokasi untuk memilih ulang.</p>}
    </>}
  </section>;
}

export function AllocatedCost({ item }) {
  const line = item.supplierBillItems?.find(row => row.serviceAllocation && row.bill?.status !== "VOID");
  if (!line) return null;
  return <small>Jasa +{money(line.serviceAllocation.perUnit)} · Modal {money(line.serviceAllocation.unitCost)} / {item.purchaseOrderItem.item.unit}</small>;
}
