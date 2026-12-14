// Match the fields and plate variants used by expenseFilterWhere for exports and approvals.
export function filterExpenses(rows, search) {
  const q = search.trim().toLowerCase();
  if (!q) return rows;
  const variants = new Set([q]);
  const plate = q.match(/^([a-z]{1,2})\s*(\d{1,4})\s*([a-z]{0,3})$/);
  if (plate) {
    const [, prefix, digits, suffix] = plate;
    for (const gap of ["", " "]) {
      variants.add(prefix + gap + digits + suffix);
      if (suffix) variants.add(prefix + gap + digits + " " + suffix);
    }
  }
  const matchesPlate = value => {
    if (!value) return false;
    const text = value.toLowerCase();
    for (const variant of variants) if (text.includes(variant)) return true;
    return false;
  };
  return rows.filter(row =>
    [row.reason, row.truck?.plateNumber, row.trip?.truck?.plateNumber,
      row.trip?.plateNumberSnap, row.financeDebt?.truck?.plateNumber].some(matchesPlate)
    || [row.clientName, row.bankName, row.accountName, row.accountNumber,
      row.employee?.name, row.employeeParty?.name].some(value => value?.toLowerCase().includes(q))
  );
}
