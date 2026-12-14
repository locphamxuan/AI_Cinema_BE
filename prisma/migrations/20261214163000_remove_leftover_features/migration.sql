/*
  Removes features dropped before the final submission: bonus-Coin expiry and manual
  adjustments, weekly/yearly plans, plan-day wheel prizes, reward subscriptions, skipped
  cycles, studio accept/decline milestones and ADDITIONAL production costs.
  Hand-written CHECK constraints and the partial refund index name the enum types, so they
  are dropped before the enum swap and recreated afterwards with the same meaning.
*/

-- Rows that the new types can no longer hold.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "coin_transactions" WHERE "entry_type"::text = 'ADJUSTMENT')
     OR EXISTS (SELECT 1 FROM "coin_lots" WHERE "source"::text = 'ADJUSTMENT')
     OR EXISTS (SELECT 1 FROM "membership_plans" WHERE "period"::text <> 'MONTHLY')
     OR EXISTS (SELECT 1 FROM "subscriptions" WHERE "source"::text = 'REWARD')
     OR EXISTS (SELECT 1 FROM "subscription_cycles" WHERE "status"::text = 'SKIPPED')
     OR EXISTS (SELECT 1 FROM "reward_spins" WHERE "prize_type"::text = 'PLAN_DAYS')
     OR EXISTS (SELECT 1 FROM "studio_handoffs" WHERE "milestone_status"::text IN ('STUDIO_ACCEPTED', 'STUDIO_DECLINED'))
     OR EXISTS (SELECT 1 FROM "studio_milestone_events"
                WHERE "from_status"::text IN ('STUDIO_ACCEPTED', 'STUDIO_DECLINED')
                   OR "to_status"::text IN ('STUDIO_ACCEPTED', 'STUDIO_DECLINED')) THEN
    RAISE EXCEPTION 'remove_leftover_features: rows still use a removed value; migrate them by hand first';
  END IF;
END $$;

-- Bonus Coins no longer expire: drop the old expiry entries (later balances already include them).
DELETE FROM "coin_transactions" WHERE "entry_type"::text = 'BONUS_EXPIRY';

-- Extra budget is recorded as a correction.
UPDATE "production_cost_entries" SET "entry_type" = 'CORRECTION' WHERE "entry_type"::text = 'ADDITIONAL';

-- The wheel keeps 100 %: the plan-day prizes' active weight goes to the smallest active Coin prize.
UPDATE "reward_prizes" p
SET "weight" = LEAST(10000, p."weight" + x."moved")
FROM (SELECT COALESCE(SUM("weight"), 0) AS "moved" FROM "reward_prizes"
      WHERE "type"::text = 'PLAN_DAYS' AND "is_active") x
WHERE x."moved" > 0 AND p."id" = (
  SELECT "id" FROM "reward_prizes" WHERE "type"::text = 'BONUS_COIN' AND "is_active"
  ORDER BY "bonus_coins", "id" LIMIT 1);
DELETE FROM "reward_prizes" WHERE "type"::text = 'PLAN_DAYS';

-- Constraints and index that name the swapped enum types.
ALTER TABLE "reward_prizes" DROP CONSTRAINT "reward_prizes_type_check";
ALTER TABLE "coin_transactions" DROP CONSTRAINT "coin_transactions_payment_debit_check";
DROP INDEX "coin_transactions_one_refund_per_payment";
ALTER TABLE "production_cost_entries" DROP CONSTRAINT "production_cost_entries_amount_check";
ALTER TABLE "production_cost_entries" DROP CONSTRAINT "production_cost_entries_reason_check";
ALTER TABLE "studio_handoffs" DROP CONSTRAINT "studio_handoffs_forfeited_check";
ALTER TABLE "studio_milestone_events" DROP CONSTRAINT "studio_milestone_events_delivered_submission_check";
ALTER TABLE "studio_milestone_events" DROP CONSTRAINT "studio_milestone_events_changed_check";

-- AlterEnum
BEGIN;
CREATE TYPE "CoinLotSource_new" AS ENUM ('TOP_UP_PROMO', 'SIGNUP_BONUS', 'DAILY_REWARD', 'REWARD_SPIN', 'REFUND');
ALTER TABLE "coin_lots" ALTER COLUMN "source" TYPE "CoinLotSource_new" USING ("source"::text::"CoinLotSource_new");
ALTER TYPE "CoinLotSource" RENAME TO "CoinLotSource_old";
ALTER TYPE "CoinLotSource_new" RENAME TO "CoinLotSource";
DROP TYPE "CoinLotSource_old";
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "CoinEntryType_new" AS ENUM ('TOP_UP', 'SIGNUP_BONUS', 'DAILY_REWARD', 'EPISODE_PURCHASE', 'REWARD_SPIN', 'PLAN_PAYMENT', 'PLAN_RENEWAL', 'REFUND');
ALTER TABLE "coin_transactions" ALTER COLUMN "entry_type" TYPE "CoinEntryType_new" USING ("entry_type"::text::"CoinEntryType_new");
ALTER TYPE "CoinEntryType" RENAME TO "CoinEntryType_old";
ALTER TYPE "CoinEntryType_new" RENAME TO "CoinEntryType";
DROP TYPE "CoinEntryType_old";
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "PlanPeriod_new" AS ENUM ('MONTHLY');
ALTER TABLE "membership_plans" ALTER COLUMN "period" TYPE "PlanPeriod_new" USING ("period"::text::"PlanPeriod_new");
ALTER TYPE "PlanPeriod" RENAME TO "PlanPeriod_old";
ALTER TYPE "PlanPeriod_new" RENAME TO "PlanPeriod";
DROP TYPE "PlanPeriod_old";
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "ProductionCostEntryType_new" AS ENUM ('BUDGET', 'CORRECTION');
ALTER TABLE "production_cost_entries" ALTER COLUMN "entry_type" TYPE "ProductionCostEntryType_new" USING ("entry_type"::text::"ProductionCostEntryType_new");
ALTER TYPE "ProductionCostEntryType" RENAME TO "ProductionCostEntryType_old";
ALTER TYPE "ProductionCostEntryType_new" RENAME TO "ProductionCostEntryType";
DROP TYPE "ProductionCostEntryType_old";
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "RewardPrizeType_new" AS ENUM ('BONUS_COIN');
ALTER TABLE "reward_prizes" ALTER COLUMN "type" TYPE "RewardPrizeType_new" USING ("type"::text::"RewardPrizeType_new");
ALTER TABLE "reward_spins" ALTER COLUMN "prize_type" TYPE "RewardPrizeType_new" USING ("prize_type"::text::"RewardPrizeType_new");
ALTER TYPE "RewardPrizeType" RENAME TO "RewardPrizeType_old";
ALTER TYPE "RewardPrizeType_new" RENAME TO "RewardPrizeType";
DROP TYPE "RewardPrizeType_old";
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "StudioMilestoneStatus_new" AS ENUM ('BRIEF_SENT', 'IN_PROGRESS', 'DELIVERED', 'SUPERSEDED');
ALTER TABLE "studio_handoffs" ALTER COLUMN "milestone_status" DROP DEFAULT;
ALTER TABLE "studio_handoffs" ALTER COLUMN "milestone_status" TYPE "StudioMilestoneStatus_new" USING ("milestone_status"::text::"StudioMilestoneStatus_new");
ALTER TABLE "studio_milestone_events" ALTER COLUMN "from_status" TYPE "StudioMilestoneStatus_new" USING ("from_status"::text::"StudioMilestoneStatus_new");
ALTER TABLE "studio_milestone_events" ALTER COLUMN "to_status" TYPE "StudioMilestoneStatus_new" USING ("to_status"::text::"StudioMilestoneStatus_new");
ALTER TYPE "StudioMilestoneStatus" RENAME TO "StudioMilestoneStatus_old";
ALTER TYPE "StudioMilestoneStatus_new" RENAME TO "StudioMilestoneStatus";
DROP TYPE "StudioMilestoneStatus_old";
ALTER TABLE "studio_handoffs" ALTER COLUMN "milestone_status" SET DEFAULT 'BRIEF_SENT';
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "SubscriptionSource_new" AS ENUM ('PURCHASE');
ALTER TABLE "subscriptions" ALTER COLUMN "source" DROP DEFAULT;
ALTER TABLE "subscriptions" ALTER COLUMN "source" TYPE "SubscriptionSource_new" USING ("source"::text::"SubscriptionSource_new");
ALTER TYPE "SubscriptionSource" RENAME TO "SubscriptionSource_old";
ALTER TYPE "SubscriptionSource_new" RENAME TO "SubscriptionSource";
DROP TYPE "SubscriptionSource_old";
ALTER TABLE "subscriptions" ALTER COLUMN "source" SET DEFAULT 'PURCHASE';
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "CycleStatus_new" AS ENUM ('PAID', 'FAILED', 'REFUNDED');
ALTER TABLE "subscription_cycles" ALTER COLUMN "status" TYPE "CycleStatus_new" USING ("status"::text::"CycleStatus_new");
ALTER TYPE "CycleStatus" RENAME TO "CycleStatus_old";
ALTER TYPE "CycleStatus_new" RENAME TO "CycleStatus";
DROP TYPE "CycleStatus_old";
COMMIT;

-- DropForeignKey
ALTER TABLE "reward_spins" DROP CONSTRAINT "reward_spins_subscription_id_fkey";

-- AlterTable
ALTER TABLE "reward_prizes" DROP COLUMN "plan_days";

-- AlterTable
ALTER TABLE "reward_spins" DROP COLUMN "plan_days",
DROP COLUMN "promo_value_coins",
DROP COLUMN "subscription_id";


-- Recreate the hand-written rules on the new types.
ALTER TABLE "reward_prizes" ADD CONSTRAINT "reward_prizes_type_check"
  CHECK ("type" = 'BONUS_COIN' AND "bonus_coins" > 0);
ALTER TABLE "coin_transactions" ADD CONSTRAINT "coin_transactions_payment_debit_check"
  CHECK ("payment_id" IS NULL OR ("entry_type" IN ('EPISODE_PURCHASE', 'PLAN_PAYMENT', 'PLAN_RENEWAL')
    AND "main_amount" <= 0 AND "bonus_amount" <= 0));
CREATE UNIQUE INDEX "coin_transactions_one_refund_per_payment" ON "coin_transactions" ("reverses_id")
  WHERE "entry_type" = 'REFUND';
ALTER TABLE "production_cost_entries" ADD CONSTRAINT "production_cost_entries_amount_check"
  CHECK ("amount_vnd" % 1000 = 0 AND (("entry_type" = 'BUDGET' AND "amount_vnd" > 0)
    OR ("entry_type" = 'CORRECTION' AND "amount_vnd" <> 0)));
ALTER TABLE "production_cost_entries" ADD CONSTRAINT "production_cost_entries_reason_check"
  CHECK ("entry_type" = 'BUDGET' OR "reason" IS NOT NULL);
ALTER TABLE "studio_handoffs" ADD CONSTRAINT "studio_handoffs_forfeited_check"
  CHECK ("forfeited_vnd" >= 0 AND "forfeited_vnd" % 1000 = 0 AND "forfeited_vnd" <= "offered_fee_vnd"
    AND ("forfeited_vnd" = 0 OR "milestone_status" = 'SUPERSEDED'));
ALTER TABLE "studio_milestone_events" ADD CONSTRAINT "studio_milestone_events_delivered_submission_check"
  CHECK ("to_status" <> 'DELIVERED' OR "media_asset_id" IS NOT NULL);
ALTER TABLE "studio_milestone_events" ADD CONSTRAINT "studio_milestone_events_changed_check"
  CHECK ("from_status" IS NULL OR "from_status" <> "to_status");
