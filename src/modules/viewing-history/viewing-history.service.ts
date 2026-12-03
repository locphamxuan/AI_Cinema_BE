import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { EPISODE_PLACE_SELECT } from 'src/modules/catalog/episode-place';
import { VISIBLE_EPISODE } from 'src/modules/catalog/episode-visibility';

const MOVIE_TASTE = {
  select: { id: true, genres: { select: { genre: { select: { name: true } } } } },
} as const;

@Injectable()
export class ViewingHistoryService {
  constructor(private readonly prisma: PrismaService) {}

  async listForTaste(userId: string, since: Date) {
    return this.prisma.watchProgress.findMany({
      where: { userId, updatedAt: { gte: since } },
      select: {
        positionSeconds: true,
        durationSeconds: true,
        completed: true,
        rewatchCount: true,
        episode: { select: { targetDurationSeconds: true, movie: MOVIE_TASTE } },
      },
    });
  }

  async latestUpdatedAt(userId: string): Promise<Date | null> {
    const row = await this.prisma.watchProgress.findFirst({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      select: { updatedAt: true },
    });
    return row?.updatedAt ?? null;
  }

  async listIncomplete(userId: string, limit: number) {
    return this.prisma.watchProgress.findMany({
      // An episode taken down for good leaves "Đang xem dở" (owner, 2026-12-01); one being fixed stays.
      where: { userId, completed: false, positionSeconds: { gt: 0 }, episode: VISIBLE_EPISODE },
      orderBy: { lastWatchedAt: 'desc' },
      take: limit,
      select: {
        positionSeconds: true,
        durationSeconds: true,
        episode: {
          select: {
            id: true,
            episodeNumber: true,
            ...EPISODE_PLACE_SELECT,
            movie: {
              select: {
                id: true,
                title: true,
                ageRating: true,
                posterUrl: true,
                project: { select: { projectType: true } },
              },
            },
          },
        },
      },
    });
  }
}
