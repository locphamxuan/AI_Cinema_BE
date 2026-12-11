/*
  Warnings:

  - You are about to drop the column `svod_share_percent` on the `contracts` table. All the data in the column will be lost.
  - You are about to drop the column `tvod_share_percent` on the `contracts` table. All the data in the column will be lost.
  - You are about to drop the column `default_svod_share_percent` on the `platform_settings` table. All the data in the column will be lost.
  - You are about to drop the column `default_tvod_share_percent` on the `platform_settings` table. All the data in the column will be lost.
  - You are about to drop the column `max_svod_share_percent` on the `platform_settings` table. All the data in the column will be lost.
  - You are about to drop the column `max_tvod_share_percent` on the `platform_settings` table. All the data in the column will be lost.
  - You are about to drop the column `statement_id` on the `studio_payments` table. All the data in the column will be lost.
  - You are about to drop the `revenue_allocations` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `settlement_periods` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `statement_adjustments` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `statement_disputes` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `statement_lines` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `studio_statements` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "revenue_allocations" DROP CONSTRAINT "revenue_allocations_movie_id_fkey";

-- DropForeignKey
ALTER TABLE "settlement_periods" DROP CONSTRAINT "settlement_periods_finalized_by_id_fkey";

-- DropForeignKey
ALTER TABLE "statement_adjustments" DROP CONSTRAINT "statement_adjustments_created_by_id_fkey";

-- DropForeignKey
ALTER TABLE "statement_adjustments" DROP CONSTRAINT "statement_adjustments_source_statement_id_fkey";

-- DropForeignKey
ALTER TABLE "statement_adjustments" DROP CONSTRAINT "statement_adjustments_statement_id_fkey";

-- DropForeignKey
ALTER TABLE "statement_disputes" DROP CONSTRAINT "statement_disputes_raised_by_id_fkey";

-- DropForeignKey
ALTER TABLE "statement_disputes" DROP CONSTRAINT "statement_disputes_resolved_by_id_fkey";

-- DropForeignKey
ALTER TABLE "statement_disputes" DROP CONSTRAINT "statement_disputes_statement_id_fkey";

-- DropForeignKey
ALTER TABLE "statement_lines" DROP CONSTRAINT "statement_lines_contract_id_fkey";

-- DropForeignKey
ALTER TABLE "statement_lines" DROP CONSTRAINT "statement_lines_episode_id_fkey";

-- DropForeignKey
ALTER TABLE "statement_lines" DROP CONSTRAINT "statement_lines_movie_id_fkey";

-- DropForeignKey
ALTER TABLE "statement_lines" DROP CONSTRAINT "statement_lines_statement_id_fkey";

-- DropForeignKey
ALTER TABLE "studio_payments" DROP CONSTRAINT "studio_payments_statement_id_fkey";

-- DropForeignKey
ALTER TABLE "studio_statements" DROP CONSTRAINT "studio_statements_acknowledged_by_id_fkey";

-- DropForeignKey
ALTER TABLE "studio_statements" DROP CONSTRAINT "studio_statements_period_fkey";

-- DropForeignKey
ALTER TABLE "studio_statements" DROP CONSTRAINT "studio_statements_studio_id_fkey";

-- DropIndex
DROP INDEX "studio_payments_statement_id_idx";

-- AlterTable
ALTER TABLE "contracts" DROP COLUMN "svod_share_percent";
-- Hand-written: keep the percent each signed round agreed on episode unlocks as its commission.
ALTER TABLE "contracts" RENAME COLUMN "tvod_share_percent" TO "commission_percent";

-- AlterTable
ALTER TABLE "platform_settings" ADD COLUMN     "contract_signature_storage_key" VARCHAR(255),
ADD COLUMN     "contract_signature_updated_at" TIMESTAMPTZ(6),
ADD COLUMN     "default_commission_percent" SMALLINT NOT NULL DEFAULT 20;
-- Hand-written: the default episode-unlock share becomes the default commission.
UPDATE "platform_settings" SET "default_commission_percent" = "default_tvod_share_percent";
ALTER TABLE "platform_settings" DROP COLUMN "default_svod_share_percent",
DROP COLUMN "default_tvod_share_percent",
DROP COLUMN "max_svod_share_percent",
DROP COLUMN "max_tvod_share_percent";

-- AlterTable
-- Hand-written: payments of the dropped monthly statements have nothing left to settle.
DELETE FROM "studio_payments" WHERE "contract_id" IS NULL;
ALTER TABLE "studio_payments" DROP COLUMN "statement_id",
ADD COLUMN     "movie_id" UUID;

-- DropTable
DROP TABLE "revenue_allocations";

-- DropTable
DROP TABLE "settlement_periods";

-- DropTable
DROP TABLE "statement_adjustments";

-- DropTable
DROP TABLE "statement_disputes";

-- DropTable
DROP TABLE "statement_lines";

-- DropTable
DROP TABLE "studio_statements";

-- DropEnum
DROP TYPE "AdjustmentKind";

-- DropEnum
DROP TYPE "DisputeStatus";

-- DropEnum
DROP TYPE "RevenueSource";

-- DropEnum
DROP TYPE "SettlementPeriodStatus";

-- DropEnum
DROP TYPE "StatementStatus";

-- CreateIndex
CREATE INDEX "studio_payments_movie_id_studio_id_idx" ON "studio_payments"("movie_id", "studio_id");

-- AddForeignKey
ALTER TABLE "studio_payments" ADD CONSTRAINT "studio_payments_movie_id_fkey" FOREIGN KEY ("movie_id") REFERENCES "movies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written: a studio payment settles exactly one thing, a contract's fixed fee or a film's commission.
ALTER TABLE "studio_payments" ADD CONSTRAINT "studio_payments_one_target" CHECK (num_nonnulls("contract_id", "movie_id") = 1);

-- Hand-written: AI Cinema's contract signature moves from the newest Admin profile to the platform settings.
UPDATE "platform_settings" p SET "contract_signature_storage_key" = u."signature_storage_key", "contract_signature_updated_at" = u."signature_updated_at"
FROM (
  SELECT "signature_storage_key", "signature_updated_at" FROM "users"
  WHERE "role" = 'ADMIN' AND "is_active" AND "signature_storage_key" IS NOT NULL
  ORDER BY "signature_updated_at" DESC NULLS LAST LIMIT 1
) u
WHERE p."id" = 'default' AND p."contract_signature_storage_key" IS NULL;
UPDATE "users" SET "signature_storage_key" = NULL, "signature_updated_at" = NULL WHERE "role" = 'ADMIN';
