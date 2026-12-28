-- Attach the two existing issues only if one open job predates both issues.
WITH target AS (
  SELECT m.id, m."toTruckId", m."createdAt", i.sku
  FROM "StockMovement" m
  JOIN "Truck" t ON t.id = m."toTruckId"
  JOIN "Item" i ON i.id = m."itemId"
  JOIN "StockMovementBatchAllocation" a ON a."movementId" = m.id AND a.qty = m.qty
  JOIN "InventoryBatch" b ON b.id = a."batchId" AND b."itemId" = i.id
  JOIN "GoodsReceiptItem" gi ON gi.id = b."goodsReceiptItemId" AND gi."returnedQty" = 0
  JOIN "GoodsReceipt" gr ON gr.id = gi."receiptId"
  JOIN "PurchaseOrder" po ON po.id = gr."purchaseOrderId"
  JOIN "PurchaseRequest" pr ON pr.id = po."requestId" AND pr."truckId" = t.id
  WHERE gr.number = 'GR-2026-29/12-0002' AND po.number = 'PO-2026-29/12-0001'
    AND gr."deliveryNote" = 'ALNG/28/12/2026/001'
    AND pr.purpose = 'TRUCK' AND t."plateNumber" ~* '^BK[[:space:]]*9813[[:space:]]*[A-Z]*$'
    AND m.type = 'OUT' AND m."stockUnitId" IS NULL AND m."maintenanceId" IS NULL
    AND ((i.sku = 'BAUT_12_1INCH' AND m.qty = 40 AND m."totalCost" = 22000)
      OR (i.sku = 'KEP_SAMURAI_SAYAP' AND m.qty = 30 AND m."totalCost" = 90000))
), eligible AS (
  SELECT j."truckId", min(j.id) AS job
  FROM "TruckMaintenance" j JOIN target x ON x."toTruckId" = j."truckId"
  WHERE j.status = 'OPEN'
  GROUP BY j."truckId"
  HAVING count(*) = 2 AND count(DISTINCT x.sku) = 2
    AND max(j."createdAt") <= min(x."createdAt")
)
UPDATE "StockMovement" m SET "maintenanceId" = e.job
FROM target x JOIN eligible e ON e."truckId" = x."toTruckId"
WHERE m.id = x.id AND m."maintenanceId" IS NULL;
