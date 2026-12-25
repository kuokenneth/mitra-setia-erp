ALTER TABLE "PurchaseRequest"
  ADD COLUMN "buyerId" TEXT,
  ADD COLUMN "buyerName" TEXT,
  ADD COLUMN "claimedAt" TIMESTAMP(3),
  ADD COLUMN "orderedAt" TIMESTAMP(3),
  ADD COLUMN "claimReminderAt" TIMESTAMP(3),
  ADD COLUMN "claimVersion" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "PurchaseRequest_claimedAt_idx" ON "PurchaseRequest"("claimedAt");
