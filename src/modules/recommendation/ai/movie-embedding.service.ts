import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma, RecommendationIndexStatus, type MovieProjectType } from '@prisma/client';
import { createHash } from 'node:crypto';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { EMBEDDING_CLIENT, type EmbeddingClient } from 'src/infrastructure/ai/llm-client';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { JobQueue } from 'src/infrastructure/queue/job-queue.service';

/** BullMQ/inline job that (re)builds one movie's semantic vector. */
export const MOVIE_EMBEDDING_JOB = 'recommendation.movie.index';

/** Synopsis characters fed to the embedding model; the rest of the text stays whole. */
const SYNOPSIS_LIMIT = 1200;

/** The catalog fields that make up a movie's embedding text. Deliberately excludes business
 * attributes (accessType, ageRating, popularity): those are filters, not taste, and feeding
 * them to the model would bias the vector. */
export interface EmbeddableMovie {
  title: string;
  synopsis?: string | null;
  releaseYear?: number | null;
  projectType?: MovieProjectType | null;
  genres: string[];
}

export type MovieEmbeddingOutcome = 'indexed' | 'unchanged' | 'missing' | 'failed';

interface EmbeddingMeta {
  contentHash: string;
  embeddingModel: string;
  dimensions: number;
}

function normalize(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * The normalised text embedded for a movie (plan §5.1): title, genres, release year, content
 * type and a truncated synopsis, one labelled field per line. Whitespace is collapsed but
 * Vietnamese diacritics are kept as-is for the multilingual embedding model.
 */
export function buildMovieEmbeddingText(movie: EmbeddableMovie): string {
  const lines = [`Tiêu đề: ${normalize(movie.title)}`];
  const genres = movie.genres.map(normalize).filter(Boolean);
  if (genres.length) lines.push(`Thể loại: ${genres.join(', ')}`);
  if (movie.releaseYear != null) lines.push(`Năm phát hành: ${movie.releaseYear}`);
  if (movie.projectType) lines.push(`Loại nội dung: ${movie.projectType}`);
  const synopsis = movie.synopsis ? normalize(movie.synopsis).slice(0, SYNOPSIS_LIMIT) : '';
  if (synopsis) lines.push(`Tóm tắt: ${synopsis}`);
  return lines.join('\n');
}

/** sha256 of the embedding text bound to the model and vector width that produced it:
 * a change in any of the three is exactly when the stored vector stops being current. */
export function movieContentHash(text: string, model: string, dimensions: number): string {
  return createHash('sha256').update(`${text}|${model}|${dimensions}`).digest('hex');
}

/**
 * Builds and stores the semantic vector of a movie (plan §5.1, Phase 2). Idempotent: when the
 * stored row is READY and its hash still matches the current text/model/dimensions, the provider
 * is not called again. A provider failure marks the row FAILED but keeps any previous vector,
 * so semantic recall can keep serving it while the sweep retries.
 */
@Injectable()
export class MovieEmbeddingService {
  private readonly logger = new Logger(MovieEmbeddingService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() @Inject(EMBEDDING_CLIENT) private readonly embeddings: EmbeddingClient | null,
  ) {}

  private get embeddingModel(): string {
    return this.embeddings?.model ?? this.config.support.aiEmbeddingModel;
  }

  private get dimensions(): number {
    return this.config.support.aiEmbeddingDimensions;
  }

  /** Indexes one movie; returns what happened instead of throwing for the missing/not-configured cases. */
  async indexMovie(movieId: string): Promise<MovieEmbeddingOutcome> {
    const movie = await this.loadMovie(movieId);
    if (!movie) return 'missing';

    const meta: EmbeddingMeta = {
      contentHash: movieContentHash(buildMovieEmbeddingText(movie), this.embeddingModel, this.dimensions),
      embeddingModel: this.embeddingModel,
      dimensions: this.dimensions,
    };

    const existing = await this.prisma.movieEmbedding.findUnique({
      where: { movieId },
      select: { status: true, contentHash: true, embeddingModel: true, dimensions: true, indexedAt: true },
    });
    if (
      existing?.status === RecommendationIndexStatus.READY &&
      existing.contentHash === meta.contentHash &&
      existing.embeddingModel === meta.embeddingModel &&
      existing.dimensions === meta.dimensions &&
      existing.indexedAt
    ) {
      return 'unchanged';
    }

    if (!this.embeddings) {
      await this.markFailed(movieId, new Error('Embedding provider is not configured'), meta);
      return 'failed';
    }

    try {
      const text = buildMovieEmbeddingText(movie);
      const vectors = await this.embeddings.embed([text]);
      const vector = vectors[0];
      if (vectors.length !== 1 || !vector || vector.length !== meta.dimensions) {
        throw new Error(
          `Embedding provider returned ${vectors.length} vector(s) of length ${vector?.length ?? 0}, expected 1 of length ${meta.dimensions}`,
        );
      }
      await this.upsertReady(movieId, vector, meta, this.embeddings.modelVersion ?? null);
      this.logger.log(`Indexed movie ${movieId} with ${meta.embeddingModel}`);
      return 'indexed';
    } catch (error) {
      await this.markFailed(movieId, error, meta);
      throw error;
    }
  }

  /**
   * Records a FAILED row without touching any stored vector or the hash/model that vector was
   * built from, so a later retry still sees the old vector as the current READY one only when
   * its status says so. With no row yet, a FAILED row carries the pending hash/model.
   */
  async markFailed(movieId: string, error: unknown, meta?: EmbeddingMeta): Promise<void> {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
    const existing = await this.prisma.movieEmbedding.findUnique({
      where: { movieId },
      select: { movieId: true },
    });
    if (existing) {
      await this.prisma.movieEmbedding.updateMany({
        where: { movieId },
        data: { status: RecommendationIndexStatus.FAILED, lastError: message },
      });
    } else if (meta) {
      await this.prisma.movieEmbedding.create({
        data: { movieId, status: RecommendationIndexStatus.FAILED, lastError: message, ...meta },
      });
    }
    this.logger.warn(`Movie embedding ${movieId} failed: ${message}`);
  }

  private async loadMovie(movieId: string): Promise<EmbeddableMovie | null> {
    const movie = await this.prisma.movie.findUnique({
      where: { id: movieId },
      select: {
        title: true,
        synopsis: true,
        releaseYear: true,
        genres: { select: { genre: { select: { name: true } } }, orderBy: { genre: { name: 'asc' } } },
        project: { select: { projectType: true } },
      },
    });
    if (!movie) return null;
    return {
      title: movie.title,
      synopsis: movie.synopsis,
      releaseYear: movie.releaseYear,
      projectType: movie.project?.projectType ?? null,
      genres: movie.genres.map((row) => row.genre.name),
    };
  }

  /**
   * Prisma cannot write the `Unsupported("vector")` column, so the READY row goes in with one
   * parameterised INSERT ... ON CONFLICT and a `::vector` cast (same pattern as the support
   * knowledge chunks).
   */
  private async upsertReady(
    movieId: string,
    vector: number[],
    meta: EmbeddingMeta,
    modelVersion: string | null,
  ): Promise<void> {
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO "movie_embeddings"
        ("movie_id", "embedding", "status", "content_hash", "embedding_model", "model_version",
         "dimensions", "last_error", "indexed_at", "updated_at")
      VALUES
        (${movieId}::uuid, ${toVectorLiteral(vector)}::vector, 'READY', ${meta.contentHash},
         ${meta.embeddingModel}, ${modelVersion}, ${meta.dimensions}, NULL,
         CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT ("movie_id") DO UPDATE SET
        "embedding" = EXCLUDED."embedding",
        "status" = 'READY',
        "content_hash" = EXCLUDED."content_hash",
        "embedding_model" = EXCLUDED."embedding_model",
        "model_version" = EXCLUDED."model_version",
        "dimensions" = EXCLUDED."dimensions",
        "last_error" = NULL,
        "indexed_at" = CURRENT_TIMESTAMP,
        "updated_at" = CURRENT_TIMESTAMP
    `);
  }
}

function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(',')}]`;
}

/**
 * Queues the embedding (re)build of one movie. Never throws: a refused enqueue is logged and
 * the periodic sweep picks the movie up later, so callers (publish/update hooks) can fire and
 * forget without failing their own operation.
 */
export async function enqueueMovieEmbedding(
  queue: Pick<JobQueue, 'add'>,
  movieId: string | null,
  logger: Logger,
): Promise<boolean> {
  if (!movieId) return false;
  try {
    await queue.add(MOVIE_EMBEDDING_JOB, { movieId }, `movie-${movieId}`);
    return true;
  } catch (error) {
    logger.warn(`Could not enqueue movie embedding for ${movieId}: ${(error as Error).message}`);
    return false;
  }
}
