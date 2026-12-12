import { StudioMilestoneStatus } from '@prisma/client';
import { ContractValueService, earnedValueOf } from './contract-value.service';

const contract = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  round: 1,
  createdAt: new Date('2026-12-01'),
  costVnd: 200_000_000n,
  commissionPercent: 20,
  handoff: { milestoneStatus: StudioMilestoneStatus.DELIVERED, forfeitedVnd: 0n },
  studio: { id: 's1', name: 'Studio A' },
  project: { id: 'p1', movie: { title: 'Mưa Sài Gòn' } },
  ...over,
});

function setup(
  contracts: unknown[],
  total: { movieId: string; n: number }[],
  approved: { movieId: string; n: number }[],
) {
  const rows = (list: { movieId: string; n: number }[]) =>
    list.map((r) => ({ movieId: r.movieId, _count: { _all: r.n } }));
  const prisma = {
    contract: { findMany: jest.fn().mockResolvedValue(contracts) },
    episode: { groupBy: jest.fn().mockResolvedValueOnce(rows(total)).mockResolvedValueOnce(rows(approved)) },
  };
  return { prisma, service: new ContractValueService(prisma as never) };
}

describe('earnedValueOf', () => {
  it('is the contract value, or the forfeited part once the studio was replaced', () => {
    expect(earnedValueOf({ costVnd: 900n, handoff: null })).toBe(900n);
    expect(earnedValueOf({ costVnd: null, handoff: null })).toBe(0n);
    expect(
      earnedValueOf({
        costVnd: 900n,
        handoff: { milestoneStatus: StudioMilestoneStatus.SUPERSEDED, forfeitedVnd: 300n },
      }),
    ).toBe(300n);
  });
});

describe('ContractValueService', () => {
  it('earns the value once the Content Manager approved every episode of the film', async () => {
    const { service, prisma } = setup(
      [contract(), contract({ id: 'c2', project: { id: 'p2', movie: { title: 'Phim B' } } })],
      [
        { movieId: 'p1', n: 2 },
        { movieId: 'p2', n: 3 },
      ],
      [
        { movieId: 'p1', n: 2 },
        { movieId: 'p2', n: 1 },
      ],
    );

    const values = await service.values('s1');

    expect((prisma.contract.findMany.mock.calls as unknown[][])[0][0]).toMatchObject({
      where: { status: 'SIGNED', studioId: 's1', project: { status: { notIn: ['REMOVED', 'DELETED'] } } },
    });
    expect(values.map((v) => [v.id, v.approvedEpisodes, v.totalEpisodes, v.earned])).toEqual([
      ['c1', 2, 2, true],
      ['c2', 1, 3, false],
    ]);
    expect(values[0]).not.toHaveProperty('handoff');
    expect(values[0].valueVnd).toBe(200_000_000n);
  });

  it('earns a replaced studio its forfeited part at once, and nothing for a film without episodes', async () => {
    const replaced = contract({ handoff: { milestoneStatus: StudioMilestoneStatus.SUPERSEDED, forfeitedVnd: 5n } });
    const empty = contract({ id: 'c3', project: { id: 'p3', movie: { title: 'Rỗng' } } });
    const { service } = setup([replaced, empty], [{ movieId: 'p1', n: 2 }], []);

    const [first, second] = await service.values();

    expect(first).toMatchObject({ replaced: true, valueVnd: 5n, earned: true });
    expect(second).toMatchObject({ totalEpisodes: 0, earned: false });
  });

  it('reads no episode when there is no signed contract', async () => {
    const { service, prisma } = setup([], [], []);
    await expect(service.values()).resolves.toEqual([]);
    expect(prisma.episode.groupBy).not.toHaveBeenCalled();
  });
});
