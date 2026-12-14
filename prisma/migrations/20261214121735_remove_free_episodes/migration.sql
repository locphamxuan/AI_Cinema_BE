/*
  Warnings:

  - You are about to drop the column `is_free_for_member` on the `episodes` table. All the data in the column will be lost.

*/

UPDATE "episodes" SET "coin_price" = GREATEST((SELECT "episode_coin_price_min" FROM "platform_settings" WHERE "id" = 'default'), 1)
WHERE "coin_price" = 0 OR "is_free_for_member" = true;
UPDATE "platform_settings" SET "episode_coin_price_min" = 1 WHERE "episode_coin_price_min" < 1;

-- AlterTable
ALTER TABLE "episodes" DROP COLUMN "is_free_for_member";


