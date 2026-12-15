ALTER TABLE "SalonExpense"
    ADD COLUMN "vatDeductionRate" DECIMAL(5, 2),
    ADD CONSTRAINT "SalonExpense_vatDeductionRate_check"
        CHECK ("vatDeductionRate" BETWEEN 0 AND 100);
