/*
  Warnings:

  - You are about to drop the column `banner_url` on the `movies` table. All the data in the column will be lost.
  - You are about to drop the column `trailer_url` on the `movies` table. All the data in the column will be lost.
  - You are about to drop the column `guest_similar_after_movies` on the `platform_settings` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "movies" DROP COLUMN "banner_url",
DROP COLUMN "trailer_url";

-- AlterTable
ALTER TABLE "platform_settings" DROP COLUMN "guest_similar_after_movies";
