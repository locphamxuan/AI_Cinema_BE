/*
  Warnings:

  - You are about to drop the `studio_payments` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "studio_payments" DROP CONSTRAINT "studio_payments_contract_id_fkey";

-- DropForeignKey
ALTER TABLE "studio_payments" DROP CONSTRAINT "studio_payments_movie_id_fkey";

-- DropForeignKey
ALTER TABLE "studio_payments" DROP CONSTRAINT "studio_payments_recorded_by_id_fkey";

-- DropForeignKey
ALTER TABLE "studio_payments" DROP CONSTRAINT "studio_payments_studio_id_fkey";

-- DropIndex
DROP INDEX "movie_embeddings_embedding_idx";

-- DropTable
DROP TABLE "studio_payments";
