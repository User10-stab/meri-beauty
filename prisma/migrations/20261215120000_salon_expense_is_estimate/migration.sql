-- « Exact » / « Estimé » flag on salon charges.
ALTER TABLE "SalonExpense" ADD COLUMN "isEstimate" BOOLEAN NOT NULL DEFAULT false;

-- Charges entered before this flag existed were mostly rough figures:
-- mark them « Estimé »; the owner switches the real ones to « Exact ».
UPDATE "SalonExpense" SET "isEstimate" = true;
