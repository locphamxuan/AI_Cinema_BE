import { FilmFinanceService, financeOf, totalsOf } from './film-finance.service';

const row = (over: Partial<Parameters<typeof financeOf>[0]> = {}) => ({
  movie_id: 'm1',
  title: 'Mưa Sài Gòn',
  studio_name: 'Studio A',
  created_at: new Date('2026-10-01T00:00:00Z'),
  budget_vnd: 0n,
  signed_vnd: null,
  sales_vnd: 0n,
  refund_vnd: 0n,
  ...over,
});

const sales = (movieId: string, gross: bigint, refund: bigint, percent: number) => ({
  movieId,
  grossVnd: gross,
  refundVnd: refund,
  commissionPercent: percent,
});

function setup(rows: unknown[], plans: unknown[] = [], episodes: unknown[] = []) {
  const prisma = { $queryRaw: jest.fn().mockResolvedValueOnce(rows).mockResolvedValueOnce(plans) };
  const source = { episodes: jest.fn().mockResolvedValue(episodes) };
  return { prisma, source, service: new FilmFinanceService(prisma as never, source as never) };
}

describe('financeOf', () => {
  it('takes refunds and the studio commission off the unlocks, and the signed value as the cost', () => {
    const film = financeOf(
      row({ budget_vnd: 200_000_000n, signed_vnd: 150_000_000n, sales_vnd: 92_000_000n, refund_vnd: 2_000_000n }),
      18_000_000n,
    );
    expect(film).toMatchObject({
      productionCostVnd: 150_000_000,
      costEstimated: false,
      grossSalesVnd: 92_000_000,
      refundedVnd: 2_000_000,
      revenueVnd: 90_000_000,
      commissionVnd: 18_000_000,
      profitVnd: -78_000_000,
      studioName: 'Studio A',
    });
  });

  it('counts the budget as an estimated cost while no contract is signed', () => {
    expect(financeOf(row({ budget_vnd: 120_000_000n }), 0n)).toMatchObject({
      productionCostVnd: 120_000_000,
      costEstimated: true,
      profitVnd: -120_000_000,
    });
  });

  it('has no profit to speak of without cost or revenue', () => {
    expect(financeOf(row(), 0n)).toMatchObject({ profitVnd: 0, revenueVnd: 0, commissionVnd: 0 });
  });
});

describe('totalsOf', () => {
  it('sums cost, revenue, commission and profit of every film', () => {
    const films = [
      financeOf(row({ signed_vnd: 150_000_000n, sales_vnd: 92_000_000n, refund_vnd: 2_000_000n }), 9_000_000n),
      financeOf(row({ movie_id: 'm2' }), 0n),
      financeOf(row({ movie_id: 'm3', budget_vnd: 10_000_000n, sales_vnd: 15_000_000n }), 0n),
    ];
    expect(totalsOf(films)).toEqual({
      productionCostVnd: 160_000_000,
      revenueVnd: 105_000_000,
      commissionVnd: 9_000_000,
      profitVnd: -64_000_000,
      costedMovies: 2,
    });
  });
});

describe('FilmFinanceService', () => {
  it("adds the studios' commission per film and the Monthly plan as the platform's own revenue", async () => {
    const { service, source } = setup(
      [row({ signed_vnd: 100_000n, sales_vnd: 50_000n }), row({ movie_id: 'm2', sales_vnd: 1_000n })],
      [
        { period: '2026-12', vnd: 30_000n, payments: 3 },
        { period: '2026-11', vnd: 20_000n, payments: 2 },
      ],
      [sales('m1', 40_000n, 0n, 20), sales('m1', 10_000n, 5_000n, 30), sales('gone', 9_000n, 0n, 50)],
    );

    const report = await service.films();

    expect(source.episodes).toHaveBeenCalledWith({ movieId: undefined });
    expect(report.films.map((f) => [f.movieId, f.commissionVnd, f.profitVnd])).toEqual([
      ['m1', 9_500, -59_500],
      ['m2', 0, 1_000],
    ]);
    expect(report.planMonths).toEqual([
      { period: '2026-12', revenueVnd: 30_000, payments: 3 },
      { period: '2026-11', revenueVnd: 20_000, payments: 2 },
    ]);
    expect(report.totals).toMatchObject({ profitVnd: -58_500, planRevenueVnd: 50_000, platformProfitVnd: -8_500 });
  });

  it('leaves out films taken off for good or deleted, counts paid plans only, in Vietnamese months', async () => {
    const { service, prisma } = setup([]);
    await service.films();
    const [films] = prisma.$queryRaw.mock.calls[0] as [{ sql: string }];
    const [plans] = prisma.$queryRaw.mock.calls[1] as [{ sql: string }];
    expect(films.sql).toContain("mp.status NOT IN ('REMOVED', 'DELETED')");
    expect(films.sql).toContain("h.milestone_status IS DISTINCT FROM 'SUPERSEDED'");
    expect(films.sql).toContain('(signed.vnd + COALESCE(forfeited.vnd, 0))::bigint AS signed_vnd');
    expect(plans.sql).toContain("WHERE sc.status = 'PAID'");
    expect(plans.sql).toContain("AT TIME ZONE 'Asia/Ho_Chi_Minh'");
  });

  it('reads one film with its commission, or null once it left the finance tab', async () => {
    const { service, prisma, source } = setup([row({ sales_vnd: 5_000n })], [], [sales('m1', 5_000n, 0n, 10)]);
    prisma.$queryRaw
      .mockReset()
      .mockResolvedValueOnce([row({ sales_vnd: 5_000n })])
      .mockResolvedValueOnce([]);

    await expect(service.film('m1')).resolves.toMatchObject({ movieId: 'm1', revenueVnd: 5_000, commissionVnd: 500 });
    const [query] = prisma.$queryRaw.mock.calls[0] as [{ sql: string; values: unknown[] }];
    expect(query.sql).toContain('AND m.id = ?::uuid');
    expect(query.values).toEqual(['m1']);
    expect(source.episodes).toHaveBeenCalledWith({ movieId: 'm1' });
    await expect(service.film('gone')).resolves.toBeNull();
  });
});
