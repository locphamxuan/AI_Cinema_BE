import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { ViewingHistoryService } from 'src/modules/viewing-history/viewing-history.service';
import { buildTaste } from 'src/modules/recommendation/recommendation-taste';

const MOVIE_TASTE = {
  select: { id: true, country: true, genres: { select: { genre: { select: { name: true } } } } },
} as const;

const TASTE_WINDOW_MS = 90 * 24 * 3600 * 1000;

export type GenrePreferenceView = { genre: string; score: number };

/**
 * User preference read/write model.
 * Phase 3 prepares the API and computation; persistence to `user_genre_preferences`
 * can be enabled later without changing this service's contract.
 */
@Injectable()
export class UserPreferenceService {
  private readonly overrides = new Map<string, Map<string, number>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly viewingHistory: ViewingHistoryService,
  ) {}

  async getGenrePreferences(userId: string): Promise<GenrePreferenceView[]> {
    const override = this.overrides.get(userId);
    if (override) {
      return [...override.entries()].map(([genre, score]) => ({ genre, score }));
    }

    const since = new Date(Date.now() - TASTE_WINDOW_MS);
    const [likes, saved, progress] = await Promise.all([
      this.prisma.movieLike.findMany({ where: { userId }, select: { movie: MOVIE_TASTE } }),
      this.prisma.savedMovie.findMany({ where: { userId }, select: { movie: MOVIE_TASTE } }),
      this.viewingHistory.listForTaste(userId, since),
    ]);

    const taste = buildTaste(
      likes.map((row) => row.movie),
      progress,
      saved.map((row) => row.movie),
    );

    const scale = taste.positiveGenre || 1;
    return [...taste.genre.entries()]
      .map(([genre, weight]) => ({ genre, score: Math.max(0, Math.min(1, weight / scale)) }))
      .sort((a, b) => b.score - a.score);
  }

  updateGenrePreferences(userId: string, preferences: GenrePreferenceView[]): GenrePreferenceView[] {
    const map = new Map(preferences.map((item) => [item.genre, item.score]));

    this.overrides.set(userId, map);

    return preferences;
  }
}
