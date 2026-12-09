ALTER TABLE "User"
  ADD COLUMN "canViewFleetProfitability" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "canViewPriceAnalytics" BOOLEAN NOT NULL DEFAULT true;
