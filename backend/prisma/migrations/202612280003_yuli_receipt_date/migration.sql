-- Preserve the local time of receipt and existing document numbers.
UPDATE "GoodsReceipt" AS gr
SET "receivedAt" = gr."receivedAt" - INTERVAL '5 days'
FROM "PurchaseOrder" AS po
JOIN "Supplier" AS s ON s.id = po."supplierId"
WHERE gr."purchaseOrderId" = po.id
  AND gr.number = 'GR-2026-28/12-0005'
  AND po.number = 'PO-2026-28/12-0008'
  AND upper(trim(s.name)) = 'PERBENGKELAN YULI'
  AND trim(gr."deliveryNote") = 'YULI/23/12/2026/003'
  AND (gr."receivedAt" + INTERVAL '7 hours')::date = DATE '2026-12-28';
