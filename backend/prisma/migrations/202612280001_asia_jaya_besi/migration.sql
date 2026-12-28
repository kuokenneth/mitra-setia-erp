-- ASIA JAYA AJ/21/12/2026/002. Reclassify only this receipt, never rename SEMEN.
DO $fix$
DECLARE
  r record;
  iron "Item"%ROWTYPE;
  outgoing text;
  usage_note text := 'Pemakaian operasional umum · PO-2026-22/12-0002 · GR-2026-22/12-0002';
  expense_id text;
  inventory_id text;
  journal_id text := 'jrn-aj-211226-002-besi';
  used float8;
BEGIN
  SELECT g.id gr, g."receivedAt" dt, g."locationId" loc, l.id line, p.id poi, q.id pri,
         q."requestId" pr, b.id batch, b."remainingQty" remaining, i.id old_item,
         m.id incoming, m."createdById" actor, h.id history
  INTO r
  FROM "GoodsReceipt" g
  JOIN "BossPurchaseReceipt" h ON h."receiptId" = g.id
  JOIN "PurchaseOrder" o ON o.id = g."purchaseOrderId"
  JOIN "Supplier" s ON s.id = o."supplierId"
  JOIN "GoodsReceiptItem" l ON l."receiptId" = g.id
  JOIN "PurchaseOrderItem" p ON p.id = l."purchaseOrderItemId" AND p."purchaseOrderId" = o.id
  JOIN "PurchaseRequestItem" q ON q.id = p."purchaseRequestItemId" AND q."requestId" = o."requestId"
  JOIN "Item" i ON i.id = p."itemId" AND i.id = q."itemId"
  JOIN "InventoryBatch" b ON b."goodsReceiptItemId" = l.id AND b."itemId" = i.id AND b."locationId" = g."locationId"
  JOIN "StockMovement" m ON m."note" = 'Penerimaan · ' || o.number AND m.type = 'IN'
    AND m."itemId" = i.id AND m."toLocationId" = g."locationId"
  WHERE g.number = 'GR-2026-22/12-0002' AND o.number = 'PO-2026-22/12-0002'
    AND g."deliveryNote" = 'AJ/21/12/2026/002' AND upper(trim(s.name)) = 'ASIA JAYA'
    AND upper(trim(i.name)) = 'SEMEN' AND NOT i."isSerialized"
    AND l.qty = 2 AND l."returnedQty" = 0 AND l.condition = 'GOOD' AND p.qty = 2
    AND b."receivedQty" = 2 AND b."unitPrice" = 70000 AND m.qty = 2 AND m."totalCost" = 140000
    AND jsonb_array_length(h.payload->'items') = 1 AND h.payload#>>'{items,0,itemId}' = i.id
    AND h.payload#>>'{items,0,truckId}' IS NULL
    AND (SELECT count(*) FROM "PurchaseRequestItem" WHERE "requestId" = o."requestId") = 1
    AND (SELECT count(*) FROM "PurchaseOrderItem" WHERE "purchaseRequestItemId" = q.id) = 1
    AND (SELECT count(*) FROM "GoodsReceiptItem" WHERE "purchaseOrderItemId" = p.id) = 1
    AND (SELECT count(*) FROM "StockMovement" WHERE note = m.note AND type = 'IN') = 1
    AND NOT EXISTS (SELECT FROM "SupplierBillItem" WHERE "receiptItemId" = l.id)
    AND NOT EXISTS (SELECT FROM "SupplierBillReceipt" WHERE "receiptId" = g.id)
  FOR UPDATE OF g,h,l,p,q,b,m;
  IF NOT FOUND THEN RETURN; END IF;

  -- Skip ambiguous or incompatible master data before any writes.
  IF (SELECT count(*) FROM "Item" WHERE regexp_replace(upper(name),'[[:space:]_-]','','g') IN ('BESI10X10','BESI10×10')) > 1
     OR EXISTS (SELECT FROM "Item" WHERE regexp_replace(upper(name),'[[:space:]_-]','','g') IN ('BESI10X10','BESI10×10')
       AND ("isSerialized" OR unit IN ('JASA','SAK')))
     OR EXISTS (SELECT FROM "Item" WHERE sku = 'BESI_10X10' AND regexp_replace(upper(name),'[[:space:]_-]','','g') NOT IN ('BESI10X10','BESI10×10'))
    THEN RAISE WARNING 'Periksa master BESI 10X10'; RETURN; END IF;

  SELECT coalesce(sum(qty),0) INTO used FROM "StockMovementBatchAllocation" WHERE "batchId" = r.batch;
  IF r.remaining = 0 AND used = 2 THEN
    -- Already issued manually. Reuse the exact movement and posted journal.
    SELECT m.id INTO outgoing FROM "StockMovementBatchAllocation" a
    JOIN "StockMovement" m ON m.id = a."movementId"
    JOIN "JournalEntry" j ON j."sourceType" = 'INVENTORY_USAGE' AND j."sourceId" = m.id AND j.status = 'POSTED'
    WHERE a."batchId" = r.batch AND a.qty = 2 AND m.qty = 2 AND m.type = 'OUT'
      AND m."itemId" = r.old_item AND m."fromLocationId" = r.loc AND m."totalCost" = 140000
      AND m."toTruckId" IS NULL AND m."maintenanceId" IS NULL AND m."toLocationId" IS NULL
      AND (SELECT count(*) FROM "StockMovementBatchAllocation" WHERE "movementId" = m.id) = 1
    FOR UPDATE OF m,j;
    IF NOT FOUND THEN RETURN; END IF;
  ELSIF r.remaining = 2 AND used = 0 THEN
    SELECT id INTO expense_id FROM "Account" WHERE code = '5001' AND "isActive";
    SELECT id INTO inventory_id FROM "Account" WHERE code = '1201' AND "isActive";
    IF expense_id IS NULL OR inventory_id IS NULL OR NOT EXISTS (
      SELECT FROM "JournalEntry" j JOIN "JournalLine" x ON x."entryId" = j.id
      WHERE j."sourceType" = 'GOODS_RECEIPT' AND j."sourceId" = r.gr AND j.status = 'POSTED'
        AND x."accountId" = inventory_id AND x.debit = 140000
    ) THEN RETURN; END IF;
    UPDATE "InventoryStock" SET qty = qty - 2, "updatedAt" = now()
      WHERE "itemId" = r.old_item AND "locationId" = r.loc AND qty >= 2;
    IF NOT FOUND THEN RETURN; END IF;
  ELSE
    RAISE WARNING 'AJ/21/12/2026/002: periksa pemakaian parsial sebelum koreksi';
    RETURN;
  END IF;

  SELECT * INTO iron FROM "Item"
    WHERE regexp_replace(upper(name),'[[:space:]_-]','','g') IN ('BESI10X10','BESI10×10')
    ORDER BY id LIMIT 1;
  IF NOT FOUND THEN
    INSERT INTO "Item"(id,sku,name,unit) VALUES ('item-aj-besi-10x10','BESI_10X10','BESI 10X10','BATANG')
      RETURNING * INTO iron;
  END IF;
  UPDATE "PurchaseRequest" SET purpose = 'OPERATIONAL', "updatedAt" = now() WHERE id = r.pr;
  UPDATE "PurchaseRequestItem" SET "itemId" = iron.id, notes = 'Operasional umum' WHERE id = r.pri;
  UPDATE "PurchaseOrderItem" SET "itemId" = iron.id WHERE id = r.poi;
  UPDATE "GoodsReceiptItem" SET "purchaseUnit" = iron.unit WHERE id = r.line;
  UPDATE "BossPurchaseReceipt" SET payload = jsonb_set(payload,'{items,0}',
    (payload#>'{items,0}') || jsonb_build_object('itemId',iron.id,'name',iron.name,'sku',iron.sku,
      'unit',iron.unit,'purpose','OPERATIONAL')) WHERE id = r.history;
  UPDATE "InventoryBatch" SET "itemId" = iron.id, "remainingQty" = 0 WHERE id = r.batch;
  UPDATE "StockMovement" SET "itemId" = iron.id WHERE id = r.incoming;
  INSERT INTO "InventoryStock"(id,"itemId","locationId",qty,"updatedAt")
    VALUES ('stock-aj-211226-002-besi',iron.id,r.loc,0,now()) ON CONFLICT ("itemId","locationId") DO NOTHING;

  IF outgoing IS NOT NULL THEN
    UPDATE "StockMovement" SET "itemId" = iron.id, note = usage_note WHERE id = outgoing;
    UPDATE "JournalEntry" SET description = usage_note WHERE "sourceType" = 'INVENTORY_USAGE' AND "sourceId" = outgoing;
  ELSE
    outgoing := 'out-aj-211226-002-besi';
    INSERT INTO "StockMovement"(id,type,"itemId",qty,"unitPrice","totalCost","fromLocationId","createdById",note,"createdAt")
      VALUES(outgoing,'OUT',iron.id,2,70000,140000,r.loc,r.actor,usage_note,r.dt);
    INSERT INTO "StockMovementBatchAllocation"(id,"movementId","batchId",qty) VALUES ('alloc-aj-211226-002-besi',outgoing,r.batch,2);
    INSERT INTO "JournalEntry"(id,number,date,description,"sourceType","sourceId","createdById")
      VALUES(journal_id,'JRN-AJ-211226-002-BESI',r.dt,usage_note,'INVENTORY_USAGE',outgoing,r.actor);
    INSERT INTO "JournalLine"(id,"entryId","accountId",debit,credit) VALUES
      (journal_id||'-dr',journal_id,expense_id,140000,0),(journal_id||'-cr',journal_id,inventory_id,0,140000);
  END IF;
END $fix$;
