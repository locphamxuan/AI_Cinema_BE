import { CommissionSource } from './commission-source';

const ROW = {
  studio_id: 's1',
  studio_name: 'Studio A',
  contract_id: 'c1',
  commission_percent: 25,
  movie_id: 'm1',
  movie_title: 'Mưa Sài Gòn',
  episode_id: 'e1',
  episode_number: 3,
  season_number: 2,
  season_episode_number: 1,
  multi_season: true,
  episode_title: 'Tập 3',
  unlocks: 7,
  net_vnd: 60_000n,
};

describe('CommissionSource', () => {
  it('reads each episode of a signed contract with a commission, main Coins at the purchase rate', async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([ROW]) };

    const episodes = await new CommissionSource(prisma as never).episodes();

    expect(episodes).toEqual([
      {
        studioId: 's1',
        studioName: 'Studio A',
        contractId: 'c1',
        commissionPercent: 25,
        movieId: 'm1',
        movieTitle: 'Mưa Sài Gòn',
        episodeId: 'e1',
        episodeNumber: 3,
        seasonNumber: 2,
        seasonEpisodeNumber: 1,
        multiSeason: true,
        episodeTitle: 'Tập 3',
        unlockCount: 7,
        netVnd: 60_000n,
      },
    ]);
    const [query] = prisma.$queryRaw.mock.calls[0] as [{ sql: string; values: unknown[] }];
    expect(query.sql).toContain("status = 'SIGNED' AND commission_percent IS NOT NULL");
    expect(query.sql).toContain("mp.status NOT IN ('REMOVED', 'DELETED')");
    expect(query.sql).toContain("p.entry_type = 'EPISODE_PURCHASE'");
    expect(query.sql).toContain('ABS(r.main_amount)::bigint * p.rate_vnd');
    expect(query.sql).toContain('(s.vnd - COALESCE(r.vnd, 0))::bigint AS net_vnd');
    expect(query.sql).toContain('o.season_id = e.season_id AND o.episode_number <= e.episode_number');
    expect(query.values).toEqual([]);
  });

  it('narrows to one film and one studio, on the client it is given', async () => {
    const prisma = { $queryRaw: jest.fn() };
    const tx = { $queryRaw: jest.fn().mockResolvedValue([]) };

    await new CommissionSource(prisma as never).episodes({ movieId: 'm1', studioId: 's1' }, tx as never);

    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    const [query] = tx.$queryRaw.mock.calls[0] as [{ sql: string; values: unknown[] }];
    expect(query.sql).toContain('AND e.movie_id = ?::uuid');
    expect(query.sql).toContain('AND c.studio_id = ?::uuid');
    expect(query.values).toEqual(['m1', 's1']);
  });
});
