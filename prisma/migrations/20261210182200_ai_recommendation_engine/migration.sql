-- AI Recommendation Engine, Phase 2: semantic movie embeddings stored in pgvector.
-- The `vector` extension itself is created by migration 20261110090000_enable_pgvector;
-- this statement is idempotent and only guards a database where that migration was skipped.
CREATE EXTENSION IF NOT EXISTS vector;

-- CreateEnum
CREATE TYPE "RecommendationIndexStatus" AS ENUM ('PENDING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "movie_embeddings" (
    "movie_id" UUID NOT NULL,
    "embedding" vector(768),
    "status" "RecommendationIndexStatus" NOT NULL DEFAULT 'PENDING',
    "content_hash" VARCHAR(64) NOT NULL,
    "embedding_model" VARCHAR(100) NOT NULL,
    "model_version" VARCHAR(50),
    "dimensions" INTEGER NOT NULL DEFAULT 768,
    "last_error" TEXT,
    "indexed_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "movie_embeddings_pkey" PRIMARY KEY ("movie_id")
);

-- CreateIndex
CREATE INDEX "movie_embeddings_status_idx" ON "movie_embeddings"("status");

-- CreateIndex
CREATE INDEX "movie_embeddings_embedding_model_idx" ON "movie_embeddings"("embedding_model");

-- AddForeignKey
ALTER TABLE "movie_embeddings" ADD CONSTRAINT "movie_embeddings_movie_id_fkey" FOREIGN KEY ("movie_id") REFERENCES "movies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Semantic neighbour search (cosine). On a large production catalogue this index build can
-- take a while; consider building it CONCURRENTLY outside a transaction instead.
CREATE INDEX IF NOT EXISTS "movie_embeddings_embedding_idx"
ON "movie_embeddings" USING hnsw ("embedding" vector_cosine_ops)
WITH (m = 16, ef_construction = 64);
