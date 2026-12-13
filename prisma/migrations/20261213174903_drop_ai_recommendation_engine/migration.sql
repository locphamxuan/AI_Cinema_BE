/*
  Warnings:

  - You are about to drop the `ai_recommendation_runs` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `movie_embeddings` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `user_taste_profiles` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "movie_embeddings" DROP CONSTRAINT "movie_embeddings_movie_id_fkey";

-- DropForeignKey
ALTER TABLE "user_taste_profiles" DROP CONSTRAINT "user_taste_profiles_user_id_fkey";

-- DropTable
DROP TABLE "ai_recommendation_runs";

-- DropTable
DROP TABLE "movie_embeddings";

-- DropTable
DROP TABLE "user_taste_profiles";

-- DropEnum
DROP TYPE "RecommendationIndexStatus";

-- DropEnum
DROP TYPE "RecommendationRunStatus";

-- DropEnum
DROP TYPE "TasteProfileStrategy";
