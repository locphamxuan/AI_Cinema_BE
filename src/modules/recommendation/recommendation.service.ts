import { Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { ViewingHistoryService } from 'src/modules/viewing-history/viewing-history.service';
import { UserPreferenceService } from 'src/modules/user-preference/user-preference.service';
import { recommendationScore } from './recommendation.scoring';
import { isAdult } from 'src/modules/identity/auth/credentials';
import { RecommendationResponseDto } from './dto/recommendation.response.dto';
import type { PaginateQuery } from '@nestarc/pagination';
import {
  buildTaste,
  genreAffinity,
  genreOverlap,
  reasonFor,
  TRENDING_REASON,
  type Taste,
} from './recommendation-taste';
import { LISTED, loadCandidates, loadPopularity, type CandidateMovie } from './recommendation-catalog';
import { RecommendationAiOrchestrator, type RecommendationRequestOptions } from './ai/recommendation-ai.orchestrator';

/** "Phim tương tự" on a movie page: overlap with that movie only. */
const SIMILAR_WEIGHTS = { genres: 0.75, popularity: 0.25 } as const;
/** "Xem gì tiếp" right after a movie ends: like that movie, and like the member. */
const AFTER_WEIGHTS = { genres: 0.5, taste: 0.3, popularity: 0.2 } as const;

/** How far back viewing behavior shapes the taste. */
const TASTE_WINDOW_MS = 90 * 24 * 3600 * 1000;
const CACHE_TTL_MS = 6 * 3600 * 1000;
/** The candidate movies and their popularity are shared by every viewer and read again after this. */
const CATALOG_TTL_MS = 5 * 60 * 1000;
const AGE_GATE_LABELS = new Set(['T18']);
/** Members whose list stays cached; the oldest entry goes first when full. */
const CACHE_MAX_MEMBERS = 5000;

const MOVIE_TASTE = {
  select: { id: true, genres: { select: { genre: { select: { name: true } } } } },
} as const;

@Injectable()
export class RecommendationService {
  private readonly cache = new Map<string, { at: number; stamp: string; rows: RecommendationResponseDto[] }>();
  private snapshot?: { at: number; movies: CandidateMovie[]; popularity: Map<string, number>; stamp: string };

  constructor(
    private readonly prisma: PrismaService,
    private readonly viewingHistory: ViewingHistoryService,
    private readonly userPreferences: UserPreferenceService,
    private readonly aiOrchestrator: RecommendationAiOrchestrator,
  ) {}

  /**
   * "Dành cho bạn": genres and countries the member watches to the end score up, the ones they leave in the
   * first minutes score down; movies already opened are skipped and T18 is only for confirmed adults.
   */
  async forYou(
    userId: string,
    query?: PaginateQuery,
    options?: RecommendationRequestOptions,
  ): Promise<RecommendationResponseDto[]> {
    const limit = Math.min(Math.max(query?.limit ?? 20, 1), 100);
    const page = Math.max(query?.page ?? 1, 1);
    const offset = (page - 1) * limit;

    // A like, a save, a watch or a birthday change makes the cached list stale at once; the AI segment
    // and catalog stamp keep mode flips and catalog changes from serving a stale entry (plan §8.2).
    const adult = await this.isAdultViewer(userId);
    const { movies, popularity, stamp: catalogStamp } = await this.catalog();
    const stamp = `${adult ? 'adult' : 'minor'}:${await this.tasteStamp(userId)}:${this.aiOrchestrator.cacheSegment(userId)}:${catalogStamp}`;
    const cached = this.cache.get(userId);
    if (cached && cached.stamp === stamp && Date.now() - cached.at < CACHE_TTL_MS) {
      // Mark as recently used for the in-memory LRU behavior.
      this.cache.delete(userId);
      this.cache.set(userId, cached);

      // A movie taken off the catalog or relabelled T18 since then drops out of the cached list too.
      const still = new Map(movies.map((m) => [m.id, m]));
      const filtered = cached.rows.filter((row) => {
        const movie = still.get(row.movieId);
        return !!movie && this.allowed(movie, adult);
      });
      return filtered.slice(offset, offset + limit);
    }

    const taste = await this.tasteOf(userId);
    const preferences = await this.userPreferences.getGenrePreferences(userId);
    const preferenceMap = new Map(preferences.map((item) => [item.genre, item.score]));
    const candidates = movies.filter((m) => !taste.seen.has(m.id) && this.allowed(m, adult));
    const aiRanked = await this.aiOrchestrator.rankForYou({
      userId,
      adult,
      candidates,
      taste,
      preferences: preferenceMap,
      popularity,
      allowLlm: options?.allowLlm,
      cacheKey: stamp,
    });
    const rows = aiRanked
      ? aiRanked.map((s) =>
          RecommendationResponseDto.from(s.movie, s.score, 'hybrid', s.reason ?? reasonFor(s.movie, taste), {
            aiMode: s.aiMode ?? (s.aiFallback ? undefined : 'semantic'),
            aiRank: s.aiRank,
            aiModel: s.aiModel,
            aiFallback: s.aiFallback,
          }),
        )
      : candidates
          .map((m) => ({ movie: m, score: this.score(m, taste, preferenceMap, popularity.get(m.id) ?? 0) }))
          .sort((a, b) => b.score - a.score)
          .map((s) => RecommendationResponseDto.from(s.movie, s.score, 'hybrid', reasonFor(s.movie, taste)));

    this.cache.delete(userId);
    const [oldest] = this.cache.keys();
    if (this.cache.size >= CACHE_MAX_MEMBERS && oldest) this.cache.delete(oldest);
    this.cache.set(userId, { at: Date.now(), stamp, rows });
    return rows.slice(offset, offset + limit);
  }

  /** Platform-wide trending films, filtered by the Member's age gate. */
  async trending(userId: string, query?: PaginateQuery): Promise<RecommendationResponseDto[]> {
    const limit = Math.min(Math.max(query?.limit ?? 20, 1), 100);
    const page = Math.max(query?.page ?? 1, 1);
    const offset = (page - 1) * limit;

    const adult = await this.isAdultViewer(userId);
    const { movies, popularity } = await this.catalog();
    const ranked = movies
      .filter((m) => this.allowed(m, adult))
      .map((m) => ({ movie: m, score: popularity.get(m.id) ?? 0 }))
      .sort((a, b) => b.score - a.score);
    return ranked
      .slice(offset, offset + limit)
      .map((s) => RecommendationResponseDto.from(s.movie, s.score, 'trending', TRENDING_REASON));
  }

  /** "Phim tương tự" on a movie page: shared genres (Jaccard) and popularity, or — when the AI
   * layer is on for this viewer — cosine similarity to the target's embedding (plan §5.3). */
  async similar(movieId: string, viewerId: string, query?: PaginateQuery): Promise<RecommendationResponseDto[]> {
    const target = await this.target(movieId);
    const adult = await this.isAdultViewer(viewerId);
    const { movies, popularity } = await this.catalog();
    const limit = Math.min(Math.max(query?.limit ?? 12, 1), 100);
    const page = Math.max(query?.page ?? 1, 1);
    const offset = (page - 1) * limit;
    const candidates = movies.filter((m) => m.id !== movieId && this.allowed(m, adult));

    const aiRanked = await this.aiOrchestrator.rankSimilar({
      viewerId,
      targetId: movieId,
      targetTitle: target.title,
      targetGenres: target.genres.map((item) => item.genre.name),
      candidates,
      popularity,
    });
    if (aiRanked) {
      return aiRanked.slice(offset, offset + limit).map((s) =>
        RecommendationResponseDto.from(s.movie, s.score, 'similar', s.reason ?? null, {
          aiMode: s.aiMode ?? (s.aiFallback ? undefined : 'semantic'),
          aiRank: s.aiRank,
          aiModel: s.aiModel,
          aiFallback: s.aiFallback,
        }),
      );
    }

    const ranked = candidates
      .map((m) => {
        const { shared, overlap } = genreOverlap(target, m);
        const score = SIMILAR_WEIGHTS.genres * overlap + SIMILAR_WEIGHTS.popularity * (popularity.get(m.id) ?? 0);
        const reason = shared.length ? `Cùng thể loại ${shared[0]}` : null;
        return { movie: m, score, reason, related: shared.length > 0 };
      })
      .filter((s) => s.related)
      .sort((a, b) => b.score - a.score);
    return ranked
      .slice(offset, offset + limit)
      .map((s) => RecommendationResponseDto.from(s.movie, s.score, 'similar', s.reason));
  }

  /**
   * "Đề xuất cho bạn" under the player once a movie ends: close to the movie just watched and to the member's own
   * behavior, without what they already opened.
   */
  async after(movieId: string, userId: string, query?: PaginateQuery): Promise<RecommendationResponseDto[]> {
    const target = await this.prisma.movie.findFirst({
      where: { id: movieId, ...LISTED },
      select: { ...MOVIE_TASTE.select, title: true },
    });
    if (!target) throw new NotFoundException('Movie not found');
    const adult = await this.isAdultViewer(userId);
    const [taste, { movies, popularity }] = await Promise.all([this.tasteOf(userId), this.catalog()]);
    const limit = Math.min(Math.max(query?.limit ?? 12, 1), 100);
    const page = Math.max(query?.page ?? 1, 1);
    const offset = (page - 1) * limit;
    const candidates = movies.filter((m) => m.id !== movieId && !taste.seen.has(m.id) && this.allowed(m, adult));

    const cacheKey = this.aiOrchestrator.isEnabledFor(userId)
      ? `${adult ? 'adult' : 'minor'}:${await this.tasteStamp(userId)}:after:${movieId}`
      : undefined;
    const aiRanked = await this.aiOrchestrator.rankAfter({ userId, target, candidates, taste, popularity, cacheKey });
    if (aiRanked) {
      return aiRanked.slice(offset, offset + limit).map((s) =>
        RecommendationResponseDto.from(s.movie, s.score, 'after', s.reason ?? null, {
          aiMode: s.aiMode ?? (s.aiFallback ? undefined : 'semantic'),
          aiRank: s.aiRank,
          aiModel: s.aiModel,
          aiFallback: s.aiFallback,
        }),
      );
    }

    const ranked = candidates
      .map((m) => {
        const { shared, overlap } = genreOverlap(target, m);
        const personal = genreAffinity(m, taste);
        const score =
          AFTER_WEIGHTS.genres * overlap +
          AFTER_WEIGHTS.taste * personal +
          AFTER_WEIGHTS.popularity * (popularity.get(m.id) ?? 0);
        const reason = shared.length
          ? `Vì bạn vừa xem "${target.title}": cùng thể loại ${shared[0]}`
          : reasonFor(m, taste);
        return { movie: m, score, reason };
      })
      .sort((a, b) => b.score - a.score);
    return ranked
      .slice(offset, offset + limit)
      .map((s) => RecommendationResponseDto.from(s.movie, s.score, 'after', s.reason));
  }

  /** Only a movie on the catalog (a published episode): an unreleased or cancelled one stays unknown. */
  private async target(movieId: string) {
    const target = await this.prisma.movie.findFirst({
      where: { id: movieId, ...LISTED },
      select: { ...MOVIE_TASTE.select, title: true },
    });
    if (!target) throw new NotFoundException('Movie not found');
    return target;
  }

  private async isAdultViewer(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { dateOfBirth: true } });
    return !!user?.dateOfBirth && isAdult(user.dateOfBirth);
  }

  private allowed(movie: CandidateMovie, adult: boolean): boolean {
    return adult || !AGE_GATE_LABELS.has(movie.ageRating ?? '');
  }

  private async catalog(): Promise<{ movies: CandidateMovie[]; popularity: Map<string, number>; stamp: string }> {
    if (this.snapshot && Date.now() - this.snapshot.at < CATALOG_TTL_MS) return this.snapshot;
    const [movies, popularity] = await Promise.all([loadCandidates(this.prisma), loadPopularity(this.prisma)]);
    const stamp = createHash('sha256')
      .update(
        movies
          .map((m) => m.id)
          .sort()
          .join(','),
      )
      .digest('hex');
    this.snapshot = { at: Date.now(), movies, popularity, stamp };
    return this.snapshot;
  }

  /** Likes, saved movies and the last 90 days of episode progress: how far into each movie the member got. */
  private async tasteOf(userId: string): Promise<Taste> {
    const since = new Date(Date.now() - TASTE_WINDOW_MS);
    const [likes, saved, progress] = await Promise.all([
      this.prisma.movieLike.findMany({ where: { userId }, select: { movie: MOVIE_TASTE } }),
      this.prisma.savedMovie.findMany({ where: { userId }, select: { movie: MOVIE_TASTE } }),
      this.viewingHistory.listForTaste(userId, since),
    ]);
    return buildTaste(
      likes.map((l) => l.movie),
      progress,
      saved.map((s) => s.movie),
    );
  }

  /** Changes whenever the member likes or saves a movie or watches an episode. */
  private async tasteStamp(userId: string): Promise<string> {
    const [likes, saved] = await Promise.all([
      this.prisma.movieLike.count({ where: { userId } }),
      this.prisma.savedMovie.count({ where: { userId } }),
    ]);
    const latest = await this.viewingHistory.latestUpdatedAt(userId);
    return `${likes}:${saved}:${latest?.getTime() ?? 0}`;
  }

  private score(movie: CandidateMovie, taste: Taste, preferences: Map<string, number>, popularity: number): number {
    return recommendationScore({
      movieGenres: movie.genres.map((item) => item.genre.name),
      releaseYear: movie.releaseYear,
      preferences,
      taste,
      popularity,
    });
  }
}
