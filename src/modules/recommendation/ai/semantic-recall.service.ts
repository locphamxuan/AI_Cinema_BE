import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Cosine similarity in [-1, 1]; 0 when either vector is empty or all-zero. */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (!normA || !normB) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** The 0..1 semantic score derived from a cosine (plan §5.3 clamps negative cosines to 0). */
export function semanticScoreOf(a: number[], b: number[]): number {
  return clamp01(cosineSimilarity(a, b));
}

/**
 * Maximal-marginal-relevance reordering (plan §5.5): repeatedly pick the candidate whose
 * relevance minus its similarity to the already-picked ones is highest. `isAllowed` is a soft
 * constraint hook (the per-primary-genre cap): candidates it rejects are skipped only while an
 * allowed alternative remains. lambda >= 1 turns diversity off and keeps the input order.
 */
export function mmrReorder<T>(
  items: T[],
  relevance: (item: T) => number,
  similarity: (a: T, b: T) => number,
  lambda: number,
  isAllowed?: (item: T, selected: T[]) => boolean,
): T[] {
  if (lambda >= 1 || items.length < 2) return [...items];
  const remaining = [...items];
  const selected: T[] = [];
  while (remaining.length) {
    let pool = remaining;
    if (isAllowed) {
      const allowed = remaining.filter((item) => isAllowed(item, selected));
      if (allowed.length) pool = allowed;
    }
    let best = pool[0];
    let bestValue = -Infinity;
    for (const item of pool) {
      const maxSimilarity = selected.reduce((max, other) => Math.max(max, similarity(item, other)), 0);
      const value = lambda * relevance(item) - (1 - lambda) * maxSimilarity;
      if (value > bestValue) {
        bestValue = value;
        best = item;
      }
    }
    selected.push(best);
    remaining.splice(remaining.indexOf(best), 1);
  }
  return selected;
}

/**
 * Semantic candidate recall over `movie_embeddings` (plan §5.3): the pgvector top-K by cosine
 * to a query vector, plus plain vector loading for the similar/after surfaces and MMR. The
 * playable/age rules are not repeated in SQL — callers intersect the recalled ids with the
 * candidate catalog, which already enforces them.
 */
@Injectable()
export class SemanticRecallService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private get embeddingModel(): string {
    return this.config.support.aiEmbeddingModel;
  }

  private get dimensions(): number {
    return this.config.support.aiEmbeddingDimensions;
  }

  /** Top-K READY movies for the current model by cosine to the taste vector, score clamped to 0..1. */
  async recallForTaste(tasteVector: number[], adult: boolean, limit?: number): Promise<Map<string, number>> {
    const topK = limit ?? this.config.recommendationAi.recallTopK;
    const scores = new Map<string, number>();
    if (!tasteVector.length || topK <= 0) return scores;
    const literal = toVectorLiteral(tasteVector);
    const rows = await this.prisma.$queryRaw<{ movieId: string; semanticScore: number }[]>(Prisma.sql`
      SELECT "movie_id"::text AS "movieId", 1 - ("embedding" <=> ${literal}::vector) AS "semanticScore"
      FROM "movie_embeddings" AS me
      JOIN "movies" AS m ON m."id" = me."movie_id"
      WHERE me."embedding_model" = ${this.embeddingModel}
        AND me."embedding" IS NOT NULL
        AND me."status" = 'READY'
        AND (${adult} OR m."age_rating" IS NULL OR m."age_rating" <> 'T18')
      ORDER BY me."embedding" <=> ${literal}::vector
      LIMIT ${topK}
    `);
    for (const row of rows) scores.set(row.movieId, clamp01(Number(row.semanticScore)));
    return scores;
  }

  /** Stored READY vectors (current model) for the given movies, as plain arrays. */
  async vectorsOf(movieIds: string[]): Promise<Map<string, number[]>> {
    const vectors = new Map<string, number[]>();
    const unique = [...new Set(movieIds)];
    if (!unique.length) return vectors;
    const rows = await this.prisma.$queryRaw<{ movieId: string; embedding: string }[]>(Prisma.sql`
      SELECT "movie_id"::text AS "movieId", "embedding"::text AS "embedding"
      FROM "movie_embeddings"
      WHERE "status" = 'READY' AND "embedding_model" = ${this.embeddingModel}
        AND "movie_id" IN (${Prisma.join(unique.map((id) => Prisma.sql`${id}::uuid`))})
    `);
    for (const row of rows) {
      const vector = this.parseVector(row.embedding);
      if (vector) vectors.set(row.movieId, vector);
    }
    return vectors;
  }

  private parseVector(text: string | null): number[] | null {
    if (!text) return null;
    const values = text.trim().replace(/^\[/, '').replace(/\]$/, '').split(',').map(Number);
    return values.length === this.dimensions && values.every(Number.isFinite) ? values : null;
  }
}

function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(',')}]`;
}
