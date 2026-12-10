/**
 * Weights of the AI ranking layer (plan §5.4–§5.5). The for-you hybrid keeps the classic
 * `SCORING_WEIGHTS` proportions and only swaps the genre slot for the semantic score, so
 * these constants cover the surfaces whose formulas are new: similar and after.
 */

/** "Phim tương tự" with embeddings: cosine to the target dominates, a shared genre is a
 * small bonus on top, popularity keeps its classic share. Sums to 1 when all three apply. */
export const SIMILAR_AI_WEIGHTS = { semantic: 0.7, sharedGenreBonus: 0.05, popularity: 0.25 } as const;

/** "Xem gì tiếp" semantic blend: closer to the movie just watched than to the member's vector. */
export const AFTER_SEMANTIC_BLEND = { target: 0.6, user: 0.4 } as const;

/** "Xem gì tiếp" with embeddings: the classic after-weights with the genre-overlap slot
 * replaced by the semantic blend. */
export const AFTER_AI_WEIGHTS = { semantic: 0.5, taste: 0.3, popularity: 0.2 } as const;

/** MMR reorders only this many top candidates after hybrid scoring (plan §5.5). */
export const MMR_POOL_SIZE = 20;

/** Soft cap: at most this many of the top 10 share the same primary genre. */
export const MMR_MAX_PER_PRIMARY_GENRE = 2;
export const MMR_TOP_N = 10;

/** How long a response may wait for the LLM re-rank before serving the hybrid order;
 * the re-rank keeps running in the background and warms the cache (plan §5.6). */
export const RERANK_SOFT_BUDGET_MS = 1500;
