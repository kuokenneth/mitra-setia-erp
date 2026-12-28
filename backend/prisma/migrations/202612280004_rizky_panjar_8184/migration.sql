-- Only move a unique paid, truck-only expense to a unique registered plate.
WITH target AS (
  SELECT id, "plateNumber", count(*) OVER () AS matches
  FROM "Truck"
  WHERE upper(trim("plateNumber")) ~ '^BK *8184 *[A-Z]{1,3}$'
), candidate AS (
  SELECT e.id, count(*) OVER () AS matches
  FROM "Expense" e JOIN "Truck" t ON t.id = e."truckId"
  WHERE upper(replace(t."plateNumber", ' ', '')) = 'BK8799FM'
    AND e.reason = 'Rizky Saputra, panjar borongan BK8799FM'
    AND e.amount = 2500000 AND e.currency = 'IDR'
    AND e.category = 'TRIP_ALLOWANCE' AND e.status = 'PAID'
    AND e."paymentMethod" = 'BANK_TRANSFER' AND upper(trim(e."bankName")) = 'BRI'
    AND lower(trim(e."accountName")) = 'rizky saputra'
    AND e."tripId" IS NULL
)
UPDATE "Expense" e
SET "truckId" = t.id,
    reason = 'Rizky Saputra, panjar borongan ' || upper(replace(t."plateNumber", ' ', ''))
FROM candidate c, target t
WHERE e.id = c.id AND c.matches = 1 AND t.matches = 1
  AND e.status = 'PAID' AND e.reason = 'Rizky Saputra, panjar borongan BK8799FM';
