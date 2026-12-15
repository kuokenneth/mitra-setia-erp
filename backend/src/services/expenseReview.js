const { esc, money, date, documentHtml } = require("../utils/printDocument");

function componentText(c) {
  const trip =
    c.pair?.map((t) => [t.number, date(t.date), t.route, t.driver].join(" · ")).join(" + ") ||
    (c.number ? c.number + " " + c.route : "");
  return [c.label, money(c.amount), trip, c.cut ? "Potongan piutang " + money(c.cut) : ""]
    .filter(Boolean)
    .join(" · ");
}

function reviewHtml(items, period, review, labels) {
  const totals = { paid: 0, pending: 0 };
  const rows = items
    .map((x) => {
      if (["PAID", "APPROVED"].includes(x.status)) totals.paid += x.amount;
      if (x.status === "SUBMITTED") totals.pending += x.amount;
      const truck = x.trip?.truck || x.truck;
      const info = [
        truck?.plateNumber,
        x.trip?.driverNameSnap || x.trip?.driverUser?.name || truck?.driverUser?.name,
        x.trip?.tripNo,
      ]
        .filter(Boolean)
        .join(" · ");
      return (
        "<tr><td>" +
        date(x.expenseDate) +
        "</td><td>" +
        esc(x.reason) +
        "<br>" +
        esc(labels.category[x.category] || x.category) +
        (x.components || []).map((c) => "<br>" + esc(componentText(c))).join("") +
        "</td><td>" +
        esc(info || "Umum") +
        "</td><td>" +
        esc([labels.method[x.paymentMethod], x.bankName, x.accountName].filter(Boolean).join(" · ")) +
        "</td><td>" +
        esc(labels.status[x.status] || x.status) +
        '</td><td class="right">' +
        money(x.amount) +
        "</td></tr>"
      );
    })
    .join("");
  const kinds = { OUT: "Pergi ½", BACK: "Pulang ½", CONTRACT: "Borongan" };
  const trips = review?.trips
    .filter((t) => new Date(t.date) >= period.gte && new Date(t.date) < period.lt)
    .map((t) => {
      const remaining = t.agreement ? money(t.agreement - (t.paid || 0)) : "Belum diisi";
      return (
        "<tr><td>" +
        date(t.date) +
        "</td><td>" +
        esc(t.number) +
        "</td><td>" +
        esc(t.route) +
        "</td><td>" +
        esc(t.driver) +
        "</td><td>" +
        esc(kinds[t.kind] || "Belum ditandai") +
        "</td><td>" +
        (t.kind === "CONTRACT" ? "Sisa " + remaining : t.claimed ? "Terkait gaji" : "—") +
        "</td></tr>"
      );
    })
    .join("");
  return documentHtml({
    title: review ? "CEK PENGELUARAN PER MOBIL" : "PENGELUARAN HARIAN",
    subtitle: review ? review.truck.plateNumber + " · " + period.month : date(period.gte),
    landscape: true,
    meta: items.length + " transaksi",
    body:
      '<div class="summary"><div class="box">Kas keluar<b>' +
      money(totals.paid) +
      '</b></div><div class="box">Diajukan, belum dibayar<b>' +
      money(totals.pending) +
      "</b></div></div>" +
      (review
        ? "<h3>Perjalanan · Saldo borongan terkini</h3><table><thead><tr><th>Tanggal</th><th>Trip</th><th>Rute</th><th>Sopir</th><th>Jenis</th><th>Status</th></tr></thead><tbody>" +
          trips +
          "</tbody></table><h3>Pengeluaran langsung dan melalui trip</h3>"
        : "") +
      "<table><thead><tr><th>Tanggal</th><th>Keterangan dan rincian</th><th>Mobil / Sopir</th><th>Pembayaran</th><th>Status</th><th>Nominal</th></tr></thead><tbody>" +
      rows +
      '</tbody></table><div class="signatures"><div>Dibuat oleh</div><div>Diperiksa oleh</div><div>Disetujui oleh</div></div>',
  });
}
module.exports = { reviewHtml };
