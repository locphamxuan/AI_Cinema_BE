-- AI Recommendation Engine, Phase 5: observability log of AI recommendation runs.
-- Metadata only (surface, model, tokens, latency, status); no prompts or personal data.

-- CreateEnum
CREATE TYPE "RecommendationRunStatus" AS ENUM ('OK', 'FALLBACK', 'ERROR');

-- CreateTable
CREATE TABLE "ai_recommendation_runs" (
    "id" UUID NOT NULL,
    "user_id" UUID,
    "surface" VARCHAR(30) NOT NULL,
    "mode" VARCHAR(20) NOT NULL,
    "model" VARCHAR(100),
    "candidate_count" INTEGER NOT NULL,
    "result_count" INTEGER NOT NULL,
    "latency_ms" INTEGER NOT NULL,
    "prompt_tokens" INTEGER,
    "completion_tokens" INTEGER,
    "status" "RecommendationRunStatus" NOT NULL DEFAULT 'OK',
    "fallback_reason" VARCHAR(200),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_recommendation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_recommendation_runs_created_at_idx" ON "ai_recommendation_runs"("created_at");

-- CreateIndex
CREATE INDEX "ai_recommendation_runs_user_id_created_at_idx" ON "ai_recommendation_runs"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "ai_recommendation_runs_surface_created_at_idx" ON "ai_recommendation_runs"("surface", "created_at");
