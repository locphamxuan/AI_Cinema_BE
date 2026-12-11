import {
  commissionOf,
  commissionTotals,
  episodeCommission,
  filmCommissions,
  type CommissionPayment,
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
  episodeTitle: 'Tập 1',
  unlockCount: 10,
  grossVnd: 100_000n,
  refundVnd: 0n,
  ...over,
});

const payment = (amountVnd: bigint, over: Partial<CommissionPayment> = {}): CommissionPayment => ({
  id: 'p1',
  movieId: 'm1',
  studioId: 's1',
  amountVnd,
  paidOn: new Date('2026-12-10'),
  reference: 'FT1',
  method: 'Chuyển khoản ngân hàng',
  note: null,
  movie: { title: 'Mưa Sài Gòn' },
  studio: { name: 'Studio A' },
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
  it('adds the episodes of one film and studio up and takes the payments off', () => {
    const [film] = filmCommissions(
      [sales(), sales({ episodeId: 'e2', episodeNumber: 2, grossVnd: 50_000n, refundVnd: 5_000n, unlockCount: 4 })],
      [payment(10_000n), payment(5_000n, { id: 'p2' })],
    );
    expect(film).toMatchObject({
      movieId: 'm1',
      studioName: 'Studio A',
      commissionPercents: [20],
      unlockCount: 14,
      grossVnd: 150_000n,
      refundVnd: 5_000n,
      netVnd: 145_000n,
      commissionVnd: 29_000n,
      paidVnd: 15_000n,
      balanceVnd: 14_000n,
      outstandingVnd: 14_000n,
    });
    expect(film.episodes.map((e) => e.commissionVnd)).toEqual([20_000n, 9_000n]);
    expect(film.payments.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(film.payments[0]).not.toHaveProperty('movie');
  });

  it('keeps one payable per film and studio, and lists every commission of the film once, lowest first', () => {
    const films = filmCommissions(
      [
        sales({ commissionPercent: 30, contractId: 'c2', episodeId: 'e3' }),
        sales({ commissionPercent: 20 }),
        sales({ studioId: 's2', studioName: 'Studio B', episodeId: 'e9', commissionPercent: 20 }),
        sales({ movieId: 'm2', movieTitle: 'Phim B', episodeId: 'e5' }),
      ],
      [],
    );
    expect(films.map((f) => [f.movieId, f.studioId, f.commissionPercents])).toEqual([
      ['m1', 's1', [20, 30]],
      ['m1', 's2', [20]],
      ['m2', 's1', [20]],
    ]);
  });

  it('owes nothing once refunds after a payment leave it overpaid, and keeps the balance to make up', () => {
    const [film] = filmCommissions([sales({ grossVnd: 100_000n, refundVnd: 60_000n })], [payment(15_000n)]);
    expect(film).toMatchObject({ commissionVnd: 8_000n, balanceVnd: -7_000n, outstandingVnd: 0n });
  });

  it('still shows a payment whose film has no unlock left', () => {
    const [film] = filmCommissions([], [payment(3_000n, { movieId: 'm7', movie: { title: 'Phim cũ' } })]);
    expect(film).toMatchObject({ movieTitle: 'Phim cũ', commissionVnd: 0n, paidVnd: 3_000n, outstandingVnd: 0n });
    expect(film.episodes).toEqual([]);
  });
});

describe('commissionTotals', () => {
  it('sums several payables', () => {
    const films = filmCommissions(
      [sales(), sales({ movieId: 'm2', episodeId: 'e2', grossVnd: 40_000n })],
      [payment(25_000n)],
    );
    expect(commissionTotals(films)).toEqual({
      netVnd: 140_000n,
      commissionVnd: 28_000n,
      paidVnd: 25_000n,
      outstandingVnd: 8_000n,
    });
  });
});
