ALTER TABLE "Expense" ADD COLUMN "components" JSONB;
ALTER TABLE "Trip" ADD COLUMN "payKind" TEXT, ADD COLUMN "contractAmount" INTEGER, ADD COLUMN "salaryExpenseId" TEXT REFERENCES "Expense"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Trip_salaryExpenseId_idx" ON "Trip"("salaryExpenseId");
