import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import type { CandidateMovie } from '../recommendation-catalog';
import { genreAffinity, genreOverlap, reasonFor, type Taste, type TasteMovie } from '../recommendation-taste';
import { recommendationScore } from '../recommendation.scoring';
import { AiRerankerService } from './ai-reranker.service';
import {
  AFTER_AI_WEIGHTS,
  AFTER_SEMANTIC_BLEND,
  MMR_MAX_PER_PRIMARY_GENRE,
  MMR_POOL_SIZE,
  MMR_TOP_N,
  SIMILAR_AI_WEIGHTS,
} from './recommendation-ai.constants';
import { mmrReorder, SemanticRecallService, semanticScoreOf } from './semantic-recall.service';
import { TasteProfileService } from './taste-profile.service';

/** Caller controls for the recommendation facade (plan §6.1); `allowLlm` gates the Phase 5 re-ranker. */
export interface RecommendationRequestOptions {
  surface?: 'api' | 'home' | 'support' | 'warm';
  allowLlm?: boolean;
}

export interface AiRankedMovie {
  movie: CandidateMovie;
  score: number;
  semanticScore?: number;
  aiFallback: boolean;
  reason?: string | null;
  aiMode?: 'semantic' | 'rerank';
  aiRank?: number;
  aiModel?: string;
}

interface RankForYouInput {
  userId: string;
  adult: boolean;
  candidates: CandidateMovie[];
  taste: Taste;
  preferences: Map<string, number>;
  popularity: Map<string, number>;
  allowLlm?: boolean;
  cacheKey?: string;
}

interface RankSimilarInput {
  viewerId: string;
  targetId: string;
  targetTitle: string;
  targetGenres: string[];
  candidates: CandidateMovie[];
  popularity: Map<string, number>;
}

interface RankAfterInput {
  userId: string;
  target: TasteMovie & { title: string };
  candidates: CandidateMovie[];
  taste: Taste;
  popularity: Map<string, number>;
  cacheKey?: string;
}

/** Stable 0..99 bucket of a member id, for the percentage rollout. */
export function rolloutBucket(userId: string): number {
  return parseInt(createHash('sha256').update(userId).digest('hex').slice(0, 8), 16) % 100;
}

const genreNames = (movie: CandidateMovie): string[] => movie.genres.map((item) => item.genre.name);
const primaryGenre = (movie: CandidateMovie): string | null => movie.genres[0]?.genre.name ?? null;
const byScoreDesc = (a: AiRankedMovie, b: AiRankedMovie) => b.score - a.score;

/**
 * The AI ranking layer (plan §3.1): semantic recall → hybrid scoring → MMR for `for-you`,
 * cosine scoring for `similar`, and the target/user vector blend for `after`. It only ever
 * re-ranks the classic candidate catalog — age gate, seen-exclusion and access rules stay
 * with the caller. `null` means "not enabled for this member", and every AI failure degrades
 * to the classic scores instead of failing the request. In `full` mode the top pool then goes
 * through the LLM re-ranker (Phase 5) behind cache, single-flight and the soft budget;
 * `allowLlm=false` callers (the support tool) always keep the hybrid order.
 */
@Injectable()
export class RecommendationAiOrchestrator {
  private readonly logger = new Logger(RecommendationAiOrchestrator.name);
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly tasteProfiles: TasteProfileService,
    private readonly recall: SemanticRecallService,
    private readonly reranker: AiRerankerService,
  ) {}

  /** Mode off, the global AI kill switch, or the member outside the rollout all mean classic. */
  isEnabledFor(userId: string): boolean {
    const ai = this.config.recommendationAi;
    if (ai.mode === 'off' || this.config.support.aiMode !== 'live') return false;
    return rolloutBucket(userId) < ai.rolloutPercent;
  }

  /** Cache-key segment so classic and AI lists never share a cache entry (plan §8.2). */
  cacheSegment(userId: string): string {
    return this.isEnabledFor(userId) ? `ai-${this.config.recommendationAi.mode}` : 'classic';
  }

  async rankForYou(input: RankForYouInput): Promise<AiRankedMovie[] | null> {
    if (!this.isEnabledFor(input.userId)) return null;
    try {
      const tasteVector = await this.tasteProfiles.getTasteVector(input.userId);
      if (!tasteVector) return this.classicForYou(input);

      const recalled = await this.recall.recallForTaste(tasteVector, input.adult);
      const scored = input.candidates
        .map((movie) => {
          const semanticScore = recalled.get(movie.id);
          const popularity = input.popularity.get(movie.id) ?? 0;
          return {
            movie,
            score: recommendationScore({
              movieGenres: genreNames(movie),
              releaseYear: movie.releaseYear,
              preferences: input.preferences,
              taste: input.taste,
              popularity,
              ...(semanticScore != null ? { semanticScore } : {}),
            }),
            ...(semanticScore != null ? { semanticScore, aiMode: 'semantic' as const } : {}),
            aiFallback: semanticScore == null,
          } satisfies AiRankedMovie;
        })
        .sort(byScoreDesc);

      const diversified = await this.diversify(scored);
      return this.reranker.rerankRanked(diversified, {
        surface: 'for-you',
        userId: input.userId,
        cacheKey: input.cacheKey,
        allowLlm: input.allowLlm,
        taste: input.taste,
        preferences: input.preferences,
      });
    } catch (error) {
      this.logger.warn(`AI for-you ranking fell back to classic: ${(error as Error).message}`);
      return this.classicForYou(input);
    }
  }

  async rankSimilar(input: RankSimilarInput): Promise<AiRankedMovie[] | null> {
    if (!this.isEnabledFor(input.viewerId)) return null;
    try {
      const target: TasteMovie = {
        id: input.targetId,
        genres: input.targetGenres.map((name) => ({ genre: { name } })),
      };
      const vectors = await this.recall.vectorsOf([input.targetId, ...input.candidates.map((m) => m.id)]);
      const targetVector = vectors.get(input.targetId);
      if (!targetVector) return null;

      const threshold = this.config.recommendationAi.similarMinScore;
      const ranked: AiRankedMovie[] = [];
      for (const movie of input.candidates) {
        const { shared, overlap } = genreOverlap(target, movie);
        const popularity = input.popularity.get(movie.id) ?? 0;
        const vector = vectors.get(movie.id);
        if (!vector) {
          // No embedding for this movie: its classic score is the fallback, shared genre or nothing.
          if (!shared.length) continue;
          ranked.push({
            movie,
            score: 0.75 * overlap + 0.25 * popularity,
            aiFallback: true,
            reason: `Cùng thể loại ${shared[0]}`,
          });
          continue;
        }
        const semanticScore = semanticScoreOf(targetVector, vector);
        if (semanticScore < threshold && !shared.length) continue;
        const score = Math.min(
          1,
          SIMILAR_AI_WEIGHTS.semantic * semanticScore +
            SIMILAR_AI_WEIGHTS.popularity * popularity +
            (shared.length ? SIMILAR_AI_WEIGHTS.sharedGenreBonus : 0),
        );
        ranked.push({
          movie,
          score,
          semanticScore,
          aiFallback: false,
          aiMode: 'semantic',
          reason: shared.length ? `Cùng thể loại ${shared[0]}` : `Cùng vibe với "${input.targetTitle}"`,
        });
      }
      return ranked.sort(byScoreDesc);
    } catch (error) {
      this.logger.warn(`AI similar ranking fell back to classic: ${(error as Error).message}`);
      return null;
    }
  }

  async rankAfter(input: RankAfterInput): Promise<AiRankedMovie[] | null> {
    if (!this.isEnabledFor(input.userId)) return null;
    try {
      const [vectors, userVector] = await Promise.all([
        this.recall.vectorsOf([input.target.id, ...input.candidates.map((m) => m.id)]),
        this.tasteProfiles.getTasteVector(input.userId),
      ]);
      const targetVector = vectors.get(input.target.id);
      if (!targetVector && !userVector) return null;

      const ranked = input.candidates.map((movie) => {
        const { shared, overlap } = genreOverlap(input.target, movie);
        const popularity = input.popularity.get(movie.id) ?? 0;
        const vector = vectors.get(movie.id);
        let semantic = overlap;
        let aiFallback = true;
        if (vector && targetVector && userVector) {
          semantic =
            AFTER_SEMANTIC_BLEND.target * semanticScoreOf(targetVector, vector) +
            AFTER_SEMANTIC_BLEND.user * semanticScoreOf(userVector, vector);
          aiFallback = false;
        } else if (vector && targetVector) {
          semantic = semanticScoreOf(targetVector, vector);
          aiFallback = false;
        } else if (vector && userVector) {
          semantic = semanticScoreOf(userVector, vector);
          aiFallback = false;
        }
        return {
          movie,
          score:
            AFTER_AI_WEIGHTS.semantic * semantic +
            AFTER_AI_WEIGHTS.taste * genreAffinity(movie, input.taste) +
            AFTER_AI_WEIGHTS.popularity * popularity,
          ...(aiFallback ? {} : { semanticScore: semantic, aiMode: 'semantic' as const }),
          aiFallback,
          reason: shared.length
            ? `Vì bạn vừa xem "${input.target.title}": cùng thể loại ${shared[0]}`
            : reasonFor(movie, input.taste),
        } satisfies AiRankedMovie;
      });
      const sorted = ranked.sort(byScoreDesc);
      return this.reranker.rerankRanked(sorted, {
        surface: 'after',
        userId: input.userId,
        cacheKey: input.cacheKey,
        taste: input.taste,
      });
    } catch (error) {
      this.logger.warn(`AI after ranking fell back to classic: ${(error as Error).message}`);
      return null;
    }
  }

  /** Classic hybrid scores over the same candidates, flagged as fallback. */
  private classicForYou(input: RankForYouInput): AiRankedMovie[] {
    return input.candidates
      .map((movie) => ({
        movie,
        score: recommendationScore({
          movieGenres: genreNames(movie),
          releaseYear: movie.releaseYear,
          preferences: input.preferences,
          taste: input.taste,
          popularity: input.popularity.get(movie.id) ?? 0,
        }),
        aiFallback: true,
      }))
      .sort(byScoreDesc);
  }

  /** MMR over the top pool (plan §5.5); the tail keeps its hybrid order. */
  private async diversify(scored: AiRankedMovie[]): Promise<AiRankedMovie[]> {
    const pool = scored.slice(0, MMR_POOL_SIZE);
    const lambda = this.config.recommendationAi.mmrLambda;
    if (pool.length < 2 || lambda >= 1) return scored;

    const vectors = await this.recall.vectorsOf(pool.map((item) => item.movie.id));
    const similarity = (a: AiRankedMovie, b: AiRankedMovie): number => {
      const va = vectors.get(a.movie.id);
      const vb = vectors.get(b.movie.id);
      if (va && vb) return semanticScoreOf(va, vb);
      return genreOverlap(a.movie, b.movie).overlap;
    };
    const withinGenreCap = (item: AiRankedMovie, selected: AiRankedMovie[]): boolean => {
      if (selected.length >= MMR_TOP_N) return true;
      const primary = primaryGenre(item.movie);
      if (!primary) return true;
      const inTop = selected.slice(0, MMR_TOP_N).filter((other) => primaryGenre(other.movie) === primary).length;
      return inTop < MMR_MAX_PER_PRIMARY_GENRE;
    };

    const ordered = mmrReorder(pool, (item) => item.score, similarity, lambda, withinGenreCap);
    return [...ordered, ...scored.slice(MMR_POOL_SIZE)];
  }
}
