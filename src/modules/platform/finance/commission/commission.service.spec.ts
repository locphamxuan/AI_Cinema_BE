import { CommissionService } from './commission.service';

const SALES = {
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
  unlockCount: 5,
  grossVnd: 50_000n,
  refundVnd: 0n,
};

function setup() {
  const prisma = {};
  const source = { episodes: jest.fn().mockResolvedValue([SALES]) };
  const contracts = {
    values: jest.fn().mockResolvedValue([
      { valueVnd: 1_000n, earned: true },
      { valueVnd: 300n, earned: true },
      { valueVnd: 500n, earned: false },
    ]),
  };
  const service = new CommissionService(prisma as never, source as never, contracts as never);
  return { prisma, source, contracts, service };
}

describe('CommissionService', () => {
  it('reads every commission for the Admin, one studio or one film for the others', async () => {
    const { service, prisma, source } = setup();

    const films = await service.ledgers();
    await service.ledgers({ studioId: 's1' });
    await service.ledgers({ movieId: 'm1' });

    expect(source.episodes.mock.calls).toEqual([
      [{}, prisma],
      [{ studioId: 's1' }, prisma],
      [{ movieId: 'm1' }, prisma],
    ]);
    expect(films).toEqual([expect.objectContaining({ movieId: 'm1', commissionVnd: 10_000n })]);
  });

  it("sums the studio's commission and its contract values, earned or awaiting approval", async () => {
    const { service, contracts } = setup();

    await expect(service.summary('s1')).resolves.toEqual({
      commission: { netVnd: 50_000n, commissionVnd: 10_000n },
      contractValue: { earnedVnd: 1_300n, pendingVnd: 500n, contracts: 3 },
    });
    expect(contracts.values).toHaveBeenCalledWith('s1');
  });
});
