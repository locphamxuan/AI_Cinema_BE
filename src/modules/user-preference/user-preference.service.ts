import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { enqueueTasteRefresh } from 'src/modules/recommendation/ai/taste-profile.service';
import { ViewingHistoryService } from 'src/modules/viewing-history/viewing-history.service';
import { buildTaste } from 'src/modules/recommendation/recommendation-taste';

const MOVIE_TASTE = {
  select: { id: true, genres: { select: { genre: { select: { name: true } } } } },
} as const;

const TASTE_WINDOW_MS = 90 * 24 * 3600 * 1000;
/** Share of the declared genres once the member also has a viewing behaviour; behaviour takes the rest. */
export const DECLARED_GENRE_WEIGHT = 0.4;

export type GenrePreferenceView = { genre: string; score: number };
export type DeclaredGenre = { id: string; name: string };

/**
 * The genres a member declared after signing up (kept in `user_genre_preferences`) and the genre scores
 * recommendations use: the declared genres alone for a new member, blended with what they watched, liked and
 * saved once they have a behaviour, so both always count.
 */
@Injectable()
export class UserPreferenceService {
  private readonly logger = new Logger(UserPreferenceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly viewingHistory: ViewingHistoryService,
    private readonly queue: JobQueue,
  ) {}

  /** The genres the member declared, without archived ones (the picker no longer offers them). */
  async declaredGenres(userId: string): Promise<DeclaredGenre[]> {
    const rows = await this.prisma.userGenrePreference.findMany({
      where: { userId, genre: { archivedAt: null } },
      select: { genre: { select: { id: true, name: true } } },
      orderBy: { genre: { name: 'asc' } },
    });
    return rows.map((row) => row.genre);
  }

  /** Replaces the declared genres (the onboarding picker or a later edit); every id must be an active genre. */
  async declareGenres(userId: string, genreIds: string[]): Promise<DeclaredGenre[]> {
    const ids = [...new Set(genreIds)];
    const found = await this.prisma.genre.count({ where: { id: { in: ids }, archivedAt: null } });
    if (found !== ids.length) {
      throw new BadRequestException({ message: 'Unknown genre', details: { reason: 'UNKNOWN_GENRE' } });
    }
    await this.prisma.$transaction([
      this.prisma.userGenrePreference.deleteMany({ where: { userId } }),
      this.prisma.userGenrePreference.createMany({
        data: ids.map((genreId) => ({ userId, genreId, preferenceScore: 1 })),
      }),
    ]);
    await enqueueTasteRefresh(this.queue, userId, this.logger);
    return this.declaredGenres(userId);
  }

  async getGenrePreferences(userId: string): Promise<GenrePreferenceView[]> {
    const since = new Date(Date.now() - TASTE_WINDOW_MS);
    const [declared, likes, saved, progress] = await Promise.all([
      this.declaredGenres(userId),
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
    const behaviour = new Map(
      [...taste.genre.entries()].map(([genre, weight]) => [genre, Math.max(0, Math.min(1, weight / scale))] as const),
    );
    const declaredNames = new Set(declared.map((genre) => genre.name));
    const hasBehaviour = [...behaviour.values()].some((score) => score > 0);

    const genres = new Set([...declaredNames, ...behaviour.keys()]);
    return [...genres]
      .map((genre) => {
        const fromDeclared = declaredNames.has(genre) ? 1 : 0;
        const fromBehaviour = behaviour.get(genre) ?? 0;
        const score = hasBehaviour
          ? DECLARED_GENRE_WEIGHT * fromDeclared + (1 - DECLARED_GENRE_WEIGHT) * fromBehaviour
          : fromDeclared;
        return { genre, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score);
  }
}
