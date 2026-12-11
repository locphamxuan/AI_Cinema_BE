import type { EnvReader } from './env-reader';

/** How much of the AI recommendation layer is active: off = the classic rule-based scoring,
 * embeddings = semantic recall + hybrid scoring, full = embeddings + LLM re-rank/reason. */
export type RecommendationAiMode = 'off' | 'embeddings' | 'full';

/**
 * AI recommendation settings (src/config/app-config.ts block `recommendationAi`).
 * Defaults keep the upgrade inert: mode off, so the API runs exactly the classic
 * recommendation algorithm until a phase explicitly turns a mode on. Provider credentials
 * and models are reused from the support AI config (`AI_CHAT_*` / `AI_EMBEDDING_*`);
 * `AI_MODE=disabled` remains the global kill switch on top of these settings.
 */
export interface RecommendationAiConfig {
  mode: RecommendationAiMode;
  /** Share of members the AI layer applies to, hashed by user id so it is stable per member. */
  rolloutPercent: number;
  /** Candidates pulled from pgvector semantic recall. */
  recallTopK: number;
  /** Candidates handed to the LLM re-ranker. */
  rerankTopK: number;
  /** Per-call timeout budget for one LLM re-rank; past it the hybrid order is served instead. */
  timeoutMs: number;
  /** How long a re-ranked recommendation list stays cached. */
  cacheTtlSeconds: number;
  /** How long a stored taste-vector profile is trusted before it is recomputed. */
  profileTtlSeconds: number;
  /** Days over which behaviour signals lose half their weight in the taste vector. */
  profileHalfLifeDays: number;
  /** MMR trade-off between relevance and diversity (1 = diversity off). */
  mmrLambda: number;
  /** Minimum cosine for a movie to count as "similar" when the genres do not overlap. */
  similarMinScore: number;
  /** Cap on LLM re-ranks per day across the API; 0 = no cap. */
  dailyRerankLimit: number;
  /** Days of AI recommendation run logs kept before the cleanup sweep deletes them. */
  logRetentionDays: number;
  /** How often (ms) the movie/taste sweeps run; 0 = off. */
  sweepMs: number;
}

export function recommendationAiConfig(read: EnvReader): RecommendationAiConfig {
  const rolloutPercent = read.int('RECOMMENDATION_AI_ROLLOUT_PERCENT', 100, 0);
  if (rolloutPercent > 100) {
    read.errors.push(`RECOMMENDATION_AI_ROLLOUT_PERCENT must be <= 100 (got "${rolloutPercent}")`);
  }
  const mmrLambda = read.float('RECOMMENDATION_AI_MMR_LAMBDA', 0.75, 0);
  if (mmrLambda > 1) {
    read.errors.push(`RECOMMENDATION_AI_MMR_LAMBDA must be <= 1 (got "${mmrLambda}")`);
  }
  const similarMinScore = read.float('RECOMMENDATION_AI_SIMILAR_MIN_SCORE', 0.65, 0);
  if (similarMinScore > 1) {
    read.errors.push(`RECOMMENDATION_AI_SIMILAR_MIN_SCORE must be <= 1 (got "${similarMinScore}")`);
  }
  return {
    mode: read.oneOf('RECOMMENDATION_AI_MODE', ['off', 'embeddings', 'full'] as const, 'off'),
    rolloutPercent,
    recallTopK: read.int('RECOMMENDATION_AI_RECALL_TOP_K', 120, 1),
    rerankTopK: read.int('RECOMMENDATION_AI_RERANK_TOP_K', 15, 1),
    timeoutMs: read.int('RECOMMENDATION_AI_TIMEOUT_MS', 3500, 1),
    cacheTtlSeconds: read.int('RECOMMENDATION_AI_CACHE_TTL_SECONDS', 21600, 0),
    profileTtlSeconds: read.int('RECOMMENDATION_AI_PROFILE_TTL_SECONDS', 86400, 0),
    profileHalfLifeDays: read.int('RECOMMENDATION_AI_PROFILE_HALF_LIFE_DAYS', 45, 1),
    mmrLambda,
    similarMinScore,
    dailyRerankLimit: read.int('RECOMMENDATION_AI_DAILY_RERANK_LIMIT', 0, 0),
    logRetentionDays: read.int('RECOMMENDATION_AI_LOG_RETENTION_DAYS', 90, 0),
    sweepMs: read.int('RECOMMENDATION_AI_SWEEP_MS', 600000, 0),
  };
}
