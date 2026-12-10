import { Injectable, Logger } from '@nestjs/common';
import { paginate, type PaginateQuery } from '@nestarc/pagination';
import { EpisodeStatus, Prisma, type MovieProjectType } from '@prisma/client';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { enqueueTasteRefresh } from 'src/modules/recommendation/ai/taste-profile.service';
import { EPISODE_PLACE_SELECT, episodePlace, type EpisodePlaceRow } from 'src/modules/catalog/episode-place';
import { playbackAvailability } from 'src/modules/catalog/episode-visibility';
import { HistoryItemDto } from 'src/modules/playback/watch-progress/dto/history-item.dto';
import { ProgressViewDto } from 'src/modules/playback/watch-progress/dto/progress.view.dto';

interface ProgressSaveInput {
  positionSeconds: number;
  durationSeconds: number | null;
  completed: boolean;
  at: Date;
}

@Injectable()
export class WatchProgressService {
  private readonly logger = new Logger(WatchProgressService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: JobQueue,
  ) {}

  /** Step 8: the member's saved position, or a blank answer when never opened. */
  async progress(userId: string, episodeId: string): Promise<ProgressViewDto> {
    const row = await this.prisma.watchProgress.findUnique({
      where: { userId_episodeId: { userId, episodeId } },
    });
    if (!row) {
      return {
        episodeId,
        found: false,
        positionSeconds: 0,
        durationSeconds: null,
        completed: false,
        completedAt: null,
        lastWatchedAt: null,
      };
    }
    return {
      episodeId,
      found: true,
      positionSeconds: row.positionSeconds,
      durationSeconds: row.durationSeconds,
      completed: row.completed,
      completedAt: row.completedAt,
      lastWatchedAt: row.lastWatchedAt,
    };
  }

  /** Persist one viewing update; called by heartbeats, stops and completions. */
  async save(userId: string, episodeId: string, input: ProgressSaveInput): Promise<void> {
    const where = { userId_episodeId: { userId, episodeId } };
    const existing = await this.prisma.watchProgress.findUnique({ where });
    if (existing) {
      await this.applyUpdate(existing, input);
      await this.enqueueTasteRefreshOnMilestone(userId, existing, input);
      return;
    }
    try {
      await this.prisma.watchProgress.create({
        data: {
          userId,
          episodeId,
          positionSeconds: input.positionSeconds,
          durationSeconds: input.durationSeconds,
          completed: input.completed,
          completedAt: input.completed ? input.at : null,
          lastWatchedAt: input.at,
        },
      });
      if (input.completed) await enqueueTasteRefresh(this.queue, userId, this.logger);
    } catch (error) {
      // P3-1: two tabs can both miss the row and race the insert. The loser re-reads the row the
      // winner created and applies its update to it, instead of surfacing P2002 as a 500.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      const winner = await this.prisma.watchProgress.findUnique({ where });
      if (!winner) throw error;
      await this.applyUpdate(winner, input);
      await this.enqueueTasteRefreshOnMilestone(userId, winner, input);
    }
  }

  /**
   * Saves where a stream stopped, inside the caller's transaction so it rolls back with it. One
   * native upsert: a P2002 retry like `save` does would abort the surrounding transaction. A stop
   * point never completes the episode, and leaves a completion already reached in place.
   */
  async saveStopPoint(
    db: PrismaTx,
    userId: string,
    episodeId: string,
    input: Omit<ProgressSaveInput, 'completed'>,
  ): Promise<void> {
    const position = {
      positionSeconds: input.positionSeconds,
      durationSeconds: input.durationSeconds,
      lastWatchedAt: input.at,
    };
    await db.watchProgress.upsert({
      where: { userId_episodeId: { userId, episodeId } },
      create: { userId, episodeId, ...position, completed: false, completedAt: null },
      update: position,
    });
  }

  /**
   * Taste refreshes fire on milestones only — the moment an episode completes or the viewer
   * crosses 80% — never on every heartbeat (plan §5.2). The taste job dedupes by member.
   */
  private async enqueueTasteRefreshOnMilestone(
    userId: string,
    existing: { completed: boolean; positionSeconds: number; durationSeconds: number | null },
    input: ProgressSaveInput,
  ): Promise<void> {
    const becameCompleted = input.completed && !existing.completed;
    const duration = input.durationSeconds ?? existing.durationSeconds;
    const crossedEngaged =
      !!duration &&
      duration > 0 &&
      existing.positionSeconds / duration < 0.8 &&
      input.positionSeconds / duration >= 0.8;
    if (becameCompleted || crossedEngaged) {
      await enqueueTasteRefresh(this.queue, userId, this.logger);
    }
  }

  private async applyUpdate(
    existing: { id: string; completed: boolean; completedAt: Date | null; rewatchCount: number },
    input: ProgressSaveInput,
  ): Promise<void> {
    const rewatched = existing.completed && input.completed;
    await this.prisma.watchProgress.update({
      where: { id: existing.id },
      data: {
        positionSeconds: input.positionSeconds,
        durationSeconds: input.durationSeconds,
        // Completion sticks: replaying from an earlier point never un-completes.
        completed: existing.completed || input.completed,
        completedAt: existing.completedAt ?? (input.completed ? input.at : null),
        lastWatchedAt: input.at,
        rewatchCount: rewatched ? { increment: 1 } : (existing.rewatchCount ?? 0),
      },
    });
  }

  /**
   * Continue-watching list, newest first. Owner, 03/12/2026: an episode taken off the platform for good (or a removed
   * project) leaves the history; one taken down for revision stays, flagged unavailable with a notice (P3-4).
   */
  async history(userId: string, query: PaginateQuery) {
    const page = await paginate(query, this.prisma.watchProgress, {
      where: { userId, episode: STILL_ON_PLATFORM },
      // P3-5: the page only needs these columns; the rest of the row never leaves the database.
      // `id` stays because the paginator builds its cursor links from it.
      select: ['id', 'positionSeconds', 'durationSeconds', 'completed', 'lastWatchedAt'],
      relations: {
        episode: {
          select: {
            id: true,
            title: true,
            episodeNumber: true,
            ...EPISODE_PLACE_SELECT,
            thumbnailUrl: true,
            movieId: true,
            // P3-4: enough to answer whether the row can still be opened.
            status: true,
            revisionStartedAt: true,
            movie: { select: { title: true, posterUrl: true, project: { select: { projectType: true } } } },
          },
        },
      },
      sortableColumns: ['lastWatchedAt', 'createdAt'],
      defaultSortBy: [['lastWatchedAt', 'DESC']],
    });
    return { ...page, data: (page.data as unknown as HistoryRow[]).map(historyItem) };
  }
}

/** Published, or down only while the studio revises it: everything else was removed from the platform. */
const STILL_ON_PLATFORM = { OR: [{ status: EpisodeStatus.PUBLISHED }, { revisionStartedAt: { not: null } }] };

type HistoryRow = {
  positionSeconds: number;
  durationSeconds: number | null;
  completed: boolean;
  lastWatchedAt: Date;
  episode: {
    id: string;
    title: string;
    episodeNumber: number;
    season: EpisodePlaceRow['season'];
    thumbnailUrl: string | null;
    movieId: string;
    status: EpisodeStatus;
    revisionStartedAt: Date | null;
    movie: { title: string; posterUrl: string | null; project: { projectType: MovieProjectType } | null };
  };
};

/** Maps one row; exported so the availability rules stay under test without the HTTP stack. */
export function historyItem(row: HistoryRow): HistoryItemDto {
  const { available, notice } = playbackAvailability(row.episode);
  return {
    episodeId: row.episode.id,
    episodeTitle: row.episode.title,
    episodeNumber: row.episode.episodeNumber,
    ...episodePlace(row.episode),
    projectType: row.episode.movie.project?.projectType ?? null,
    thumbnailUrl: row.episode.thumbnailUrl,
    posterUrl: row.episode.movie.posterUrl,
    movieId: row.episode.movieId,
    movieTitle: row.episode.movie.title,
    positionSeconds: row.positionSeconds,
    durationSeconds: row.durationSeconds,
    completed: row.completed,
    lastWatchedAt: row.lastWatchedAt,
    available,
    removed: !available && row.episode.revisionStartedAt === null,
    notice,
  };
}
