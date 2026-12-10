ALTER TABLE "StockMovement" ADD COLUMN "repairReceiptProofId" TEXT;
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_repairReceiptProofId_fkey"
  FOREIGN KEY ("repairReceiptProofId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;
