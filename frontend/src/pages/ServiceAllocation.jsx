const money = value => "Rp" + value.toLocaleString("id-ID", { maximumFractionDigits: 2 });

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
  if (!line && item.serviceShare) return <small>Jasa +{money(item.serviceShare.perUnit)} · Modal {money(item.purchaseOrderItem.unitPrice + item.serviceShare.perUnit)} / {item.purchaseOrderItem.item.unit}</small>;
  if (!line) return null;
  return <small>Jasa +{money(line.serviceAllocation.perUnit)} · Modal {money(line.serviceAllocation.unitCost)} / {item.purchaseOrderItem.item.unit}</small>;
}
