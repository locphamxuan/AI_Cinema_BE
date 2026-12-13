import {
  commissionOf,
  commissionTotals,
  episodeCommission,
  filmCommissions,
  type EpisodeSales,
} from './commission-calc';

const sales = (over: Partial<EpisodeSales> = {}): EpisodeSales => ({
  studioId: 's1',
  studioName: 'Studio A',
  contractId: 'c1',
  commissionPercent: 20,
  movieId: 'm1',
  movieTitle: 'Mưa Sài Gòn',
  episodeId: 'e1',
  episodeNumber: 1,
  seasonNumber: 1,
  seasonEpisodeNumber: 1,
  multiSeason: false,
  episodeTitle: 'Tập 1',
  unlockCount: 10,
  grossVnd: 100_000n,
  refundVnd: 0n,
  ...over,
});

describe('commissionOf', () => {
  it('rounds toward zero so the platform keeps the remainder', () => {
    expect(commissionOf(1_999n, 25)).toBe(499n);
    expect(commissionOf(-1_999n, 25)).toBe(-499n);
    expect(commissionOf(100_000n, 0)).toBe(0n);
    expect(commissionOf(100_000n, 100)).toBe(100_000n);
  });
});

describe('episodeCommission', () => {
  it('takes the refunds off the unlocks before the commission', () => {
    expect(episodeCommission(sales({ grossVnd: 90_000n, refundVnd: 10_000n, commissionPercent: 30 }))).toMatchObject({
      netVnd: 80_000n,
      commissionVnd: 24_000n,
    });
  });
});

describe('filmCommissions', () => {
  it('adds the episodes of one film and studio up, without any paid or owed figure', () => {
    const [film] = filmCommissions([
      sales(),
      sales({ episodeId: 'e2', episodeNumber: 2, grossVnd: 50_000n, refundVnd: 5_000n, unlockCount: 4 }),
    ]);
    expect(film).toMatchObject({
      movieId: 'm1',
      studioName: 'Studio A',
      commissionPercents: [20],
      unlockCount: 14,
      grossVnd: 150_000n,
      refundVnd: 5_000n,
      netVnd: 145_000n,
      commissionVnd: 29_000n,
    });
    expect(film.episodes.map((e) => e.commissionVnd)).toEqual([20_000n, 9_000n]);
    expect(film).not.toHaveProperty('paidVnd');
    expect(film).not.toHaveProperty('outstandingVnd');
  });

  it('keeps one commission per film and studio, and lists every commission of the film once, lowest first', () => {
    const films = filmCommissions([
      sales({ commissionPercent: 30, contractId: 'c2', episodeId: 'e3' }),
      sales({ commissionPercent: 20 }),
      sales({ studioId: 's2', studioName: 'Studio B', episodeId: 'e9', commissionPercent: 20 }),
      sales({ movieId: 'm2', movieTitle: 'Phim B', episodeId: 'e5' }),
    ]);
    expect(films.map((f) => [f.movieId, f.studioId, f.commissionPercents])).toEqual([
      ['m1', 's1', [20, 30]],
      ['m1', 's2', [20]],
      ['m2', 's1', [20]],
    ]);
  });

  it('lets refunds take the commission back', () => {
    const [film] = filmCommissions([sales({ grossVnd: 100_000n, refundVnd: 60_000n })]);
    expect(film).toMatchObject({ netVnd: 40_000n, commissionVnd: 8_000n });
  });
});

describe('commissionTotals', () => {
  it('sums several films', () => {
    const films = filmCommissions([sales(), sales({ movieId: 'm2', episodeId: 'e2', grossVnd: 40_000n })]);
    expect(commissionTotals(films)).toEqual({ netVnd: 140_000n, commissionVnd: 28_000n });
  });
});
