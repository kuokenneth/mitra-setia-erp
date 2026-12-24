const test = require("node:test");
const assert = require("node:assert/strict");
const { defaults, prepare, estate } = require("../src/utils/invoicePrintOptions");
const { invoiceDetailHtml, invoiceDetailSheet, invoiceReceiptHtml } = require("../src/utils/invoiceReceipt");
const invoice = { issuedAt: "2026-12-21", customerName: "PT. PERMATA AGRO PERSADA" };
const rows = [{ key: "a", plate: "BK 101", initialKg: 500, receivedPackages: 0 }, { key: "b", plate: "BK 102", initialKg: 400 }];
const profile = defaults(invoice, rows);
const values = { rows: { a: { weighingSlipNo: "001-ABC", receivedPackages: "12", initialKg: 999 }, b: { receivedPackages: "10", unloadedKg: "397.5" } }, header: { extra: "A&B" } };

test("Permata keeps grouped columns and fills gaps by row without replacing source values", () => {
  assert.deepEqual(profile.columns, estate);
  const { filled, settings } = prepare({ profile, values }, [...rows].reverse(), {});
  assert.equal(filled[1].receivedPackages, 0);
  assert.equal(filled[1].initialKg, 500);
  assert.equal(filled[0].unloadedKg, 397.5);
  assert.equal(rows[0].weighingSlipNo, undefined);
  const html = invoiceDetailHtml({ invoice, rows: filled, profile: settings, total: 10000 });
  assert.match(html, /Qty Terima Kebun/);
  assert.match(html, /001-ABC/);
});
test("standard customers can hide fields and add escaped labels without changing totals", () => {
  const standard = defaults({customerName:"Lain"}, rows);
  assert.ok(!standard.columns.includes("weighingSlipNo"));
  const { filled, settings } = prepare({ profile: { ...standard, receipt: [], columns:["plate","extra"], extraLabel:"<Tiket>", receiptLabel:"Kontrak" }, values }, rows, { extra:"" });
  const html = invoiceDetailHtml({ invoice, rows:filled, profile:settings, total:10000 });
  assert.doesNotMatch(html, /Tgl Bongkar|Slip Timbangan|Qty Terima Kebun/);
  assert.match(html, /&lt;Tiket&gt;/);
  const cover = invoiceReceiptHtml({profile:settings, issuedAt:invoice.issuedAt, amount:10000, extra:"A&B", route:"HIDDEN"});
  assert.match(cover,/A&amp;B/);
  assert.match(cover,/10\.000/);
  assert.doesNotMatch(cover,/HIDDEN|CIMB|No\. DO/);
});
test("invalid print fields, fractional sacks and negative weights are rejected", () => {
  assert.throws(() => prepare({ profile:{...profile,columns:["plate","total"]}, values },rows,{}));
  for (const b of [{receivedPackages:"1.5"},{unloadedKg:-1},{dispatchDate:"2026-02-31"}]) {
    assert.throws(() => prepare({ profile, values:{rows:{b}} }, rows,{}));
  }
});

test("letter keeps recipient, freight description, table, amount and signature in order", () => {
  for (const layout of ["estate", "standard"]) {
    const html = invoiceDetailHtml({ invoice: { ...invoice, order: { deliveryOrderNo: "DO-123", spkNo: "SPK-456" }, plannedQuantity: 2200, billableQuantity: 2200, discount: 24200 },
      rows: rows.map(row => ({ ...row, rate: 550, unit: "kg" })), subject: "Tagihan", description: "Pupuk & muatan", total: 1210000,
      profile: layout === "estate" ? profile : defaults({ customerName: "Other" }, rows) });
    assert.match(html, /class="permata-letterhead"/);
    assert.doesNotMatch(html, /PPh 23|24\.200/);
    const sections = [ "Kepada Yth.", invoice.customerName, "Pupuk &amp; muatan", "DO-123", "SPK-456", "Partai", "<table", "</table>", "2.200 Kg ×", "1.210.000", "Terbilang", "Hormat kami", "RISWANTO"];
    let pos = -1;
    for (const text of sections) {
      pos = html.indexOf(text, pos + 1);
      assert.notEqual(pos, -1, text);
    }
  }
});

test("estate header includes letterhead, recipient and date and combines freight title and cargo", () => {
  const html = invoiceDetailHtml({ invoice, rows, profile, description: "Pupuk Urea", from: "Dumai", to: "Kebun", total: 0 });
  assert.match(html, /CV[.] MITRA SETIA.*Jln[.] Cemara No[.] 40.*Deli Serdang.*Kepada Yth[.]<br><strong>PT[.] PERMATA AGRO PERSADA.*<time>Medan, 21 Desember 2026/s);
  assert.match(html, /Perincian Ongkos Angkut Pupuk Urea<\/h3>.*Dari<.*>Dumai<.*Ke<.*>Kebun<.*DO NO.*SPK NO.*Partai.*<table/s);
});

test("standard invoice derives the same header while retaining its own table", () => {
  const customer = { customerName: "PT. FERTILIZER INTI TECHNOLOGY", issuedAt: "2026-12-21",
    order: { deliveryOrderNo: "PO : 1507018028", spkNo: "SO2611000863" }, billableQuantity: 200000 };
  const loads = [{ cargo: "CAKRA PANDAWA AC", from: "Gudang", to: "Medan", sentPackages: 600 }];
  for (const profile of [undefined, defaults(customer, loads)]) {
    const html = invoiceDetailHtml({ invoice: customer, rows: loads, profile, total: 0 });
    assert.match(html, /Kepada Yth.*FERTILIZER.*Medan, 21 Desember 2026.*Perincian Ongkos Angkut CAKRA PANDAWA AC.*Dari<.*>Gudang<.*Ke<.*>Medan<.*PO NO.*1507018028.*SPK NO.*SO2611000863.*Partai.*200\.000 KG.*<table.*<th>Tanggal<\/th>/s);
    assert.doesNotMatch(html, /Di tempat|permata-meta|Qty Terima Kebun|No. Slip Timbangan Kebun/);
  }
});

test("receipt sheet repeats the same invoice and amount for customer and archive", () => {
  const html = invoiceReceiptHtml({ issuedAt: invoice.issuedAt, customer: "PT FIT", number: "KW-001", invoiceNumber: "INV-001", amount: 1250000, status: "Draft", deliveryOrderNo: "DO 123", reference: "STO 456" });
  assert.equal(html.match(/class="receipt-half"/g).length, 2);
  assert.doesNotMatch(html, /<small>(?:Pelanggan|Pertinggal|Draft)<\/small>/);
  for (const copy of html.matchAll(/<dl class="receipt-fields">(.*?)<\/dl>/gs)) {
    assert.deepEqual([...copy[1].matchAll(/<dt>(.*?)<\/dt>/g)].map(match => match[1]),
      ["Telah Terima Dari", "Uang Sejumlah", "Untuk Pembayaran", "No. DO", "No. STO"]);
  }
  for (const value of ["KW-001", "PT FIT", "1.250.000", "RISWANTO"]) assert.equal(html.split(value).length, 3);
});

test("rekap umum dan kebun dicetak pada dua halaman terpisah", () => {
  for (const customerName of ["FIT", "PT Permata Agro Persada"]) {
    const html = invoiceDetailSheet({ invoice: { customerName, issuedAt: new Date() }, rows: [], total: 0 });
    assert.equal(html.match(/class="detail-page"/g)?.length, 2);
    assert.doesNotMatch(html, /receipt-half/);
    assert.equal(html.match(/RISWANTO/g)?.length, 2);
    assert.match(html, /id="detail-customer"/);
    assert.match(html, /id="detail-office"/);
  }
});

test("editable recap date and custom column order carry through to PDF markup", () => {
  for (const layout of ["standard", "estate"]) {
    const source = [
      { key: "trip", loadingDate: "2026-12-03", unloadingDate: "2026-12-07", plate: "BK 101" },
      { key: "other", loadingDate: "2026-12-05", unloadingDate: "2026-12-08", plate: "BK 102" },
    ];
    const { settings, saved, filled } = prepare({
      profile: { ...profile, layout, columns: ["index", "unloadingDate", "plate", "dispatchDate"], rowSort: "date:asc" },
      values: { rows: { trip: { date: "2026-12-09", unloadingDate: "2026-12-10" } } },
    }, source, {});
    assert.deepEqual(settings.columns, ["index", "unloadingDate", "plate", "date"]);
    assert.equal(saved.rows.trip.date, "2026-12-09");
    assert.equal(source[0].unloadingDate, "2026-12-07");
    assert.deepEqual(filled.map(row => row.plate), ["BK 102", "BK 101"]);
    const html = invoiceDetailHtml({ invoice, rows: filled, profile: settings, total: 0 });
    assert.match(html, /<th>No[.]<\/th><th>Tanggal<\/th><th>No[.] Polisi<\/th><th>Tanggal<\/th>/);
    assert.match(html, /10 Des 2026<\/td><td class="">BK 101<\/td><td class="">09 Des 2026/);
  }
});

test("document numbers are split and use the selected labels on receipt and recap", () => {
  const source = { deliveryOrderNo: "DO : 8111310993, STO : 8116059367", spkNo: "STO 8116059367" };
  const chosen = { ...profile, orderNumberType: "PO", referenceNumberType: "STO" };
  const { settings } = prepare({ profile: chosen, values: {} }, rows, {});
  const receipt = invoiceReceiptHtml({ ...source, reference: source.spkNo, profile: settings, issuedAt: invoice.issuedAt, amount: 10000 });
  assert.match(receipt, /No[.] PO<\/dt><dd>8111310993<\/dd><\/div>\s*<div class="receipt-field"><dt>No[.] STO<\/dt><dd>8116059367<\/dd>/);
  assert.equal(receipt.match(/8116059367/g).length, 2);
  const recap = invoiceDetailHtml({ invoice: { ...invoice, order: source }, rows, profile: settings, total: 10000 });
  assert.match(recap, /PO NO<\/dt><dd>8111310993<\/dd>.*STO NO<\/dt><dd>8116059367<\/dd>/s);
  assert.equal(recap.match(/8116059367/g).length, 1);
});

test("recap title follows the edited receipt payment text in both layouts", () => {
  const header = { purpose: "Ongkos angkut muatan awal" };
  for (const layout of ["standard", "estate"]) {
    for (const purpose of ["Ongkos angkut Pupuk & Karung", "Perincian Ongkos angkut Pupuk & Karung"]) {
      const { saved, settings, filled } = prepare({
        profile: { ...profile, layout }, values: { header: { purpose } },
      }, rows, header);
      const html = invoiceDetailHtml({ invoice, rows: filled, profile: settings, total: 0, purpose: saved.header.purpose });
      assert.match(html, /<h3[^>]+>Perincian Ongkos angkut Pupuk &amp; Karung<\/h3>/);
    }
  }
});


test("recap places a long address below its location name and keeps block codes intact", () => {
  const html = invoiceDetailHtml({
    invoice, rows, total: 0,
    from: "PT. FERTILIZER INTI TECHNOLOGY - JL. RAYA MANYAR BLOK E-10, KAB. GRESIK",
    to: "PT. SAWIT SUKSES SEJATI - KEBUN MADINA SELATAN",
  });
  assert.match(html, /permata-route-name">PT[.] FERTILIZER INTI TECHNOLOGY<\/strong><span class="permata-route-address">JL[.] RAYA MANYAR BLOK <span class="permata-route-code">E-10<\/span>, KAB[.] GRESIK/);
  assert.match(html, /permata-route-label">Ke<.*permata-route-name">PT[.] SAWIT SUKSES SEJATI<\/strong><span class="permata-route-address">KEBUN MADINA SELATAN/);
});

test("recap prints original weight and gross freight without a shrinkage deduction row", () => {
  for (const layout of ["standard", "estate"]) {
    const html = invoiceDetailHtml({
      invoice: { ...invoice, plannedQuantity: 200000, billableQuantity: 199750, subtotal: 127041000, cargoLossAmount: 159000 },
      rows: [{ unit: "kg", rate: 636, initialKg: 200000, unloadedKg: 199170 }],
      profile: { ...profile, layout },
      total: 127041000,
    });
    assert.match(html, /<dt>Partai<\/dt><dd>200[.]000 KG/);
    assert.match(html, /<dt>Ongkos<\/dt><dd>200[.]000 Kg × Rp\s636 = Rp\s127[.]200[.]000/);
    assert.doesNotMatch(html, /Potongan susut|250 Kg · -Rp/);
    assert.match(html, /<dt>Total (?:ongkos|Tagihan)<\/dt><dd>Rp\s127[.]041[.]000/);
  }
});

test("recap and receipt use the same selected scale weight in print", () => {
  const loads = [
    { key: "a", unit: "kg", rate: 636, initialKg: 120000, unloadedKg: 119500 },
    { key: "b", unit: "kg", rate: 636, initialKg: 80000, unloadedKg: 79670 },
  ];
  for (const layout of ["standard", "estate"]) {
    for (const [basis, weight, amount] of [
      ["initial", "200.000", "127.200.000"], ["final", "199.170", "126.672.120"],
    ]) {
      const { settings, filled } = prepare({ profile: { ...profile, layout, freightWeightBasis: basis }, values: {} }, loads, {});
      assert.equal(settings.freightWeightBasis, basis);
      const storedInvoice = { ...invoice, plannedQuantity: 200000, subtotal: 127041000, total: 127041000 };
      const { invoicePrintAmounts } = require("../src/utils/invoicePrintOptions");
      const printAmounts = invoicePrintAmounts(storedInvoice, filled, settings);
      const html = invoiceDetailHtml({
        invoice: { ...storedInvoice, ...printAmounts },
        rows: filled, profile: settings, total: printAmounts.total,
      });
      const receipt = invoiceReceiptHtml({ profile: settings, issuedAt: invoice.issuedAt, amount: printAmounts.total });
      const amountPattern = amount.replaceAll(".", "\\.");
      assert.match(html, /<dt>Partai<\/dt><dd>200\.000 KG/);
      assert(html.replace(/\u00a0/g, " ").includes(`${weight} Kg × Rp 636 = Rp ${amount}`));
      assert.match(html, new RegExp(`<dt>Total [Tt]agihan</dt><dd>Rp\\s${amountPattern}</dd>`));
      assert.match(receipt, new RegExp(`<small>Nominal</small><strong>Rp\\s${amountPattern}</strong>`));
      assert.doesNotMatch(html, /Dasar ongkos|127[.]041[.]000/);
      assert.equal(storedInvoice.total, 127041000);
    }
  }
  const finalProfile = { ...profile, freightWeightBasis: "final" };
  const incomplete = [{ ...loads[0], unloadedKg: null }];
  assert.throws(() => prepare({ profile: finalProfile, values: {} }, incomplete, {}), /Lengkapi Timbangan Akhir/);
  const { filled } = prepare({ profile: finalProfile, values: { rows: { a: { unloadedKg: "119500" } } } }, incomplete, {});
  assert.equal(filled[0].unloadedKg, 119500);
});


test("selected unloading weight produces the updated printed total and words", () => {
  const { invoicePrintAmounts } = require("../src/utils/invoicePrintOptions");
  const stored = { ...invoice, subtotal: 201630000, total: 201630000, tax: 0 };
  const chosen = { ...profile, layout: "standard", freightWeightBasis: "final" };
  const loads = [{ unit: "kg", rate: 611, initialKg: 330000, unloadedKg: 333150 }];
  const printAmounts = invoicePrintAmounts(stored, loads, chosen);
  assert.equal(printAmounts.total, 203554650);
  const html = invoiceDetailHtml({ invoice: { ...stored, ...printAmounts }, rows: loads, total: printAmounts.total, profile: chosen });
  assert.match(html, /Dua ratus tiga juta lima ratus lima puluh empat ribu enam ratus lima puluh rupiah/i);
});

test("manual Partai prints on both copies without affecting the weight used for freight", () => {
  const stored = { ...invoice, plannedQuantity: 360000, billableQuantity: 360000, subtotal: 219960000, total: 219960000 };
  const loads = [{ key: "trip", unit: "kg", rate: 611, initialKg: 360000, unloadedKg: 363640 }];
  for (const layout of ["standard", "estate"]) {
    const settings = { ...profile, layout };
    const { saved } = prepare({ profile: settings, values: { partaiKg: "1.000.000" } }, loads, {});
    assert.equal(saved.partaiKg, 1000000);
    const html = invoiceDetailSheet({ invoice: stored, rows: loads, total: stored.total, profile: settings, partaiOverrideKg: saved.partaiKg });
    assert.equal((html.match(/<dt>Partai<\/dt><dd>1\.000\.000 KG/g) || []).length, 2);
    assert.match(html.replace(/\u00a0/g, " "), /360\.000 Kg × Rp 611 = Rp 219\.960\.000/);
  }
  assert.equal(prepare({ profile, values: { partaiKg: "360.000,5" } }, loads, {}).saved.partaiKg, 360000.5);
  assert.equal(prepare({ profile, values: { partaiKg: "" } }, loads, {}).saved.partaiKg, undefined);
  assert.throws(() => prepare({ profile, values: { partaiKg: "-360000" } }, loads, {}), /Isi Partai/);
});
