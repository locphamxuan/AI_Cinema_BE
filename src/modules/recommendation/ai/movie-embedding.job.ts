import { Inject, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { RecommendationIndexStatus } from '@prisma/client';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { LISTED } from '../recommendation-catalog';
import { enqueueMovieEmbedding, MOVIE_EMBEDDING_JOB, MovieEmbeddingService } from './movie-embedding.service';

/** Movies indexed per sweep step; the sweep repeats every RECOMMENDATION_AI_SWEEP_MS. */
const SWEEP_BATCH = 20;

/** Ops snapshot of the movie-embedding index (admin status endpoint, plan §6.2). */
export interface MovieEmbeddingStatus {
  mode: AppConfig['recommendationAi']['mode'];
  embeddingModel: string;
  dimensions: number;
  listedMovies: number;
  tasteProfiles: number;
  ready: number;
  pending: number;
  failed: number;
  missing: number;
  stale: number;
}

interface MovieIndexJobData {
  movieId: string;
}

/**
 * Background indexing of movie embeddings (plan §8.1): one job per movie, deduped by a stable
 * job id, plus a sweep that picks up movies with no row, rows left PENDING/FAILED, and READY
 * rows whose movie was touched after indexing. The sweep is the safety net for hooks that
 * fired while Redis was down; the service itself dedupes by content hash, so a duplicate run
 * costs a database read, not a provider call.
 */
@Injectable()
export class MovieEmbeddingJob implements OnModuleInit {
  private readonly logger = new Logger(MovieEmbeddingJob.name);
  private readonly running = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly embeddings: MovieEmbeddingService,
    private readonly queue: JobQueue,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    this.queue.register<MovieIndexJobData>(MOVIE_EMBEDDING_JOB, ({ movieId }) => this.indexOne(movieId), {
      attempts: 3,
      backoffMs: 10_000,
      onFailed: ({ movieId }, error) => this.embeddings.markFailed(movieId, error),
    });
    this.queue.every('recommendation.movie.sweep', this.config.recommendationAi.sweepMs, () => this.sweep());
  }

  /** Queue one movie for (re)indexing; false when the queue refused it (sweep will retry). */
  async enqueue(movieId: string): Promise<boolean> {
    return enqueueMovieEmbedding(this.queue, movieId, this.logger);
  }

  /** Queue every LISTED movie (the Phase 2 backfill and the admin reindex-all endpoint). */
  async reindexAll(): Promise<{ total: number; queued: number }> {
    const movies = await this.prisma.movie.findMany({
      where: LISTED,
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    let queued = 0;
    for (const { id } of movies) {
      if (await this.enqueue(id)) queued += 1;
    }
    return { total: movies.length, queued };
  }

  /** Queue a single movie by id (admin debug endpoint). */
  async reindexOne(movieId: string): Promise<{ movieId: string; queued: boolean }> {
    const movie = await this.prisma.movie.findUnique({ where: { id: movieId }, select: { id: true } });
    if (!movie) throw new NotFoundException('Movie not found');
    return { movieId, queued: await this.enqueue(movieId) };
  }

  /** Counts over LISTED movies only: rows for not-yet-listed movies do not inflate the index. */
  async status(): Promise<MovieEmbeddingStatus> {
    const listed = await this.prisma.movie.findMany({
      where: LISTED,
      select: { id: true, updatedAt: true },
    });
    const touchedAt = new Map(listed.map((movie) => [movie.id, movie.updatedAt]));
    const rows = listed.length
      ? await this.prisma.movieEmbedding.findMany({
          where: { movieId: { in: listed.map((movie) => movie.id) } },
          select: { movieId: true, status: true, embeddingModel: true, dimensions: true, updatedAt: true },
        })
      : [];

    let ready = 0;
    let pending = 0;
    let failed = 0;
    let stale = 0;
    for (const row of rows) {
      if (row.status === RecommendationIndexStatus.READY) {
        ready += 1;
        const touched = touchedAt.get(row.movieId);
        if (
          row.embeddingModel !== this.config.support.aiEmbeddingModel ||
          row.dimensions !== this.config.support.aiEmbeddingDimensions ||
          (touched && touched > row.updatedAt)
        ) {
          stale += 1;
        }
      } else if (row.status === RecommendationIndexStatus.PENDING) {
        pending += 1;
      } else {
        failed += 1;
      }
    }

    return {
      mode: this.config.recommendationAi.mode,
      embeddingModel: this.config.support.aiEmbeddingModel,
      dimensions: this.config.support.aiEmbeddingDimensions,
      listedMovies: listed.length,
      tasteProfiles: await this.prisma.userTasteProfile.count(),
      ready,
      pending,
      failed,
      missing: listed.length - rows.length,
      stale,
    };
  }

  private async indexOne(movieId: string): Promise<void> {
    if (this.running.has(movieId)) return;
    this.running.add(movieId);
    try {
      await this.embeddings.indexMovie(movieId);
    } finally {
      this.running.delete(movieId);
    }
  }

  private async sweep(): Promise<void> {
    const seen = new Set<string>();
    const index = async (movieId: string) => {
      if (seen.has(movieId)) return;
      seen.add(movieId);
      try {
        await this.indexOne(movieId);
      } catch {
        // Already marked FAILED by the service; the next sweep retries it.
      }
    };

    // Listed movies with no embedding row yet (backfill, seeded data, missed hooks).
    const missing = await this.prisma.movie.findMany({
      where: { ...LISTED, embedding: { is: null } },
      select: { id: true },
      orderBy: { updatedAt: 'asc' },
      take: SWEEP_BATCH,
    });
    for (const { id } of missing) await index(id);

    // Rows a previous run left behind.
    const pending = await this.prisma.movieEmbedding.findMany({
      where: { status: { in: [RecommendationIndexStatus.PENDING, RecommendationIndexStatus.FAILED] } },
      select: { movieId: true },
      orderBy: { updatedAt: 'asc' },
      take: SWEEP_BATCH,
    });
    for (const { movieId } of pending) await index(movieId);

    // READY rows whose movie was touched after indexing (the hash check in the service
    // decides whether the provider really needs a call).
    const touched = await this.prisma.movieEmbedding.findMany({
      where: { status: RecommendationIndexStatus.READY },
      select: { movieId: true, updatedAt: true, movie: { select: { updatedAt: true } } },
      orderBy: { movie: { updatedAt: 'desc' } },
      take: SWEEP_BATCH,
    });
    for (const row of touched) {
      if (row.movie.updatedAt > row.updatedAt) await index(row.movieId);
    }
  }
}
