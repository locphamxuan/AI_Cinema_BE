/*
  Warnings:

  - You are about to drop the column `request_id` on the `production_cost_entries` table. All the data in the column will be lost.
  - You are about to drop the column `last_ping_at` on the `room_participants` table. All the data in the column will be lost.
  - You are about to drop the column `decline_reason` on the `studio_handoffs` table. All the data in the column will be lost.
  - You are about to drop the column `context_summary` on the `support_conversations` table. All the data in the column will be lost.
  - You are about to drop the `price_alerts` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `production_cost_requests` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `project_change_requests` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "price_alerts" DROP CONSTRAINT "price_alerts_episode_id_fkey";

-- DropForeignKey
ALTER TABLE "price_alerts" DROP CONSTRAINT "price_alerts_handled_by_id_fkey";

-- DropForeignKey
ALTER TABLE "price_alerts" DROP CONSTRAINT "price_alerts_set_by_id_fkey";

-- DropForeignKey
ALTER TABLE "production_cost_entries" DROP CONSTRAINT "production_cost_entries_request_id_fkey";

-- DropForeignKey
ALTER TABLE "production_cost_requests" DROP CONSTRAINT "production_cost_requests_handoff_id_fkey";

-- DropForeignKey
ALTER TABLE "production_cost_requests" DROP CONSTRAINT "production_cost_requests_project_id_fkey";

-- DropForeignKey
ALTER TABLE "production_cost_requests" DROP CONSTRAINT "production_cost_requests_requested_by_id_fkey";

-- DropForeignKey
ALTER TABLE "production_cost_requests" DROP CONSTRAINT "production_cost_requests_resolved_by_id_fkey";

-- DropForeignKey
ALTER TABLE "project_change_requests" DROP CONSTRAINT "project_change_requests_episode_id_fkey";

-- DropForeignKey
ALTER TABLE "project_change_requests" DROP CONSTRAINT "project_change_requests_project_id_fkey";

-- DropForeignKey
ALTER TABLE "project_change_requests" DROP CONSTRAINT "project_change_requests_requested_by_id_fkey";

-- DropForeignKey
ALTER TABLE "project_change_requests" DROP CONSTRAINT "project_change_requests_resolved_by_id_fkey";

-- DropForeignKey
ALTER TABLE "project_change_requests" DROP CONSTRAINT "project_change_requests_season_id_fkey";

-- DropIndex
DROP INDEX "production_cost_entries_request_id_key";

-- AlterTable
ALTER TABLE "production_cost_entries" DROP COLUMN "request_id";

-- AlterTable
ALTER TABLE "room_participants" DROP COLUMN "last_ping_at";

-- AlterTable
ALTER TABLE "studio_handoffs" DROP COLUMN "decline_reason";

-- AlterTable
ALTER TABLE "support_conversations" DROP COLUMN "context_summary";

-- DropTable
DROP TABLE "price_alerts";

-- DropTable
DROP TABLE "production_cost_requests";

-- DropTable
DROP TABLE "project_change_requests";

-- DropEnum
DROP TYPE "ChangeRequestStatus";

-- DropEnum
DROP TYPE "ChangeRequestType";

-- DropEnum
DROP TYPE "CostRequestStatus";

-- DropEnum
DROP TYPE "PriceAlertStatus";
