const { ExpenseCategory } = require("@prisma/client");

const separate = new Set(["EMPLOYEE_RECEIVABLE", "FINANCE_DEBT_PAYMENT"]);

function validBreakdown(parts, category, amount) {
  if (!Array.isArray(parts) || parts.length < 2 || parts[0]?.category !== category) return false;
  const seen = new Set();
  let sum = 0;
  for (const part of parts) {
    if (typeof part?.category !== "string" || !Object.hasOwn(ExpenseCategory, part.category) ||
        separate.has(part.category) || seen.has(part.category) ||
        !Number.isSafeInteger(part.amount) || part.amount <= 0) return false;
    seen.add(part.category);
    sum += part.amount;
  }
  return sum === amount && sum <= 2147483647;
}

// Older records can have unrelated JSON in components. Never count both the parent and its parts.
function expenseLines(expense) {
  if (!validBreakdown(expense.components, expense.category, expense.amount)) return [expense];
  return expense.components.map(({ category, amount }) => ({ ...expense, category, amount, components: null }));
}

module.exports = { validBreakdown, expenseLines };
