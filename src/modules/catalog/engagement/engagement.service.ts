import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { enqueueTasteRefresh } from 'src/modules/recommendation/ai/taste-profile.service';
import { LISTED_MOVIE } from '../catalog.service';
import { VISIBLE_EPISODE } from '../episode-visibility';

/** A signed-in viewer's plays of one episode count once in this window. */
const VIEW_WINDOW_MS = 30 * 60 * 1000;

export interface MovieEngagement {
  likeCount: number;
  viewCount: number;
  likedByMe: boolean;
}

/** Hearts on movies and plays of episodes: what viewers see under a movie and what the Admin reports on. */
@Injectable()
export class EngagementService {
  private readonly logger = new Logger(EngagementService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: JobQueue,
  ) {}

  async summary(movieId: string, userId: string): Promise<MovieEngagement> {
    await this.assertListed(movieId);
    const [likeCount, viewCount, mine] = await Promise.all([
      this.prisma.movieLike.count({ where: { movieId } }),
      this.prisma.episodeView.count({ where: { episode: { movieId } } }),
      this.prisma.movieLike.count({ where: { movieId, userId } }),
    ]);
    return { likeCount, viewCount, likedByMe: mine > 0 };
  }

  /** Liking twice changes nothing. */
  async like(movieId: string, userId: string): Promise<MovieEngagement> {
    await this.assertListed(movieId);
    await this.prisma.movieLike.upsert({
      where: { userId_movieId: { userId, movieId } },
      update: {},
      create: { userId, movieId },
    });
    await enqueueTasteRefresh(this.queue, userId, this.logger);
    return this.summary(movieId, userId);
  }

  async unlike(movieId: string, userId: string): Promise<MovieEngagement> {
    await this.assertListed(movieId);
    const { count } = await this.prisma.movieLike.deleteMany({ where: { movieId, userId } });
    if (count) await enqueueTasteRefresh(this.queue, userId, this.logger);
    return this.summary(movieId, userId);
  }

  /** Counts a play that started; a signed-in viewer restarting within VIEW_WINDOW_MS is not counted again. */
  async recordView(episodeId: string, userId: string): Promise<{ counted: boolean; viewCount: number }> {
    const episode = await this.prisma.episode.findFirst({
      where: { id: episodeId, ...VISIBLE_EPISODE },
      select: { id: true },
    });
    if (!episode) throw new NotFoundException('Episode not found');
    const recent = await this.prisma.episodeView.count({
      where: { episodeId, userId, createdAt: { gte: new Date(Date.now() - VIEW_WINDOW_MS) } },
    });
    if (!recent) await this.prisma.episodeView.create({ data: { episodeId, userId } });
    return { counted: !recent, viewCount: await this.prisma.episodeView.count({ where: { episodeId } }) };
  }

  private async assertListed(movieId: string) {
    if (!(await this.prisma.movie.count({ where: { id: movieId, ...LISTED_MOVIE } }))) {
      throw new NotFoundException('Movie not found');
    }
  }
}
