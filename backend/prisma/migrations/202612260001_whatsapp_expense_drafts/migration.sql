CREATE TABLE "WhatsappExpenseDraft" (
  "id" TEXT PRIMARY KEY, "messageId" TEXT UNIQUE, "channel" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN', "version" INTEGER NOT NULL DEFAULT 0,
  "sources" JSONB NOT NULL, "form" JSONB NOT NULL,
  "expenseIds" TEXT[] DEFAULT ARRAY[]::TEXT[], "reviewedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "WhatsappExpenseDraft_status_createdAt_idx" ON "WhatsappExpenseDraft"("status","createdAt");
CREATE TABLE "WhatsappPaymentKey" ("key" TEXT PRIMARY KEY, "draftId" TEXT NOT NULL);
