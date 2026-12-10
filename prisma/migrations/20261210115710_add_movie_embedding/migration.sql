-- DropIndex
DROP INDEX "movie_embeddings_embedding_idx";

-- AlterTable
ALTER TABLE "movie_embeddings" ALTER COLUMN "updated_at" DROP DEFAULT;
