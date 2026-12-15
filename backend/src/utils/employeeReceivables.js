function summarizeEmployeeReceivables(expenses, payments) {
  const groups = new Map();
  for (const expense of expenses) {
    const employee = expense.employee
      ? { ...expense.employee, kind: "USER" }
      : expense.employeeParty ? { ...expense.employeeParty, email: null, kind: "PARTY" } : null;
    if (!employee) continue;
    const key = `${employee.kind}:${employee.id}`;
    const group = groups.get(key) || { employee, total: 0, paid: 0, balance: 0, expenses: [], payments: [] };
    group.total += Number(expense.amount || 0);
    group.expenses.push(expense);
    groups.set(key, group);
  }
  for (const payment of payments) {
    const key = payment.employeeId ? `USER:${payment.employeeId}` : payment.employeePartyId ? `PARTY:${payment.employeePartyId}` : "";
    const group = groups.get(key);
    if (!group) continue;
    group.paid += Number(payment.amount || 0);
    group.payments.push(payment);
  }
  return [...groups.values()]
    .map(group => ({ ...group, balance: Math.max(0, group.total - group.paid) }))
    .sort((a, b) => Number(a.balance === 0) - Number(b.balance === 0) || (a.employee?.name || a.employee?.email || "").localeCompare(b.employee?.name || b.employee?.email || "", "id"));
}

module.exports = { summarizeEmployeeReceivables };
