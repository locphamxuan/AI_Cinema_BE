import { ConflictException } from '@nestjs/common';
import { MovieProjectType, ProjectStatus } from '@prisma/client';
import { assertFormatChange } from './project-format';

function tx(project: { status: ProjectStatus; scriptCompletedAt: Date | null }, episodesPerSeason: number[]) {
  return {
    $queryRaw: jest.fn().mockResolvedValue([]),
    movieProject: { findUniqueOrThrow: jest.fn().mockResolvedValue(project) },
    season: { findMany: jest.fn().mockResolvedValue(episodesPerSeason.map((episodes) => ({ _count: { episodes } }))) },
  };
}

const OPEN = { status: ProjectStatus.DRAFT, scriptCompletedAt: null };

describe('assertFormatChange', () => {
  it('lets a planned series become a film of several seasons', async () => {
    await expect(
      assertFormatChange(tx(OPEN, [4]) as never, 'p1', MovieProjectType.MULTI_SEASON),
    ).resolves.toBeUndefined();
  });

  it('lets a project with nothing planned take any format', async () => {
    await expect(
      assertFormatChange(tx(OPEN, []) as never, 'p1', MovieProjectType.FEATURE_FILM),
    ).resolves.toBeUndefined();
  });

  it('refuses a format the planned seasons or episodes do not fit', async () => {
    await expect(
      assertFormatChange(tx(OPEN, [2, 3]) as never, 'p1', MovieProjectType.EPISODIC_SERIES),
    ).rejects.toMatchObject({
      response: { details: { reason: 'SEASONS_NOT_ALLOWED' } },
    });
    await expect(assertFormatChange(tx(OPEN, [3]) as never, 'p1', MovieProjectType.FEATURE_FILM)).rejects.toMatchObject(
      {
        response: { details: { reason: 'EPISODES_NOT_ALLOWED' } },
      },
    );
  });

  it('refuses once the script is completed, since the contract scope is fixed', async () => {
    const locked = tx({ status: ProjectStatus.DRAFT, scriptCompletedAt: new Date() }, [1]);
    await expect(assertFormatChange(locked as never, 'p1', MovieProjectType.EPISODIC_SERIES)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});
