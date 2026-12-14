import { CommissionMonths, lastMonths } from './commission-months';

describe('CommissionMonths (14/12/2026)', () => {
  it('lists the last twelve months in Vietnam time, the current one last, across the new year', () => {
    // 31/12/2026 20:00 UTC is already 01/01/2027 in Vietnam.
    const months = lastMonths(new Date('2026-12-31T20:00:00Z'));
    expect(months).toHaveLength(12);
    expect(months[0]).toBe('2026-02');
    expect(months.at(-1)).toBe('2027-01');
  });

  it("reads one studio's months and fills the empty ones with zero", async () => {
    const prisma = {
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ period: '2026-12', unlocks: 4, net_vnd: 90_000n, commission_vnd: 18_000n }]),
    };
    const months = await new CommissionMonths(prisma as never).of('s1', new Date('2026-12-14T05:00:00Z'));

    expect(months).toHaveLength(12);
    expect(months.at(-1)).toEqual({ period: '2026-12', unlockCount: 4, netVnd: 90_000, commissionVnd: 18_000 });
    expect(months[0]).toEqual({ period: '2026-01', unlockCount: 0, netVnd: 0, commissionVnd: 0 });
    const [query] = prisma.$queryRaw.mock.calls[0] as [{ sql: string; values: unknown[] }];
    expect(query.sql).toContain("AT TIME ZONE 'Asia/Ho_Chi_Minh'");
    expect(query.sql).toContain("r.entry_type = 'REFUND'");
    expect(query.values).toEqual(['s1', '2026-01']);
  });
});
