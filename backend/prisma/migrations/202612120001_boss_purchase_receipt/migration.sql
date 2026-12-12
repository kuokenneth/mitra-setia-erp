CREATE TABLE "BossPurchaseReceipt" (
    "id" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "receiptId" TEXT,
    "rejectedAt" TIMESTAMP(3),
    "reviewedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BossPurchaseReceipt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BossPurchaseReceipt_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BossPurchaseReceipt_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "BossPurchaseReceipt_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "GoodsReceipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "BossPurchaseReceipt_receiptId_key" ON "BossPurchaseReceipt"("receiptId");
CREATE INDEX "BossPurchaseReceipt_createdById_createdAt_idx" ON "BossPurchaseReceipt"("createdById", "createdAt");
CREATE INDEX "BossPurchaseReceipt_pending_idx" ON "BossPurchaseReceipt"("createdAt") WHERE "receiptId" IS NULL AND "rejectedAt" IS NULL;
