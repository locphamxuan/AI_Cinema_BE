/*
  Warnings:

  - You are about to drop the column `expected_release_date` on the `episodes` table. All the data in the column will be lost.
  - You are about to drop the column `release_end_date` on the `seasons` table. All the data in the column will be lost.

*/
-- The BR-60 trigger reads expected_release_date: it goes before the column.
DROP TRIGGER IF EXISTS "episodes_release_in_season" ON "episodes";
DROP FUNCTION IF EXISTS "enforce_episode_release_in_season"();

-- AlterTable
ALTER TABLE "episodes" DROP COLUMN "expected_release_date";

-- AlterTable
ALTER TABLE "refresh_tokens" ADD COLUMN     "device_key" VARCHAR(64);

-- AlterTable
ALTER TABLE "seasons" DROP COLUMN "release_end_date";

-- AlterTable
ALTER TABLE "streaming_sessions" ADD COLUMN     "last_played_at" TIMESTAMPTZ(6);

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_device_key_idx" ON "refresh_tokens"("user_id", "device_key");
