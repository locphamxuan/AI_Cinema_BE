-- The ceiling rule was removed on 2026-12-01: a counter above the budget raises the budget when signed.
ALTER TABLE "contracts" DROP CONSTRAINT IF EXISTS "contracts_ceiling_check";
