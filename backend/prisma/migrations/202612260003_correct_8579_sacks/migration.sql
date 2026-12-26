-- Correct the dispatched package count only. Weighbridge readings and invoice amounts stay unchanged.
WITH matches AS (
  SELECT t.id AS trip_id, a.id AS allocation_id, t."sackCount" AS trip_sacks,
         CASE WHEN a.id IS NULL THEN t."sackCount" ELSE a."sackCount" END AS sent,
         (SELECT count(*) FROM "TripOrderAllocation" x WHERE x."tripId" = t.id) AS allocations,
         count(*) OVER () AS candidates
  FROM "Invoice" i
  JOIN "Order" o ON o.id = i."orderId"
  JOIN "Trip" t ON (i."manualData"->'orderTripIds') ? t.id
  JOIN "Truck" v ON v.id = t."truckId"
  LEFT JOIN "TripOrderAllocation" a ON a."tripId" = t.id AND a."orderId" = o.id
  WHERE i.number = 'INV-2026-26/12-0002' AND i.status = 'DRAFT'
    AND o."orderNo" = 'ORD-2026-04/12-0001'
    AND (a.id IS NOT NULL OR t."orderId" = o.id)
    AND upper(regexp_replace(coalesce(v."plateNumber", t."plateNumberSnap"), '[^a-zA-Z0-9]', '', 'g')) = 'BK8579EI'
    AND (coalesce(a."destinationCompletedAt", t."arrivedAt", t."completedAt") + interval '7 hours')::date = date '2026-12-18'
), target AS (
  SELECT * FROM matches WHERE candidates = 1 AND sent = 40
    AND (allocation_id IS NOT NULL OR allocations = 0)
), corrected AS (
  UPDATE "TripOrderAllocation" a SET "sackCount" = 400, "updatedAt" = now()
  FROM target WHERE a.id = target.allocation_id AND a."sackCount" = 40
  RETURNING a."tripId"
)
UPDATE "Trip" t SET "sackCount" = 400, "updatedAt" = now()
FROM target WHERE t.id = target.trip_id AND target.allocations <= 1
  AND t."sackCount" = 40
  AND (target.allocation_id IS NULL OR t.id IN (SELECT "tripId" FROM corrected));
