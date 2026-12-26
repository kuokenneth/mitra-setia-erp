-- Reprice only unpaid, editable fertilizer drafts. Keep actual weights and physical loss on the loads.
WITH drafts AS (
  SELECT i.*, coalesce(i."manualData", '{}'::jsonb) AS meta,
         round(i."plannedQuantity"::numeric * coalesce(i."ratePerKg", 0))::integer AS gross
  FROM "Invoice" i
  WHERE i.status = 'DRAFT' AND i."plannedQuantity" > 0
    AND (i."ratePerKg" > 0 OR i.subtotal = 0)
    AND coalesce(i."materialSubtotal", 0) = 0
    AND NOT EXISTS (SELECT 1 FROM "ReceivablePayment" p WHERE p."invoiceId" = i.id)
    AND (
      (i."sourceType" = 'ORDER' AND EXISTS (
        SELECT 1 FROM "Order" o WHERE o.id = i."orderId" AND o."cargoCategory" = 'FERTILIZER'
      )) OR
      (i."sourceType" = 'SINGLE_TRIP_GROUP' AND (
        SELECT bool_and(t."cargoCategorySnap" IS NOT DISTINCT FROM 'FERTILIZER'
                        AND l."plannedWeightKg" IS NOT NULL AND l."ratePerKg" = coalesce(i."ratePerKg", 0))
        FROM "SingleTripInvoiceLine" l JOIN "Trip" t ON t.id = l."tripId" WHERE l."invoiceId" = i.id
      ))
    )
), amounts AS (
  SELECT d.*,
    coalesce(round(gross * (meta->>'taxRate')::numeric / 100)::integer, tax) AS new_tax,
    coalesce(round(gross * (meta->>'pph23Rate')::numeric / 100)::integer, discount) AS new_discount
  FROM drafts d
), corrected AS (
  UPDATE "Invoice" i SET "billableQuantity" = a."plannedQuantity", "cargoLossAmount" = 0, "cargoLossQuantity" = 0,
    subtotal = a.gross, "contractSubtotal" = a.gross, tax = a.new_tax, discount = a.new_discount,
    total = a.gross - a.new_tax, "updatedAt" = now(),
    "manualData" = a.meta || '{"freightWeightBasis":"initial"}'::jsonb ||
      CASE WHEN jsonb_typeof(a.meta->'orderLoads') = 'array' THEN jsonb_build_object('orderLoads', (
        SELECT coalesce(jsonb_agg(CASE WHEN item->>'plannedKg' IS NULL THEN item
          ELSE item || jsonb_build_object('quantityKg',item->'plannedKg') END ORDER BY n), '[]'::jsonb)
        FROM jsonb_array_elements(a.meta->'orderLoads') WITH ORDINALITY AS loads(item,n)
      )) ELSE '{}'::jsonb END
  FROM amounts a WHERE i.id = a.id AND i.status = 'DRAFT' AND i."updatedAt" = a."updatedAt"
  RETURNING i.id, i."sourceType"
), lines AS (
  SELECT l.*, sum(l."plannedWeightKg"::numeric) OVER (PARTITION BY l."invoiceId" ORDER BY l.id) AS running
  FROM "SingleTripInvoiceLine" l JOIN corrected c ON c.id = l."invoiceId" AND c."sourceType" = 'SINGLE_TRIP_GROUP'
)
UPDATE "SingleTripInvoiceLine" l SET "billableWeightKg" = s."plannedWeightKg",
  amount = round(s.running * s."ratePerKg") - round((s.running - s."plannedWeightKg"::numeric) * s."ratePerKg")
FROM lines s WHERE s.id = l.id;
