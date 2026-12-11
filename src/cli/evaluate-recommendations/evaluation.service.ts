import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { isAdult } from 'src/modules/identity/auth/credentials';
import { loadCandidates, loadPopularity, type CandidateMovie } from 'src/modules/recommendation/recommendation-catalog';
import { buildTaste, type ProgressRow } from 'src/modules/recommendation/recommendation-taste';
import { AiRerankerService } from 'src/modules/recommendation/ai/ai-reranker.service';
import {
  aggregatePositiveSignals,
  DAY_MS,
  type ProgressByMovie,
} from 'src/modules/recommendation/ai/taste-profile.signals';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { aggregateModeMetrics, type ModeMetrics } from './metrics';
import {
  applyFullRerank,
  rankClassicForHoldout,
  rankEmbeddingsForHoldout,
  type Dataset,
  type Holdout,
} from './evaluation.ranking';

export type EvaluationMode = 'classic' | 'embeddings' | 'full';

export interface EvaluationOptions {
  modes: EvaluationMode[];
  limit: number;
  minSignals?: number;
  fullLimit?: number;
}

export interface EvaluationReport {
  generatedAt: string;
  eligibleUsers: number;
  usersEvaluated: number;
  candidates: number;
  modes: Partial<Record<EvaluationMode, ModeMetrics>>;
  notes: string[];
}

const genreNames = (movie: CandidateMovie): string[] => movie.genres.map((item) => item.genre.name);

function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const group = grouped.get(key(row)) ?? [];
    group.push(row);
    grouped.set(key(row), group);
  }
  return grouped;
}

/**
 * Offline temporal-holdout evaluation (plan §11.1), read-only against the current database:
 * for each member with enough positive signals, the latest positive movie is hidden as ground
 * truth and every ranking is rebuilt from earlier data only. Modes: `classic` (current rule
 * scoring), `embeddings` (semantic recall + hybrid + MMR in memory), `full` (embeddings plus
 * the live LLM re-ranker, sampled). Latencies are offline compute time, not API latency.
 */
@Injectable()
export class EvaluationService {
  private readonly logger = new Logger(EvaluationService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly reranker: AiRerankerService,
  ) {}

  async evaluate(options: EvaluationOptions): Promise<EvaluationReport> {
    const data = await this.loadDataset();
    const holdouts = this.buildHoldouts(data, options.minSignals ?? 5);
    const selected = holdouts.slice(0, options.limit);
    this.logger.log(
      `Evaluating ${selected.length} of ${holdouts.length} eligible members over ${data.candidates.length} candidates (modes: ${options.modes.join(', ')})`,
    );

    const modes: EvaluationReport['modes'] = {};
    for (const mode of options.modes) {
      const users = mode === 'full' ? selected.slice(0, options.fullLimit ?? 50) : selected;
      const positions: number[] = [];
      const top10: string[][] = [];
      const top10Genres: string[][] = [];
      const fallbacks: boolean[] = [];
      const latenciesMs: number[] = [];
      for (const holdout of users) {
        const startedAt = performance.now();
        const { ranked, fallback } = await this.rank(mode, holdout, data);
        latenciesMs.push(performance.now() - startedAt);
        positions.push(ranked.findIndex((item) => item.movie.id === holdout.groundTruthId) + 1);
        top10.push(ranked.slice(0, 10).map((item) => item.movie.id));
        top10Genres.push(ranked.slice(0, 10).flatMap((item) => genreNames(item.movie)));
        fallbacks.push(fallback);
      }
      modes[mode] = aggregateModeMetrics({
        positions,
        top10,
        top10Genres,
        fallbacks,
        latenciesMs,
        catalogSize: data.candidates.length,
      });
    }

    return {
      generatedAt: new Date().toISOString(),
      eligibleUsers: holdouts.length,
      usersEvaluated: selected.length,
      candidates: data.candidates.length,
      modes,
      notes: [
        ...(data.candidates.length === 0 || selected.length === 0
          ? [
              'INSUFFICIENT DATA: the database has no LISTED candidates and/or no member with enough positive signals, so all metrics are 0 — seed a catalog with viewing history (and backfill embeddings) before drawing rollout conclusions.',
            ]
          : []),
        'Temporal holdout: latest positive signal per member is ground truth; rankings use only earlier data.',
        'Classic preferences use declared genres only (the blended runtime preference cannot be rebuilt as-of the holdout).',
        'Embeddings vectors/tags come from the current movie_embeddings table; latencies are offline compute time.',
        ...(options.modes.includes('full')
          ? [`Full mode evaluated on a sample of ${options.fullLimit ?? 50} members (LLM cost control).`]
          : []),
      ],
    };
  }

  private async rank(mode: EvaluationMode, holdout: Holdout, data: Dataset) {
    if (mode === 'classic') return { ranked: rankClassicForHoldout(holdout, data), fallback: false };
    const embeddings = rankEmbeddingsForHoldout(holdout, data, this.config.recommendationAi);
    if (mode === 'embeddings') return embeddings;
    return {
      ranked: await applyFullRerank(embeddings.ranked, holdout, this.config.recommendationAi, this.reranker),
      fallback: embeddings.fallback,
    };
  }

  private buildHoldouts(data: Dataset, minSignals: number): Holdout[] {
    const now = new Date();
    const userIds = new Set([...data.likesByUser.keys(), ...data.savedByUser.keys(), ...data.progressByUser.keys()]);
    const holdouts: Holdout[] = [];

    for (const userId of userIds) {
      const likes = data.likesByUser.get(userId) ?? [];
      const saved = data.savedByUser.get(userId) ?? [];
      const progressRows = data.progressByUser.get(userId) ?? [];
      const byMovie = new Map<string, ProgressByMovie>();
      for (const item of progressRows) {
        const group = byMovie.get(item.movieId) ?? { movieId: item.movieId, at: item.at, rows: [] };
        group.at = group.at > item.at ? group.at : item.at;
        group.rows.push(item.row);
        byMovie.set(item.movieId, group);
      }
      const signals = aggregatePositiveSignals(
        likes.map((l) => ({ movieId: l.movieId, at: l.at })),
        saved.map((s) => ({ movieId: s.movieId, at: s.at })),
        [...byMovie.values()],
        now,
      );
      const groundTruth = signals[0];
      if (!groundTruth) continue;
      const recentCount = signals.filter((s) => s.at.getTime() >= groundTruth.at.getTime() - 90 * DAY_MS).length;
      if (recentCount < minSignals) continue;

      const remainingSignals = signals.filter((s) => s.movieId !== groundTruth.movieId && s.at <= groundTruth.at);
      const remainingLikes = likes.filter((l) => l.movieId !== groundTruth.movieId && l.at <= groundTruth.at);
      const remainingSaved = saved.filter((s) => s.movieId !== groundTruth.movieId && s.at <= groundTruth.at);
      const remainingProgress = progressRows.filter((p) => p.at <= groundTruth.at);
      const seen = new Set<string>([
        ...remainingSignals.map((s) => s.movieId),
        ...remainingLikes.map((l) => l.movieId),
        ...remainingSaved.map((s) => s.movieId),
        ...remainingProgress.map((p) => p.movieId),
      ]);
      seen.delete(groundTruth.movieId);

      const declared = new Map<string, number>();
      for (const pref of data.declaredByUser.get(userId) ?? []) {
        if (pref.at > groundTruth.at) continue;
        const name = data.genreNameById.get(pref.genreId);
        if (name) declared.set(name, 1);
      }

      holdouts.push({
        userId,
        adult: data.adultByUser.get(userId) ?? false,
        groundTruthId: groundTruth.movieId,
        at: groundTruth.at,
        signals: remainingSignals,
        seen,
        declared,
        taste: buildTaste(
          remainingLikes.map((l) => l.movie),
          remainingProgress.map((p) => p.row),
          remainingSaved.map((s) => s.movie),
        ),
      });
    }
    return holdouts.sort((a, b) => b.at.getTime() - a.at.getTime());
  }

  private async loadDataset(): Promise<Dataset> {
    const MOVIE_TASTE = { select: { id: true, genres: { select: { genre: { select: { name: true } } } } } } as const;
    const [candidates, popularity, likes, saved, progress, preferences, genres, users, embeddingRows] =
      await Promise.all([
        loadCandidates(this.prisma),
        loadPopularity(this.prisma),
        this.prisma.movieLike.findMany({
          select: { userId: true, movieId: true, createdAt: true, movie: { select: MOVIE_TASTE.select } },
        }),
        this.prisma.savedMovie.findMany({
          select: { userId: true, movieId: true, createdAt: true, movie: { select: MOVIE_TASTE.select } },
        }),
        this.prisma.watchProgress.findMany({
          select: {
            userId: true,
            updatedAt: true,
            positionSeconds: true,
            durationSeconds: true,
            completed: true,
            rewatchCount: true,
            episode: {
              select: {
                movieId: true,
                targetDurationSeconds: true,
                movie: { select: MOVIE_TASTE.select },
              },
            },
          },
        }),
        this.prisma.userGenrePreference.findMany({ select: { userId: true, genreId: true, updatedAt: true } }),
        this.prisma.genre.findMany({ select: { id: true, name: true } }),
        this.prisma.user.findMany({ select: { id: true, dateOfBirth: true } }),
        this.prisma.$queryRaw<{ movieId: string; embedding: string }[]>(Prisma.sql`
        SELECT "movie_id"::text AS "movieId", "embedding"::text AS "embedding"
        FROM "movie_embeddings"
        WHERE "status" = 'READY' AND "embedding_model" = ${this.config.support.aiEmbeddingModel} AND "embedding" IS NOT NULL
      `),
      ]);

    const vectors = new Map<string, number[]>();
    for (const row of embeddingRows) {
      const vector = parseVector(row.embedding, this.config.support.aiEmbeddingDimensions);
      if (vector) vectors.set(row.movieId, vector);
    }

    return {
      candidates,
      popularity,
      vectors,
      likesByUser: mapValues(
        groupBy(likes, (l) => l.userId),
        (rows) => rows.map((l) => ({ movieId: l.movieId, at: l.createdAt, movie: l.movie })),
      ),
      savedByUser: mapValues(
        groupBy(saved, (s) => s.userId),
        (rows) => rows.map((s) => ({ movieId: s.movieId, at: s.createdAt, movie: s.movie })),
      ),
      progressByUser: mapValues(
        groupBy(progress, (p) => p.userId),
        (rows) =>
          rows.map((p) => ({
            movieId: p.episode.movieId,
            at: p.updatedAt,
            row: {
              positionSeconds: p.positionSeconds,
              durationSeconds: p.durationSeconds,
              completed: p.completed,
              rewatchCount: p.rewatchCount,
              episode: { targetDurationSeconds: p.episode.targetDurationSeconds, movie: p.episode.movie },
            } satisfies ProgressRow,
          })),
      ),
      declaredByUser: mapValues(
        groupBy(preferences, (p) => p.userId),
        (rows) => rows.map((p) => ({ genreId: p.genreId, at: p.updatedAt })),
      ),
      genreNameById: new Map(genres.map((g) => [g.id, g.name])),
      adultByUser: new Map(users.map((u) => [u.id, !!u.dateOfBirth && isAdult(u.dateOfBirth)])),
    };
  }
}

function parseVector(text: string | null, dimensions: number): number[] | null {
  if (!text) return null;
  const values = text.trim().replace(/^\[/, '').replace(/\]$/, '').split(',').map(Number);
  return values.length === dimensions && values.every(Number.isFinite) ? values : null;
}

function mapValues<K, V, U>(map: Map<K, V[]>, fn: (values: V[]) => U[]): Map<K, U[]> {
  const out = new Map<K, U[]>();
  for (const [key, values] of map) out.set(key, fn(values));
  return out;
}
