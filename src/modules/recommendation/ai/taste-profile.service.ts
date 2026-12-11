import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma, TasteProfileStrategy } from '@prisma/client';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { LISTED, loadPopularity } from '../recommendation-catalog';
import type { ProgressRow } from '../recommendation-taste';
import {
  aggregatePositiveSignals,
  centroidOf,
  DAY_MS,
  decayWeight,
  enqueueTasteRefresh,
  normalizeVector,
  POSITIVE_SIGNAL_WEIGHT,
  tasteSignalStamp,
  TASTE_WINDOW_DAYS,
} from './taste-profile.signals';
import type { PositiveTasteSignal, ProgressByMovie } from './taste-profile.signals';

export {
  aggregatePositiveSignals,
  centroidOf,
  decayWeight,
  normalizeVector,
  POSITIVE_SIGNAL_WEIGHT,
  tasteSignalStamp,
  TASTE_MAX_MOVIES,
  TASTE_WINDOW_DAYS,
} from './taste-profile.signals';
export type { PositiveSignalKind, PositiveTasteSignal, ProgressByMovie } from './taste-profile.signals';
export { enqueueTasteRefresh, TASTE_PROFILE_JOB } from './taste-profile.signals';

interface StoredVector {
  vector: number[];
  modelVersion: string | null;
}

/**
 * The member's taste vector (plan §5.2, Phase 3): a time-decayed centroid of liked/saved/finished
 * movie vectors, a declared-genre cold start, otherwise none. Reads are stale-while-revalidate —
 * a stale vector is served at once and a refresh queued; no vector at all computes inline.
 * Rebuilds only combine stored vectors, never call the provider.
 */
@Injectable()
export class TasteProfileService {
  private readonly logger = new Logger(TasteProfileService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly queue: JobQueue,
  ) {}

  private get embeddingModel(): string {
    return this.config.support.aiEmbeddingModel;
  }

  private get dimensions(): number {
    return this.config.support.aiEmbeddingDimensions;
  }

  /** The member's current taste vector, refreshing in the background when it went stale. */
  async getTasteVector(userId: string): Promise<number[] | null> {
    const stamp = await this.signalStamp(userId);
    const row = await this.prisma.userTasteProfile.findUnique({
      where: { userId },
      select: { signalStamp: true, embeddingModel: true, computedAt: true },
    });
    const fresh =
      !!row &&
      row.signalStamp === stamp &&
      row.embeddingModel === this.embeddingModel &&
      !!row.computedAt &&
      Date.now() - row.computedAt.getTime() <= this.config.recommendationAi.profileTtlSeconds * 1000;
    if (fresh) return this.loadStoredVector(userId);

    const stale = row ? await this.loadStoredVector(userId) : null;
    if (stale) {
      void enqueueTasteRefresh(this.queue, userId, this.logger);
      return stale;
    }
    return this.refresh(userId, stamp);
  }

  /** Rebuilds and stores the profile; returns the new vector (null when no strategy yields one). */
  async refresh(userId: string, knownStamp?: string): Promise<number[] | null> {
    const now = new Date();
    const stamp = knownStamp ?? (await this.signalStamp(userId));
    const signals = await this.positiveSignals(userId, now);
    const vectors = await this.loadMovieVectors(signals.map((signal) => signal.movieId));

    const entries = signals.flatMap((signal) => {
      const stored = vectors.get(signal.movieId);
      if (!stored) return [];
      const ageMs = now.getTime() - signal.at.getTime();
      const weight = decayWeight(
        POSITIVE_SIGNAL_WEIGHT[signal.kind],
        ageMs,
        this.config.recommendationAi.profileHalfLifeDays,
      );
      return [{ vector: stored.vector, weight }];
    });

    let vector = centroidOf(entries);
    let strategy: TasteProfileStrategy = TasteProfileStrategy.BEHAVIOUR;
    let signalCount = entries.length;
    let modelVersion = firstModelVersion(vectors);

    if (!vector) {
      const declared = await this.declaredGenreIds(userId);
      if (declared.length) {
        const cold = await this.loadMovieVectors(await this.topPopularMovieIds(declared, 20));
        vector = centroidOf([...cold.values()].map((stored) => ({ vector: stored.vector, weight: 1 })));
        if (vector) {
          strategy = TasteProfileStrategy.DECLARED_GENRES;
          signalCount = cold.size;
          modelVersion = firstModelVersion(cold);
        }
      }
    }
    if (!vector) {
      strategy = TasteProfileStrategy.POPULARITY;
      signalCount = 0;
      modelVersion = null;
    }

    await this.persist(userId, { vector, strategy, signalStamp: stamp, signalCount, modelVersion });
    this.logger.log(`Refreshed taste profile ${userId}: ${strategy} (${signalCount} signals)`);
    return vector;
  }

  private async positiveSignals(userId: string, now: Date): Promise<PositiveTasteSignal[]> {
    const since = new Date(now.getTime() - TASTE_WINDOW_DAYS * DAY_MS);
    const [likes, saved, progress] = await Promise.all([
      this.prisma.movieLike.findMany({ where: { userId }, select: { movieId: true, createdAt: true } }),
      this.prisma.savedMovie.findMany({ where: { userId }, select: { movieId: true, createdAt: true } }),
      this.prisma.watchProgress.findMany({
        where: { userId, updatedAt: { gte: since } },
        select: {
          positionSeconds: true,
          durationSeconds: true,
          completed: true,
          rewatchCount: true,
          updatedAt: true,
          episode: { select: { movieId: true, targetDurationSeconds: true } },
        },
      }),
    ]);

    const byMovie = new Map<string, ProgressByMovie>();
    for (const row of progress) {
      const group = byMovie.get(row.episode.movieId) ?? {
        movieId: row.episode.movieId,
        at: row.updatedAt,
        rows: [] as ProgressRow[],
      };
      group.at = group.at > row.updatedAt ? group.at : row.updatedAt;
      group.rows.push({
        positionSeconds: row.positionSeconds,
        durationSeconds: row.durationSeconds,
        completed: row.completed,
        rewatchCount: row.rewatchCount,
        episode: {
          targetDurationSeconds: row.episode.targetDurationSeconds,
          movie: { id: row.episode.movieId, genres: [] },
        },
      });
      byMovie.set(row.episode.movieId, group);
    }

    return aggregatePositiveSignals(
      likes.map((row) => ({ movieId: row.movieId, at: row.createdAt })),
      saved.map((row) => ({ movieId: row.movieId, at: row.createdAt })),
      [...byMovie.values()],
      now,
    );
  }

  private async signalStamp(userId: string): Promise<string> {
    const [likes, saves, watch, preference] = await Promise.all([
      this.prisma.movieLike.count({ where: { userId } }),
      this.prisma.savedMovie.count({ where: { userId } }),
      this.prisma.watchProgress.aggregate({ where: { userId }, _max: { updatedAt: true } }),
      this.prisma.userGenrePreference.aggregate({ where: { userId }, _max: { updatedAt: true } }),
    ]);
    return tasteSignalStamp({
      likes,
      saves,
      lastWatchAt: watch._max.updatedAt,
      lastPreferenceAt: preference._max.updatedAt,
    });
  }

  private async declaredGenreIds(userId: string): Promise<string[]> {
    const rows = await this.prisma.userGenrePreference.findMany({
      where: { userId, genre: { archivedAt: null } },
      select: { genreId: true },
      orderBy: { preferenceScore: 'desc' },
    });
    return rows.map((row) => row.genreId);
  }

  private async topPopularMovieIds(genreIds: string[], limit: number): Promise<string[]> {
    const [movies, popularity] = await Promise.all([
      this.prisma.movie.findMany({
        where: { ...LISTED, genres: { some: { genreId: { in: genreIds } } } },
        select: { id: true },
      }),
      loadPopularity(this.prisma),
    ]);
    return movies
      .map((movie) => movie.id)
      .sort((a, b) => (popularity.get(b) ?? 0) - (popularity.get(a) ?? 0))
      .slice(0, limit);
  }

  /** Stored READY movie vectors for the current model, parsed back to plain arrays. */
  private async loadMovieVectors(movieIds: string[]): Promise<Map<string, StoredVector>> {
    const vectors = new Map<string, StoredVector>();
    if (!movieIds.length) return vectors;
    const rows = await this.prisma.$queryRaw<{ movieId: string; embedding: string; modelVersion: string | null }[]>(
      Prisma.sql`
        SELECT "movie_id"::text AS "movieId", "embedding"::text AS "embedding", "model_version" AS "modelVersion"
        FROM "movie_embeddings"
        WHERE "status" = 'READY' AND "embedding_model" = ${this.embeddingModel}
          AND "movie_id" IN (${Prisma.join(movieIds.map((id) => Prisma.sql`${id}::uuid`))})
      `,
    );
    for (const row of rows) {
      const vector = this.parseVector(row.embedding);
      if (vector) vectors.set(row.movieId, { vector, modelVersion: row.modelVersion });
    }
    return vectors;
  }

  private async loadStoredVector(userId: string): Promise<number[] | null> {
    const rows = await this.prisma.$queryRaw<{ embedding: string; embeddingModel: string | null }[]>(
      Prisma.sql`
        SELECT "embedding"::text AS "embedding", "embedding_model" AS "embeddingModel"
        FROM "user_taste_profiles"
        WHERE "user_id" = ${userId}::uuid AND "embedding" IS NOT NULL
        LIMIT 1
      `,
    );
    const row = rows[0];
    if (!row || row.embeddingModel !== this.embeddingModel) return null;
    const vector = this.parseVector(row.embedding);
    return vector ? normalizeVector(vector) : null;
  }

  private parseVector(text: string | null): number[] | null {
    if (!text) return null;
    const values = text.trim().replace(/^\[/, '').replace(/\]$/, '').split(',').map(Number);
    return values.length === this.dimensions && values.every(Number.isFinite) ? values : null;
  }

  /** Prisma cannot write the `Unsupported("vector")` column: one parameterised upsert. */
  private async persist(
    userId: string,
    data: {
      vector: number[] | null;
      strategy: TasteProfileStrategy;
      signalStamp: string;
      signalCount: number;
      modelVersion: string | null;
    },
  ): Promise<void> {
    const embedding = data.vector ? Prisma.sql`${toVectorLiteral(data.vector)}::vector` : Prisma.sql`NULL`;
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO "user_taste_profiles"
        ("user_id", "embedding", "strategy", "signal_stamp", "signal_count", "embedding_model",
         "model_version", "computed_at", "updated_at")
      VALUES
        (${userId}::uuid, ${embedding}, ${data.strategy}::"TasteProfileStrategy", ${data.signalStamp},
         ${data.signalCount}, ${this.embeddingModel}, ${data.modelVersion}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT ("user_id") DO UPDATE SET
        "embedding" = EXCLUDED."embedding",
        "strategy" = EXCLUDED."strategy",
        "signal_stamp" = EXCLUDED."signal_stamp",
        "signal_count" = EXCLUDED."signal_count",
        "embedding_model" = EXCLUDED."embedding_model",
        "model_version" = EXCLUDED."model_version",
        "computed_at" = CURRENT_TIMESTAMP,
        "updated_at" = CURRENT_TIMESTAMP
    `);
  }
}

function firstModelVersion(vectors: Map<string, StoredVector>): string | null {
  for (const stored of vectors.values()) {
    if (stored.modelVersion) return stored.modelVersion;
  }
  return null;
}

function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(',')}]`;
}
