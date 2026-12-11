import { paginate, type PaginateQuery } from '@nestarc/pagination';
import { EpisodeStatus, Prisma, MovieProjectType } from '@prisma/client';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { REMOVED_NOTICE, REVISION_NOTICE } from 'src/modules/catalog/episode-visibility';
import { TASTE_PROFILE_JOB } from 'src/modules/recommendation/ai/taste-profile.service';
import { historyItem, WatchProgressService } from './watch-progress.service';

jest.mock('@nestarc/pagination', () => ({ paginate: jest.fn() }));

describe('WatchProgressService', () => {
  const paginateMock = paginate as jest.MockedFunction<typeof paginate>;
  const prisma = {
    watchProgress: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
  };
  const queue = { add: jest.fn().mockResolvedValue(undefined) };
  const service = new WatchProgressService(prisma as unknown as PrismaService, queue as unknown as JobQueue);

  beforeEach(() => {
    jest.clearAllMocks();
    queue.add.mockResolvedValue(undefined);
  });

  it('answers blank when the episode was never opened (step 8)', async () => {
    prisma.watchProgress.findUnique.mockResolvedValue(null);
    await expect(service.progress('u-1', 'ep-1')).resolves.toMatchObject({
      episodeId: 'ep-1',
      found: false,
      positionSeconds: 0,
      completed: false,
    });
  });

  it('returns the saved position (step 9)', async () => {
    prisma.watchProgress.findUnique.mockResolvedValue({
      positionSeconds: 320,
      durationSeconds: 1200,
      completed: false,
      completedAt: null,
      lastWatchedAt: new Date(),
    });
    await expect(service.progress('u-1', 'ep-1')).resolves.toMatchObject({
      found: true,
      positionSeconds: 320,
      completed: false,
    });
  });

  it('creates the row on first save and never un-completes (step 20)', async () => {
    prisma.watchProgress.findUnique.mockResolvedValueOnce(null);
    await service.save('u-1', 'ep-1', {
      positionSeconds: 100,
      durationSeconds: 1200,
      completed: false,
      at: new Date(),
    });
    expect(prisma.watchProgress.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ userId: 'u-1', completed: false }) }),
    );

    prisma.watchProgress.findUnique.mockResolvedValue({
      id: 'wp-1',
      completed: true,
      completedAt: new Date('2026-10-14T00:00:00.000Z'),
    });
    await service.save('u-1', 'ep-1', { positionSeconds: 10, durationSeconds: 1200, completed: false, at: new Date() });
    expect(prisma.watchProgress.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          completed: true,
          completedAt: new Date('2026-10-14T00:00:00.000Z'),
        }),
      }),
    );
  });

  it('applies the update when two tabs race the first insert (P3-1)', async () => {
    const at = new Date('2026-10-21T10:00:00.000Z');
    prisma.watchProgress.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'wp-1', completed: true, completedAt: new Date('2026-10-20T00:00:00.000Z') });
    prisma.watchProgress.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    await service.save('u-1', 'ep-1', {
      positionSeconds: 120,
      durationSeconds: 1200,
      completed: false,
      at,
    });

    expect(prisma.watchProgress.update).toHaveBeenCalledWith({
      where: { id: 'wp-1' },
      data: expect.objectContaining({
        positionSeconds: 120,
        completed: true,
        completedAt: new Date('2026-10-20T00:00:00.000Z'),
        lastWatchedAt: at,
      }),
    });
  });

  it('still fails on a create error that is not a unique violation (P3-1)', async () => {
    prisma.watchProgress.findUnique.mockResolvedValue(null);
    prisma.watchProgress.create.mockRejectedValueOnce(new Error('database is down'));

    await expect(
      service.save('u-1', 'ep-1', { positionSeconds: 10, durationSeconds: 1200, completed: false, at: new Date() }),
    ).rejects.toThrow('database is down');
    expect(prisma.watchProgress.update).not.toHaveBeenCalled();
  });

  it('queues a taste refresh when an episode completes, not on ordinary heartbeats', async () => {
    const at = new Date();
    prisma.watchProgress.findUnique.mockResolvedValue({
      id: 'wp-1',
      completed: false,
      completedAt: null,
      rewatchCount: 0,
      positionSeconds: 100,
      durationSeconds: 1200,
    });

    await service.save('u-1', 'ep-1', { positionSeconds: 200, durationSeconds: 1200, completed: false, at });
    expect(queue.add).not.toHaveBeenCalled();

    await service.save('u-1', 'ep-1', { positionSeconds: 1200, durationSeconds: 1200, completed: true, at });
    expect(queue.add).toHaveBeenCalledWith(TASTE_PROFILE_JOB, { userId: 'u-1' }, 'taste-u-1');
  });

  it('queues a taste refresh once when watching crosses 80%, not again above it', async () => {
    const at = new Date();
    prisma.watchProgress.findUnique
      .mockResolvedValueOnce({
        id: 'wp-1',
        completed: false,
        completedAt: null,
        rewatchCount: 0,
        positionSeconds: 900,
        durationSeconds: 1200,
      })
      .mockResolvedValueOnce({
        id: 'wp-1',
        completed: false,
        completedAt: null,
        rewatchCount: 0,
        positionSeconds: 1000,
        durationSeconds: 1200,
      });

    await service.save('u-1', 'ep-1', { positionSeconds: 1000, durationSeconds: 1200, completed: false, at });
    expect(queue.add).toHaveBeenCalledTimes(1);

    await service.save('u-1', 'ep-1', { positionSeconds: 1100, durationSeconds: 1200, completed: false, at });
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it('saves a stop point on the caller transaction in one upsert, never touching completion', async () => {
    const tx = { watchProgress: { upsert: jest.fn() } };
    const at = new Date('2026-10-28T10:00:00.000Z');

    await service.saveStopPoint(tx as never, 'u-1', 'ep-1', { positionSeconds: 40, durationSeconds: 600, at });

    expect(tx.watchProgress.upsert).toHaveBeenCalledWith({
      where: { userId_episodeId: { userId: 'u-1', episodeId: 'ep-1' } },
      create: expect.objectContaining({ userId: 'u-1', episodeId: 'ep-1', positionSeconds: 40, completed: false }),
      update: { positionSeconds: 40, durationSeconds: 600, lastWatchedAt: at },
    });
    expect(prisma.watchProgress.create).not.toHaveBeenCalled();
  });

  describe('history query (P3-5)', () => {
    it('selects only the columns the page reads, and leaves out episodes removed from the platform', async () => {
      paginateMock.mockResolvedValueOnce({ data: [] } as never);

      await service.history('u-1', {} as PaginateQuery);

      expect(paginateMock).toHaveBeenCalledWith(
        {},
        prisma.watchProgress,
        expect.objectContaining({
          where: {
            userId: 'u-1',
            episode: { OR: [{ status: EpisodeStatus.PUBLISHED }, { revisionStartedAt: { not: null } }] },
          },
          select: ['id', 'positionSeconds', 'durationSeconds', 'completed', 'lastWatchedAt'],
          relations: {
            episode: {
              select: {
                id: true,
                title: true,
                episodeNumber: true,
                season: { select: { seasonNumber: true, episodes: { select: { episodeNumber: true } } } },
                thumbnailUrl: true,
                movieId: true,
                status: true,
                revisionStartedAt: true,
                movie: { select: { title: true, posterUrl: true, project: { select: { projectType: true } } } },
              },
            },
          },
        }),
      );
    });
  });

  describe('history availability (P3-4)', () => {
    const row = (overrides: { status?: EpisodeStatus; revisionStartedAt?: Date | null } = {}) => ({
      positionSeconds: 320,
      durationSeconds: 1200,
      completed: false,
      lastWatchedAt: new Date('2026-10-15T10:00:00.000Z'),
      episode: {
        id: 'ep-1',
        title: 'Tập 1',
        episodeNumber: 5,
        season: { seasonNumber: 3, episodes: [{ episodeNumber: 4 }, { episodeNumber: 5 }] },
        thumbnailUrl: null,
        movieId: 'm-1',
        status: overrides.status ?? EpisodeStatus.PUBLISHED,
        revisionStartedAt: overrides.revisionStartedAt ?? null,
        movie: { title: 'Phim', posterUrl: null, project: { projectType: MovieProjectType.MULTI_SEASON } },
      },
    });

    it('names the season and the number within it, as the viewer counts', () => {
      expect(historyItem(row())).toMatchObject({
        episodeNumber: 5,
        seasonNumber: 3,
        numberInSeason: 2,
        projectType: MovieProjectType.MULTI_SEASON,
      });
    });

    it('leaves a published episode openable', () => {
      expect(historyItem(row())).toMatchObject({ available: true, removed: false, notice: null });
    });

    it('flags an episode under revision with the maintenance notice', () => {
      expect(historyItem(row({ revisionStartedAt: new Date() }))).toMatchObject({
        available: false,
        removed: false,
        notice: REVISION_NOTICE,
      });
    });

    it('flags an episode taken down for good as removed', () => {
      expect(historyItem(row({ status: EpisodeStatus.UNPUBLISHED }))).toMatchObject({
        available: false,
        removed: true,
        notice: REMOVED_NOTICE,
      });
    });
  });
});
