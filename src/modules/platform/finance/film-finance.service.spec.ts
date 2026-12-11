import { FilmFinanceService, financeOf, totalsOf } from './film-finance.service';

const row = (over: Partial<Parameters<typeof financeOf>[0]> = {}) => ({
  movie_id: 'm1',
  title: 'Mưa Sài Gòn',
  studio_name: 'Studio A',
  created_at: new Date('2026-10-01T00:00:00Z'),
  cost_vnd: 0n,
  sales_vnd: 0n,
  refund_vnd: 0n,
  plan_vnd: 0n,
  share_vnd: 0n,
  ...over,
});

describe('financeOf', () => {
  it('takes refunds off episode sales and adds the Monthly-plan share to the revenue', () => {
    const film = financeOf(
      row({ cost_vnd: 150_000_000n, sales_vnd: 92_000_000n, refund_vnd: 2_000_000n, plan_vnd: 30_000_000n }),
    );
    expect(film).toMatchObject({
      episodeSalesVnd: 90_000_000,
      refundedVnd: 2_000_000,
      planShareVnd: 30_000_000,
      revenueVnd: 120_000_000,
      profitVnd: -30_000_000,
      studioName: 'Studio A',
    });
  });

  it("takes the studios' finalized revenue share off the profit", () => {
    const film = financeOf(row({ cost_vnd: 10_000_000n, sales_vnd: 20_000_000n, share_vnd: 4_000_000n }));
    expect(film).toMatchObject({ revenueVnd: 20_000_000, studioShareVnd: 4_000_000, profitVnd: 6_000_000 });
  });

  it('has no profit to speak of without cost or revenue', () => {
    expect(financeOf(row())).toMatchObject({ profitVnd: 0, revenueVnd: 0 });
  });
});

describe('totalsOf', () => {
  it('sums both revenue sources and the profit', () => {
    const films = [
      financeOf(row({ cost_vnd: 150_000_000n, sales_vnd: 92_000_000n, refund_vnd: 2_000_000n, plan_vnd: 30_000_000n })),
      financeOf(row({ movie_id: 'm2' })),
      financeOf(row({ movie_id: 'm3', cost_vnd: 10_000_000n, sales_vnd: 15_000_000n })),
    ];
    expect(totalsOf(films)).toEqual({
      productionCostVnd: 160_000_000,
      episodeSalesVnd: 105_000_000,
      planShareVnd: 30_000_000,
      revenueVnd: 135_000_000,
      studioShareVnd: 0,
      profitVnd: -25_000_000,
      costedMovies: 2,
    });
  });

  it('has nothing to sum while no film was costed or earned', () => {
    expect(totalsOf([])).toMatchObject({ profitVnd: 0, costedMovies: 0 });
  });
});

describe('FilmFinanceService', () => {
  it('reports the running month and the last month already shared', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([row({ cost_vnd: 1_000n })]),
      revenueAllocation: { findFirst: jest.fn().mockResolvedValue({ period: '2026-10' }) },
    };
    const report = await new FilmFinanceService(prisma as never).films(new Date('2026-11-22T03:00:00Z'));
    expect(report).toMatchObject({ currentPeriod: '2026-11', lastSharedPeriod: '2026-10' });
    expect(report.films).toHaveLength(1);
    expect(prisma.revenueAllocation.findFirst).toHaveBeenCalledWith({
      orderBy: { period: 'desc' },
      select: { period: true },
    });
  });

  it('leaves out films taken off the platform for good or deleted (03/12/2026)', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      revenueAllocation: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    await new FilmFinanceService(prisma as never).films();
    const [query] = prisma.$queryRaw.mock.calls[0] as [{ sql: string }];
    expect(query.sql).toContain("mp.status NOT IN ('REMOVED', 'DELETED')");
    expect(query.sql).toContain("st.status <> 'DRAFT'");
  });

  it('reads one film, or null once it left the finance tab', async () => {
    const prisma = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([row({ sales_vnd: 5_000n })])
        .mockResolvedValueOnce([]),
    };
    const service = new FilmFinanceService(prisma as never);
    await expect(service.film('m1')).resolves.toMatchObject({ movieId: 'm1', revenueVnd: 5_000 });
    const [query] = prisma.$queryRaw.mock.calls[0] as [{ sql: string; values: unknown[] }];
    expect(query.sql).toContain('AND m.id = ?::uuid');
    expect(query.values).toEqual(['m1']);
    await expect(service.film('gone')).resolves.toBeNull();
  });

  it('has no shared month before the first allocation', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      revenueAllocation: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const report = await new FilmFinanceService(prisma as never).films();
    expect(report.lastSharedPeriod).toBeNull();
    expect(report.totals.revenueVnd).toBe(0);
  });
});
