export function printEmployeeReceivables(rows, { detail, query, money, date }) {
  const popup = window.open("", "_blank");
  if (!popup) throw new Error("Popup diblokir browser. Izinkan popup untuk mencetak piutang karyawan.");
  try {
    const doc = popup.document;
    const title = detail ? "RINCIAN PIUTANG KARYAWAN" : "LAPORAN PIUTANG KARYAWAN";
    doc.title = title;
    doc.documentElement.lang = "id";

    function append(parent, tag, value) {
      const element = doc.createElement(tag);
      if (value != null) element.textContent = value;
      parent.append(element);
      return element;
    }

    function table(headers, values) {
      const table = append(doc.body, "table");
      const heading = append(append(table, "thead"), "tr");
      headers.forEach(label => append(heading, "th", label));
      const body = append(table, "tbody");
      for (const row of values) {
        const line = append(body, "tr");
        row.forEach(value => append(line, "td", value));
      }
      return table;
    }

    append(doc.head, "style", `
      @page { size: A4; margin: 14mm; }
      body { font: 12px Arial, sans-serif; color: #17251e; }
      h1 { font-size: 21px; margin: 4px 0; }
      h2 { font-size: 15px; margin-top: 24px; }
      header { border-bottom: 2px solid #0d7c3d; padding-bottom: 10px; }
      header b { color: #0d7c3d; }
      table { width: 100%; border-collapse: collapse; margin: 12px 0; }
      th, td { border: 1px solid #ccd8d1; padding: 7px; text-align: left; overflow-wrap: anywhere; }
      th { background: #eaf4ee; }
      tr { break-inside: avoid; }
      button { margin-bottom: 12px; padding: 7px 12px; }
      @media print { button { display: none; } }
    `);
    const button = append(doc.body, "button", "Cetak dokumen");
    button.type = "button";
    button.addEventListener("click", () => popup.print());
    const header = append(doc.body, "header");
    append(header, "b", "MITRA SETIA ERP");
    append(header, "h1", title);
    const employeeName = employee => employee.name || employee.email || "Tanpa nama";
    const balanceLabels = ["Total Piutang", "Sudah Dibayar", "Sisa Piutang"];
    const balances = row => [money(row.total), money(row.paid), money(row.balance)];

    if (detail) {
      append(header, "p", employeeName(detail.employee));
      table(balanceLabels, [balances(detail)]);
      append(doc.body, "h2", "Riwayat piutang");
      table(["Tanggal", "Keterangan", "Nominal"], detail.expenses.map(expense => [
        date(expense.expenseDate), [expense.reason, expense.notes].filter(Boolean).join(" · ") || "—", money(expense.amount),
      ]));
      append(doc.body, "h2", "Riwayat pembayaran");
      if (detail.payments.length) {
        table(["Tanggal", "Nomor / Referensi", "Nominal"], detail.payments.map(payment => [
          date(payment.receivedAt), [payment.number, payment.reference, payment.notes].filter(Boolean).join(" · ") || "—", money(payment.amount),
        ]));
      } else {
        append(doc.body, "p", "Belum ada pembayaran.");
      }
    } else {
      append(header, "p", query ? `Pencarian: ${query}` : "Saldo piutang per karyawan");
      const totals = rows.reduce((sum, row) => ({
        total: sum.total + Number(row.total || 0),
        paid: sum.paid + Number(row.paid || 0),
        balance: sum.balance + Number(row.balance || 0),
      }), { total: 0, paid: 0, balance: 0 });
      const listing = table(["No", "Karyawan / Orang", "Transaksi", ...balanceLabels], rows.map((row, index) =>
        [index + 1, employeeName(row.employee), row.expenses.length, ...balances(row)]));
      const footer = append(append(listing, "tfoot"), "tr");
      append(footer, "th", "Total").colSpan = 3;
      balances(totals).forEach(value => append(footer, "th", value));
    }
    popup.focus();
    popup.requestAnimationFrame(() => popup.print());
  } catch (error) {
    popup.close();
    throw error;
  }
}
