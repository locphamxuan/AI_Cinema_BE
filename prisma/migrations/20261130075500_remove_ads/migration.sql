/*
  Warnings:

  - You are about to drop the `ads` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `episode_ad_slots` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `session_ad_breaks` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "episode_ad_slots" DROP CONSTRAINT "episode_ad_slots_ad_id_fkey";

-- DropForeignKey
ALTER TABLE "episode_ad_slots" DROP CONSTRAINT "episode_ad_slots_created_by_id_fkey";

-- DropForeignKey
ALTER TABLE "episode_ad_slots" DROP CONSTRAINT "episode_ad_slots_episode_id_fkey";

-- DropForeignKey
ALTER TABLE "session_ad_breaks" DROP CONSTRAINT "session_ad_breaks_ad_id_fkey";

-- DropForeignKey
ALTER TABLE "session_ad_breaks" DROP CONSTRAINT "session_ad_breaks_streaming_session_id_fkey";

-- DropTable
DROP TABLE "ads";

-- DropTable
DROP TABLE "episode_ad_slots";

-- DropTable
DROP TABLE "session_ad_breaks";

-- DropEnum
DROP TYPE "AdBreakStatus";

-- DropEnum
DROP TYPE "AdStatus";
