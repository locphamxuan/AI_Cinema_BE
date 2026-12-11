import { NotFoundException } from '@nestjs/common';
import { RecommendationIndexStatus } from '@prisma/client';
import type { AppConfig } from 'src/config/app-config';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { MovieEmbeddingJob } from './movie-embedding.job';
import { MOVIE_EMBEDDING_JOB, type MovieEmbeddingService } from './movie-embedding.service';

type SweepHandler = () => Promise<void>;

const config = {
  recommendationAi: { mode: 'off', sweepMs: 600000 },
  support: { aiEmbeddingModel: 'embed-model', aiEmbeddingDimensions: 768 },
} as unknown as AppConfig;

function buildJob() {
  const db = {
    movie: { findMany: jest.fn(), findUnique: jest.fn() },
    movieEmbedding: { findMany: jest.fn() },
    userTasteProfile: { count: jest.fn().mockResolvedValue(3) },
  };
  const service = {
    indexMovie: jest.fn().mockResolvedValue('indexed'),
    markFailed: jest.fn().mockResolvedValue(undefined),
  };
  const queue = {
    register: jest.fn(),
    every: jest.fn(),
    add: jest.fn().mockResolvedValue(undefined),
  };
  const job = new MovieEmbeddingJob(
    db as unknown as PrismaService,
    service as unknown as MovieEmbeddingService,
    queue as unknown as JobQueue,
    config,
  );
  return { db, service, queue, job };
}

describe('MovieEmbeddingJob', () => {
  it('registers the index job and the sweep schedule on module init', () => {
    const { queue, job } = buildJob();

    job.onModuleInit();

    expect(queue.register).toHaveBeenCalledWith(MOVIE_EMBEDDING_JOB, expect.any(Function), expect.any(Object));
    expect(queue.every).toHaveBeenCalledWith('recommendation.movie.sweep', 600000, expect.any(Function));
  });

  it('queues every LISTED movie for the backfill', async () => {
    const { db, queue, job } = buildJob();
    db.movie.findMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);

    await expect(job.reindexAll()).resolves.toEqual({ total: 2, queued: 2 });
    expect(queue.add).toHaveBeenCalledTimes(2);
    expect(queue.add).toHaveBeenCalledWith(MOVIE_EMBEDDING_JOB, { movieId: 'a' }, 'movie-a');
  });

  it('reports queued=false instead of throwing when the queue refuses a job', async () => {
    const { queue, job } = buildJob();
    queue.add.mockRejectedValue(new Error('redis down'));

    await expect(job.enqueue('a')).resolves.toBe(false);
  });

  it('404s reindex-one for an unknown movie', async () => {
    const { db, job } = buildJob();
    db.movie.findUnique.mockResolvedValue(null);

    await expect(job.reindexOne('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('counts ready/pending/failed/missing/stale over LISTED movies', async () => {
    const { db, job } = buildJob();
    const t0 = new Date('2026-12-01T00:00:00Z');
    const t1 = new Date('2026-12-02T00:00:00Z');
    db.movie.findMany.mockResolvedValue([
      { id: 'a', updatedAt: t0 },
      { id: 'b', updatedAt: t0 },
      { id: 'c', updatedAt: t0 },
      { id: 'd', updatedAt: t0 },
    ]);
    db.movieEmbedding.findMany.mockResolvedValue([
      // Ready and current.
      {
        movieId: 'a',
        status: RecommendationIndexStatus.READY,
        embeddingModel: 'embed-model',
        dimensions: 768,
        updatedAt: t1,
      },
      // Ready but built by another model: stale.
      {
        movieId: 'b',
        status: RecommendationIndexStatus.READY,
        embeddingModel: 'old-model',
        dimensions: 768,
        updatedAt: t1,
      },
      {
        movieId: 'c',
        status: RecommendationIndexStatus.FAILED,
        embeddingModel: 'embed-model',
        dimensions: 768,
        updatedAt: t1,
      },
      // 'd' has no row: missing.
    ]);

    await expect(job.status()).resolves.toMatchObject({
      mode: 'off',
      embeddingModel: 'embed-model',
      listedMovies: 4,
      tasteProfiles: 3,
      ready: 2,
      pending: 0,
      failed: 1,
      missing: 1,
      stale: 1,
    });
  });

  it('sweep indexes missing, pending/failed and touched-after-indexing movies', async () => {
    const { db, service, queue, job } = buildJob();
    job.onModuleInit();
    const sweep = (queue.every.mock.calls as unknown[][])[0][2] as SweepHandler;

    db.movie.findMany.mockResolvedValue([{ id: 'missing-1' }]);
    db.movieEmbedding.findMany.mockResolvedValueOnce([{ movieId: 'failed-1' }]).mockResolvedValueOnce([
      {
        movieId: 'touched-1',
        updatedAt: new Date('2026-12-01T00:00:00Z'),
        movie: { updatedAt: new Date('2026-12-02T00:00:00Z') },
      },
      {
        movieId: 'fresh-1',
        updatedAt: new Date('2026-12-03T00:00:00Z'),
        movie: { updatedAt: new Date('2026-12-01T00:00:00Z') },
      },
    ]);

    await sweep();

    expect(service.indexMovie).toHaveBeenCalledTimes(3);
    expect(service.indexMovie).toHaveBeenCalledWith('missing-1');
    expect(service.indexMovie).toHaveBeenCalledWith('failed-1');
    expect(service.indexMovie).toHaveBeenCalledWith('touched-1');
    expect(service.indexMovie).not.toHaveBeenCalledWith('fresh-1');
  });
});
