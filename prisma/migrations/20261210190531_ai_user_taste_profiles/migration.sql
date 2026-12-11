-- AI Recommendation Engine, Phase 3: per-member taste vectors in the same pgvector space
-- as `movie_embeddings` (created by 20261210182200_ai_recommendation_engine).

-- CreateEnum
CREATE TYPE "TasteProfileStrategy" AS ENUM ('BEHAVIOUR', 'DECLARED_GENRES', 'POPULARITY');

-- CreateTable
CREATE TABLE "user_taste_profiles" (
    "user_id" UUID NOT NULL,
    "embedding" vector(768),
    "strategy" "TasteProfileStrategy" NOT NULL DEFAULT 'BEHAVIOUR',
    "signal_stamp" VARCHAR(64) NOT NULL,
    "signal_count" INTEGER NOT NULL DEFAULT 0,
    "embedding_model" VARCHAR(100),
    "model_version" VARCHAR(50),
    "computed_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_taste_profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateIndex
CREATE INDEX "user_taste_profiles_signal_stamp_idx" ON "user_taste_profiles"("signal_stamp");

-- AddForeignKey
ALTER TABLE "user_taste_profiles" ADD CONSTRAINT "user_taste_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
