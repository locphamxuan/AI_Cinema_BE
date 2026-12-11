import {
  aggregateModeMetrics,
  coverage,
  genreDiversity,
  hitRateAtK,
  ndcgAtK,
  percentile,
  reciprocalRank,
} from './metrics';

describe('ranking metrics', () => {
  it('computes hit rate, NDCG and reciprocal rank from 1-based positions (0 = absent)', () => {
    const positions = [1, 10, 11, 0];
    expect(hitRateAtK(positions, 10)).toBeCloseTo(0.5);
    expect(reciprocalRank(positions)).toBeCloseTo((1 + 0.1 + 1 / 11) / 4);
    expect(ndcgAtK(positions, 10)).toBeCloseTo((1 + 1 / Math.log2(11)) / 4);
    expect(ndcgAtK([1], 10)).toBe(1);
  });

  it('coverage counts the catalog share touched by any top-10', () => {
    expect(
      coverage(
        [
          ['a', 'b'],
          ['b', 'c'],
        ],
        6,
      ),
    ).toBeCloseTo(0.5);
    expect(coverage([], 6)).toBe(0);
  });

  it('genre diversity is the mean entropy of the top-10 genre distribution', () => {
    expect(genreDiversity([['A', 'B']])).toBeCloseTo(1);
    expect(genreDiversity([['A', 'A']])).toBe(0);
    expect(genreDiversity([])).toBe(0);
  });

  it('percentile picks the ceil-ranked value', () => {
    const values = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentile(values, 0.95)).toBe(19);
    expect(percentile([], 0.95)).toBeNull();
  });

  it('aggregates a full mode summary', () => {
    const metrics = aggregateModeMetrics({
      positions: [1, 0],
      top10: [['gt', 'x'], ['y']],
      top10Genres: [['Drama', 'Comedy'], ['Drama']],
      fallbacks: [false, true],
      latenciesMs: [100, 300],
      catalogSize: 4,
    });
    expect(metrics).toMatchObject({ users: 2, hitRateAt10: 0.5, coverage: 0.75, fallbackRate: 0.5 });
    expect(metrics.avgLatencyMs).toBe(200);
    expect(metrics.p95LatencyMs).toBe(300);
  });
});
