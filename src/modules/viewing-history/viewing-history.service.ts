import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';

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
      where: { userId, completed: false, positionSeconds: { gt: 0 } },
      orderBy: { lastWatchedAt: 'desc' },
      take: limit,
      select: {
        positionSeconds: true,
        durationSeconds: true,
        episode: {
          select: {
            id: true,
            episodeNumber: true,
            movie: { select: { id: true, title: true, ageRating: true, posterUrl: true } },
          },
        },
      },
    });
  }
}
