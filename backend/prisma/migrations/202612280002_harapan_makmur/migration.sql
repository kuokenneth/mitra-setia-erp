-- Move only the unbilled two-line receipt. Never rename a supplier or move sibling receipts.
WITH suppliers AS (
  SELECT id, name, count(*) OVER () AS matches
  FROM "Supplier"
  WHERE upper(regexp_replace(trim(name), '[[:space:]]+', ' ', 'g')) = 'HARAPAN MAKMUR'
), moved AS (
  UPDATE "PurchaseOrder" po
  SET "supplierId" = dest.id, "updatedAt" = now()
  FROM "GoodsReceipt" gr, "Supplier" src, suppliers dest
  WHERE po.number = 'PO-2026-15/12-0002' AND gr."purchaseOrderId" = po.id
    AND gr.number = 'GR-2026-15/12-0003' AND dest.matches = 1
    AND src.id = po."supplierId" AND upper(trim(src.name)) = 'ASIA JAYA'
    AND NOT EXISTS (SELECT FROM "GoodsReceipt" WHERE "purchaseOrderId" = po.id AND id <> gr.id)
    AND NOT EXISTS (SELECT FROM "PurchasePayment" WHERE "purchaseOrderId" = po.id)
    AND NOT EXISTS (SELECT FROM "SupplierBillReceipt" WHERE "receiptId" = gr.id)
    AND NOT EXISTS (SELECT FROM "SupplierBillItem" bi JOIN "GoodsReceiptItem" gi
      ON gi.id = bi."receiptItemId" WHERE gi."receiptId" = gr.id)
    AND (SELECT count(*) FROM "PurchaseOrderItem" WHERE "purchaseOrderId" = po.id) = 2
    AND (SELECT count(*) FROM "GoodsReceiptItem" WHERE "receiptId" = gr.id) = 2
    AND (SELECT count(DISTINCT i.sku)
         FROM "GoodsReceiptItem" gi JOIN "PurchaseOrderItem" pi ON pi.id = gi."purchaseOrderItemId"
         JOIN "Item" i ON i.id = pi."itemId"
         WHERE gi."receiptId" = gr.id AND pi."purchaseOrderId" = po.id
           AND gi.qty = 1 AND gi."returnedQty" = 0 AND pi.qty = 1
           AND (i.sku, coalesce(gi."originalUnitPrice", pi."unitPrice")) IN
             (('SEAL_KUR_AS_TI', 200000), ('NEP-SELANG', 55000))) = 2
  RETURNING gr.id AS receipt_id, dest.id, dest.name
)
UPDATE "BossPurchaseReceipt" b
SET payload = b.payload || jsonb_build_object('supplierId', moved.id, 'supplierName', moved.name)
FROM moved WHERE b."receiptId" = moved.receipt_id;
