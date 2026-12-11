/**
 * Ranking metrics for one held-out item per member (plan §11.1): positions are 1-based
 * ranks of the ground-truth movie in the ranked list, 0 when absent.
 */
export interface ModeMetrics {
  users: number;
  hitRateAt10: number;
  recallAt20: number;
  ndcgAt10: number;
  mrr: number;
  coverage: number;
  genreDiversity: number;
  fallbackRate: number;
  avgLatencyMs: number;
  p95LatencyMs: number | null;
}

export function hitRateAtK(positions: number[], k: number): number {
  if (!positions.length) return 0;
  return positions.filter((position) => position > 0 && position <= k).length / positions.length;
}

/** Single relevant item, so Recall@K equals HitRate@K numerically; kept separate for the report. */
export function recallAtK(positions: number[], k: number): number {
  return hitRateAtK(positions, k);
}

/** DCG with binary relevance and log2 discount; IDCG is 1 (ground truth at rank 1). */
export function ndcgAtK(positions: number[], k: number): number {
  if (!positions.length) return 0;
  const total = positions.reduce(
    (sum, position) => sum + (position > 0 && position <= k ? 1 / Math.log2(position + 1) : 0),
    0,
  );
  return total / positions.length;
}

export function reciprocalRank(positions: number[]): number {
  if (!positions.length) return 0;
  return positions.reduce((sum, position) => sum + (position > 0 ? 1 / position : 0), 0) / positions.length;
}

/** Fraction of the candidate catalog appearing in at least one member's top-10. */
export function coverage(topItems: string[][], catalogSize: number): number {
  if (catalogSize <= 0) return 0;
  const seen = new Set(topItems.flat());
  return seen.size / catalogSize;
}

/** Mean Shannon entropy (bits) of the genre distribution inside each member's top-10. */
export function genreDiversity(topGenres: string[][]): number {
  if (!topGenres.length) return 0;
  const perUser = topGenres.map((genres) => {
    if (!genres.length) return 0;
    const counts = new Map<string, number>();
    for (const genre of genres) counts.set(genre, (counts.get(genre) ?? 0) + 1);
    let entropy = 0;
    for (const count of counts.values()) {
      const p = count / genres.length;
      entropy -= p * Math.log2(p);
    }
    return entropy;
  });
  return perUser.reduce((sum, value) => sum + value, 0) / perUser.length;
}

export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

export interface ModeMetricsInput {
  positions: number[];
  top10: string[][];
  top10Genres: string[][];
  fallbacks: boolean[];
  latenciesMs: number[];
  catalogSize: number;
}

export function aggregateModeMetrics(input: ModeMetricsInput): ModeMetrics {
  const fallbackCount = input.fallbacks.filter(Boolean).length;
  return {
    users: input.positions.length,
    hitRateAt10: hitRateAtK(input.positions, 10),
    recallAt20: recallAtK(input.positions, 20),
    ndcgAt10: ndcgAtK(input.positions, 10),
    mrr: reciprocalRank(input.positions),
    coverage: coverage(input.top10, input.catalogSize),
    genreDiversity: genreDiversity(input.top10Genres),
    fallbackRate: input.fallbacks.length ? fallbackCount / input.fallbacks.length : 0,
    avgLatencyMs: input.latenciesMs.length
      ? input.latenciesMs.reduce((sum, value) => sum + value, 0) / input.latenciesMs.length
      : 0,
    p95LatencyMs: percentile(input.latenciesMs, 0.95),
  };
}
