import { TasteProfileStrategy } from '@prisma/client';
import type { AppConfig } from 'src/config/app-config';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import type { ProgressRow } from '../recommendation-taste';
import {
  aggregatePositiveSignals,
  centroidOf,
  decayWeight,
  enqueueTasteRefresh,
  tasteSignalStamp,
  TasteProfileService,
  TASTE_PROFILE_JOB,
} from './taste-profile.service';

const NOW = new Date('2026-12-10T00:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 3600 * 1000);
const at = (movieId: string, days: number) => ({ movieId, at: daysAgo(days) });

const progressRow = (movieId: string, overrides: Partial<ProgressRow> = {}): ProgressRow => ({
  positionSeconds: 600,
  durationSeconds: 1000,
  completed: false,
  rewatchCount: 0,
  episode: { targetDurationSeconds: 1000, movie: { id: movieId, genres: [] } },
  ...overrides,
});

describe('aggregatePositiveSignals', () => {
  it('resolves finished/engaged from watching, saved only when unwatched, like above all', () => {
    const signals = aggregatePositiveSignals(
      [at('liked-dropped', 1), at('liked', 2)],
      [at('saved', 3), at('saved-dropped', 3), at('liked', 9)],
      [
        {
          movieId: 'finished',
          at: daysAgo(1),
          rows: [progressRow('finished', { completed: true, positionSeconds: 1000 })],
        },
        { movieId: 'engaged', at: daysAgo(1), rows: [progressRow('engaged', { positionSeconds: 600 })] },
        { movieId: 'liked-dropped', at: daysAgo(1), rows: [progressRow('liked-dropped', { positionSeconds: 300 })] },
        { movieId: 'saved-dropped', at: daysAgo(1), rows: [progressRow('saved-dropped', { positionSeconds: 300 })] },
      ],
      NOW,
    );

    expect(signals).toEqual([
      { movieId: 'finished', kind: 'FINISHED', at: daysAgo(1) },
      { movieId: 'engaged', kind: 'ENGAGED', at: daysAgo(1) },
      { movieId: 'liked-dropped', kind: 'LIKED', at: daysAgo(1) },
      { movieId: 'liked', kind: 'LIKED', at: daysAgo(2) },
      { movieId: 'saved', kind: 'SAVED', at: daysAgo(3) },
    ]);
  });

  it('drops signals older than the window', () => {
    expect(aggregatePositiveSignals([at('old', 181)], [], [], NOW)).toEqual([]);
    expect(aggregatePositiveSignals([at('edge', 180)], [], [], NOW)).toHaveLength(1);
  });
});

describe('decayWeight', () => {
  it('halves the weight every half-life and never boosts future signals', () => {
    expect(decayWeight(1, 0, 45)).toBe(1);
    expect(decayWeight(1, 45 * 24 * 3600 * 1000, 45)).toBeCloseTo(0.5);
    expect(decayWeight(0.8, 90 * 24 * 3600 * 1000, 45)).toBeCloseTo(0.2);
    expect(decayWeight(1, -1000, 45)).toBe(1);
  });
});

describe('centroidOf', () => {
  it('normalises each vector and the weighted sum to unit length', () => {
    expect(centroidOf([{ vector: [3, 4], weight: 1 }])).toEqual([0.6, 0.8]);
    const mixed = centroidOf([
      { vector: [1, 0], weight: 1 },
      { vector: [0, 2], weight: 1 },
    ])!;
    expect(mixed[0]).toBeCloseTo(Math.SQRT1_2);
    expect(mixed[1]).toBeCloseTo(Math.SQRT1_2);
  });

  it('weights entries and skips zero/invalid vectors', () => {
    const centroid = centroidOf([
      { vector: [1, 0], weight: 1 },
      { vector: [0, 1], weight: 0.5 },
      { vector: [0, 0], weight: 1 },
    ])!;
    expect(centroid[0]).toBeGreaterThan(centroid[1]);
    expect(centroidOf([])).toBeNull();
    expect(centroidOf([{ vector: [0, 0], weight: 1 }])).toBeNull();
  });
});

describe('tasteSignalStamp', () => {
  it('changes with any component', () => {
    const base = { likes: 1, saves: 2, lastWatchAt: NOW, lastPreferenceAt: null };
    const stamp = tasteSignalStamp(base);
    expect(tasteSignalStamp(base)).toBe(stamp);
    expect(tasteSignalStamp({ ...base, likes: 2 })).not.toBe(stamp);
    expect(tasteSignalStamp({ ...base, lastWatchAt: daysAgo(1) })).not.toBe(stamp);
    expect(tasteSignalStamp({ ...base, lastPreferenceAt: NOW })).not.toBe(stamp);
  });
});

describe('enqueueTasteRefresh', () => {
  it('never throws when the queue refuses the job', async () => {
    const queue = { add: jest.fn().mockRejectedValue(new Error('redis down')) };
    const logger = { warn: jest.fn() };

    await expect(enqueueTasteRefresh(queue, 'u1', logger as never)).resolves.toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

const DIMENSIONS = 3;

function buildService() {
  const db = {
    movieLike: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    savedMovie: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    watchProgress: {
      findMany: jest.fn().mockResolvedValue([]),
      aggregate: jest.fn().mockResolvedValue({ _max: { updatedAt: null } }),
    },
    userGenrePreference: {
      findMany: jest.fn().mockResolvedValue([]),
      aggregate: jest.fn().mockResolvedValue({ _max: { updatedAt: null } }),
    },
    userTasteProfile: { findUnique: jest.fn().mockResolvedValue(null) },
    movie: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  const queue = { add: jest.fn().mockResolvedValue(undefined) };
  const config = {
    support: { aiEmbeddingModel: 'embed-model', aiEmbeddingDimensions: DIMENSIONS },
    recommendationAi: { profileTtlSeconds: 86400, profileHalfLifeDays: 45 },
  } as unknown as AppConfig;
  const service = new TasteProfileService(db as unknown as PrismaService, config, queue as unknown as JobQueue);
  return { db, queue, service };
}

const persistedValues = (db: ReturnType<typeof buildService>['db']) =>
  ((db.$executeRaw.mock.calls as unknown[][])[0][0] as { values: unknown[] }).values;

describe('TasteProfileService.refresh', () => {
  it('builds the behaviour centroid with time decay applied', async () => {
    const { db, service } = buildService();
    db.movieLike.count.mockResolvedValue(2);
    db.movieLike.findMany.mockResolvedValue([
      { movieId: 'fresh', createdAt: NOW },
      { movieId: 'old', createdAt: daysAgo(45) },
    ]);
    db.$queryRaw.mockImplementation((query: { text: string }) => {
      if (query.text.includes('movie_embeddings')) {
        return [
          { movieId: 'fresh', embedding: '[0,1,0]', modelVersion: 'v1' },
          { movieId: 'old', embedding: '[1,0,0]', modelVersion: 'v1' },
        ];
      }
      return [];
    });

    const vector = await service.refresh('u1');

    // Fresh like weighs 1, the 45-day-old like weighs 0.5.
    expect(vector![0]).toBeCloseTo(0.4472136);
    expect(vector![1]).toBeCloseTo(0.8944272);
    expect(persistedValues(db)).toContain(TasteProfileStrategy.BEHAVIOUR);
  });

  it('cold-starts from the average of popular movies in the declared genres', async () => {
    const { db, service } = buildService();
    db.userGenrePreference.findMany.mockResolvedValue([{ genreId: 'g1' }]);
    db.movie.findMany.mockResolvedValue([{ id: 'pop1' }, { id: 'pop2' }]);
    db.$queryRaw.mockImplementation((...args: unknown[]) => {
      // loadPopularity uses a tagged template, loadMovieVectors a Prisma.sql fragment.
      const text = Array.isArray(args[0]) ? (args[0] as string[]).join(' ') : (args[0] as { text: string }).text;
      if (text.includes('episode_watch_stats')) {
        return [
          { movieId: 'pop1', total: BigInt(900) },
          { movieId: 'pop2', total: BigInt(100) },
        ];
      }
      if (text.includes('movie_embeddings')) {
        return [
          { movieId: 'pop1', embedding: '[1,0,0]', modelVersion: 'v1' },
          { movieId: 'pop2', embedding: '[0,1,0]', modelVersion: 'v1' },
        ];
      }
      return [];
    });

    const vector = await service.refresh('u1');

    expect(vector![0]).toBeCloseTo(Math.SQRT1_2);
    expect(vector![1]).toBeCloseTo(Math.SQRT1_2);
    expect(persistedValues(db)).toContain(TasteProfileStrategy.DECLARED_GENRES);
  });

  it('stores a null POPULARITY profile when there is nothing to build from', async () => {
    const { db, service } = buildService();

    await expect(service.refresh('u1')).resolves.toBeNull();
    expect(persistedValues(db)).toContain(TasteProfileStrategy.POPULARITY);
  });
});

describe('TasteProfileService.getTasteVector', () => {
  const stampFor = (likes: number) => tasteSignalStamp({ likes, saves: 0, lastWatchAt: null, lastPreferenceAt: null });

  it('serves a fresh stored vector without refreshing', async () => {
    const { db, queue, service } = buildService();
    db.movieLike.count.mockResolvedValue(1);
    db.userTasteProfile.findUnique.mockResolvedValue({
      signalStamp: stampFor(1),
      embeddingModel: 'embed-model',
      computedAt: new Date(),
    });
    db.$queryRaw.mockResolvedValue([{ embedding: '[0,3,4]', embeddingModel: 'embed-model' }]);

    await expect(service.getTasteVector('u1')).resolves.toEqual([0, 0.6, 0.8]);
    expect(queue.add).not.toHaveBeenCalled();
    expect(db.movieLike.findMany).not.toHaveBeenCalled();
  });

  it('serves the stale vector at once and queues a refresh (stale-while-revalidate)', async () => {
    const { db, queue, service } = buildService();
    db.movieLike.count.mockResolvedValue(2);
    db.userTasteProfile.findUnique.mockResolvedValue({
      signalStamp: stampFor(1),
      embeddingModel: 'embed-model',
      computedAt: new Date(),
    });
    db.$queryRaw.mockResolvedValue([{ embedding: '[1,0,0]', embeddingModel: 'embed-model' }]);

    await expect(service.getTasteVector('u1')).resolves.toEqual([1, 0, 0]);
    expect(queue.add).toHaveBeenCalledWith(TASTE_PROFILE_JOB, { userId: 'u1' }, 'taste-u1');
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it('computes inline when the member has no profile yet', async () => {
    const { db, service } = buildService();
    db.movieLike.count.mockResolvedValue(1);
    db.movieLike.findMany.mockResolvedValue([{ movieId: 'm1', createdAt: new Date() }]);
    db.$queryRaw.mockImplementation((query: { text: string }) => {
      if (query.text.includes('movie_embeddings')) {
        return [{ movieId: 'm1', embedding: '[1,0,0]', modelVersion: 'v1' }];
      }
      return [];
    });

    await expect(service.getTasteVector('u1')).resolves.toEqual([1, 0, 0]);
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
  });
});
