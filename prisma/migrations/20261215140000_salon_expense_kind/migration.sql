-- « Exact » / « Estimé » / « Achat de stock » on salon charges, replacing the
-- isEstimate flag (20261215120000, never deployed on its own).
CREATE TYPE "SalonExpenseKind" AS ENUM ('EXACT', 'ESTIMATE', 'STOCK_PURCHASE');

ALTER TABLE "SalonExpense"
  ADD COLUMN "kind" "SalonExpenseKind" NOT NULL DEFAULT 'EXACT',
  ADD COLUMN "supplierName" TEXT;

UPDATE "SalonExpense" SET "kind" = 'ESTIMATE' WHERE "isEstimate" = true;

ALTER TABLE "SalonExpense" DROP COLUMN "isEstimate";
