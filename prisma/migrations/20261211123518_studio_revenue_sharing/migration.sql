-- CreateEnum
CREATE TYPE "SettlementPeriodStatus" AS ENUM ('DRAFT', 'FINALIZED');

-- CreateEnum
CREATE TYPE "StatementStatus" AS ENUM ('DRAFT', 'FINALIZED', 'ACKNOWLEDGED', 'DISPUTED');

-- CreateEnum
CREATE TYPE "RevenueSource" AS ENUM ('SVOD', 'TVOD');

-- CreateEnum
CREATE TYPE "AdjustmentKind" AS ENUM ('MANUAL', 'CARRY_OVER', 'SVOD_RECALCULATION');

-- CreateEnum
CREATE TYPE "DisputeStatus" AS ENUM ('OPEN', 'RESOLVED');

-- AlterTable
ALTER TABLE "contracts" ADD COLUMN     "svod_share_percent" SMALLINT,
ADD COLUMN     "tvod_share_percent" SMALLINT;

-- AlterTable
ALTER TABLE "platform_settings" ADD COLUMN     "default_svod_share_percent" SMALLINT NOT NULL DEFAULT 20,
ADD COLUMN     "default_tvod_share_percent" SMALLINT NOT NULL DEFAULT 20,
ADD COLUMN     "max_svod_share_percent" SMALLINT NOT NULL DEFAULT 50,
ADD COLUMN     "max_tvod_share_percent" SMALLINT NOT NULL DEFAULT 50;

-- CreateTable
CREATE TABLE "settlement_periods" (
    "period" VARCHAR(7) NOT NULL,
    "status" "SettlementPeriodStatus" NOT NULL DEFAULT 'DRAFT',
    "calculated_at" TIMESTAMPTZ(6) NOT NULL,
    "finalized_at" TIMESTAMPTZ(6),
    "finalized_by_id" UUID,

    CONSTRAINT "settlement_periods_pkey" PRIMARY KEY ("period")
);

-- CreateTable
CREATE TABLE "studio_statements" (
    "id" UUID NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "studio_id" UUID NOT NULL,
    "number" VARCHAR(32) NOT NULL,
    "status" "StatementStatus" NOT NULL DEFAULT 'DRAFT',
    "svod_share_vnd" BIGINT NOT NULL DEFAULT 0,
    "tvod_share_vnd" BIGINT NOT NULL DEFAULT 0,
    "adjustment_vnd" BIGINT NOT NULL DEFAULT 0,
    "total_due_vnd" BIGINT NOT NULL DEFAULT 0,
    "paid_vnd" BIGINT NOT NULL DEFAULT 0,
    "finalized_at" TIMESTAMPTZ(6),
    "acknowledge_by" TIMESTAMPTZ(6),
    "acknowledged_at" TIMESTAMPTZ(6),
    "acknowledged_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "studio_statements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "statement_lines" (
    "id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "movie_id" UUID NOT NULL,
    "episode_id" UUID,
    "source" "RevenueSource" NOT NULL,
    "gross_vnd" BIGINT NOT NULL,
    "refund_vnd" BIGINT NOT NULL DEFAULT 0,
    "net_vnd" BIGINT NOT NULL,
    "share_percent" SMALLINT NOT NULL,
    "studio_share_vnd" BIGINT NOT NULL,
    "unlock_count" INTEGER,
    "watch_seconds" BIGINT,
    "total_watch_seconds" BIGINT,
    "movie_share_vnd" BIGINT,

    CONSTRAINT "statement_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "statement_adjustments" (
    "id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "kind" "AdjustmentKind" NOT NULL,
    "amount_vnd" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "source_statement_id" UUID,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "statement_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "studio_payments" (
    "id" UUID NOT NULL,
    "studio_id" UUID NOT NULL,
    "statement_id" UUID,
    "contract_id" UUID,
    "amount_vnd" BIGINT NOT NULL,
    "paid_on" DATE NOT NULL,
    "reference" VARCHAR(100) NOT NULL,
    "method" VARCHAR(100) NOT NULL,
    "note" TEXT,
    "recorded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "studio_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "statement_disputes" (
    "id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "raised_by_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "DisputeStatus" NOT NULL DEFAULT 'OPEN',
    "response" TEXT,
    "resolved_by_id" UUID,
    "resolved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "statement_disputes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "studio_statements_number_key" ON "studio_statements"("number");

-- CreateIndex
CREATE INDEX "studio_statements_studio_id_period_idx" ON "studio_statements"("studio_id", "period");

-- CreateIndex
CREATE INDEX "studio_statements_status_acknowledge_by_idx" ON "studio_statements"("status", "acknowledge_by");

-- CreateIndex
CREATE UNIQUE INDEX "studio_statements_period_studio_id_key" ON "studio_statements"("period", "studio_id");

-- CreateIndex
CREATE INDEX "statement_lines_statement_id_idx" ON "statement_lines"("statement_id");

-- CreateIndex
CREATE INDEX "statement_lines_movie_id_idx" ON "statement_lines"("movie_id");

-- CreateIndex
CREATE INDEX "statement_adjustments_statement_id_idx" ON "statement_adjustments"("statement_id");

-- CreateIndex
CREATE INDEX "statement_adjustments_source_statement_id_idx" ON "statement_adjustments"("source_statement_id");

-- CreateIndex
CREATE INDEX "studio_payments_studio_id_paid_on_idx" ON "studio_payments"("studio_id", "paid_on");

-- CreateIndex
CREATE INDEX "studio_payments_statement_id_idx" ON "studio_payments"("statement_id");

-- CreateIndex
CREATE INDEX "studio_payments_contract_id_idx" ON "studio_payments"("contract_id");

-- CreateIndex
CREATE INDEX "statement_disputes_statement_id_created_at_idx" ON "statement_disputes"("statement_id", "created_at");

-- CreateIndex
CREATE INDEX "statement_disputes_status_idx" ON "statement_disputes"("status");

-- AddForeignKey
ALTER TABLE "settlement_periods" ADD CONSTRAINT "settlement_periods_finalized_by_id_fkey" FOREIGN KEY ("finalized_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "studio_statements" ADD CONSTRAINT "studio_statements_period_fkey" FOREIGN KEY ("period") REFERENCES "settlement_periods"("period") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "studio_statements" ADD CONSTRAINT "studio_statements_studio_id_fkey" FOREIGN KEY ("studio_id") REFERENCES "studios"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "studio_statements" ADD CONSTRAINT "studio_statements_acknowledged_by_id_fkey" FOREIGN KEY ("acknowledged_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "statement_lines" ADD CONSTRAINT "statement_lines_statement_id_fkey" FOREIGN KEY ("statement_id") REFERENCES "studio_statements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "statement_lines" ADD CONSTRAINT "statement_lines_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "statement_lines" ADD CONSTRAINT "statement_lines_movie_id_fkey" FOREIGN KEY ("movie_id") REFERENCES "movies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "statement_lines" ADD CONSTRAINT "statement_lines_episode_id_fkey" FOREIGN KEY ("episode_id") REFERENCES "episodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "statement_adjustments" ADD CONSTRAINT "statement_adjustments_statement_id_fkey" FOREIGN KEY ("statement_id") REFERENCES "studio_statements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "statement_adjustments" ADD CONSTRAINT "statement_adjustments_source_statement_id_fkey" FOREIGN KEY ("source_statement_id") REFERENCES "studio_statements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "statement_adjustments" ADD CONSTRAINT "statement_adjustments_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "studio_payments" ADD CONSTRAINT "studio_payments_studio_id_fkey" FOREIGN KEY ("studio_id") REFERENCES "studios"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "studio_payments" ADD CONSTRAINT "studio_payments_statement_id_fkey" FOREIGN KEY ("statement_id") REFERENCES "studio_statements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "studio_payments" ADD CONSTRAINT "studio_payments_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "studio_payments" ADD CONSTRAINT "studio_payments_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "statement_disputes" ADD CONSTRAINT "statement_disputes_statement_id_fkey" FOREIGN KEY ("statement_id") REFERENCES "studio_statements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "statement_disputes" ADD CONSTRAINT "statement_disputes_raised_by_id_fkey" FOREIGN KEY ("raised_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "statement_disputes" ADD CONSTRAINT "statement_disputes_resolved_by_id_fkey" FOREIGN KEY ("resolved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


INSERT INTO "permissions" ("key", "area", "description") VALUES
  ('finance:settlement.manage', 'finance', 'Recalculate and finalize the monthly studio statements, adjust them, answer disputes, record payments'),
  ('finance:project.read', 'finance', 'Read the revenue and studio share of one''s own movie projects')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("role", "permission_key")
SELECT 'ADMIN', 'finance:settlement.manage' WHERE EXISTS (SELECT 1 FROM "role_permissions" WHERE "role" = 'ADMIN')
ON CONFLICT DO NOTHING;
INSERT INTO "role_permissions" ("role", "permission_key")
SELECT 'ADMIN', 'finance:project.read' WHERE EXISTS (SELECT 1 FROM "role_permissions" WHERE "role" = 'ADMIN')
ON CONFLICT DO NOTHING;
INSERT INTO "role_permissions" ("role", "permission_key")
SELECT 'CONTENT_MANAGER', 'finance:project.read' WHERE EXISTS (SELECT 1 FROM "role_permissions" WHERE "role" = 'CONTENT_MANAGER')
ON CONFLICT DO NOTHING;