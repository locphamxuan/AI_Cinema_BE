import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { EpisodeStatus } from '@prisma/client';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { DELIVERY_PROJECT_STATUSES } from 'src/modules/production/project-access/project-rules';
import { businessDay } from 'src/common/time/business-day';

/** How many days ahead of its due date an undelivered episode is announced (13/12/2026). */
export const DUE_SOON_DAYS = 2;

const DAY_MS = 86_400_000;

/** A date column ("2026-12-13T00:00:00Z") as the studio reads it: "13/12/2026". */
const viDay = (day: Date) => day.toISOString().slice(0, 10).split('-').reverse().join('/');

/**
 * BR-33: an episode past its due date without a delivery is flagged once, to its studio, its
 * Content Manager and the Admins. The dashboard reads overdue episodes straight from due_date and status.
 * 13/12/2026: an episode due within the next two days is announced once beforehand, to its studio and manager.
 */
@Injectable()
export class OverdueEpisodesJob implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: JobQueue,
    private readonly notifications: NotificationService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    return this.queue.every('episodes.overdue', this.config.schedules.overdueSweepMs, async () => {
      await this.remindDueSoon();
      await this.sweep();
    });
  }

  /** Notifies about every newly overdue episode; returns how many were flagged. */
  async sweep(now = new Date()): Promise<number> {
    const startOfToday = businessDay(now);
    const overdue = await this.prisma.episode.findMany({
      where: {
        status: EpisodeStatus.AWAITING_MEDIA,
        dueDate: { lt: startOfToday },
        movie: { project: { status: { in: DELIVERY_PROJECT_STATUSES } } },
      },
      include: { movie: { select: { title: true, project: { select: { managerId: true, studioId: true } } } } },
    });

    let flagged = 0;
    const admins = overdue.length ? await this.notifications.adminIds() : [];
    for (const episode of overdue) {
      const alreadyFlagged = await this.prisma.notification.count({
        where: { type: NOTIFICATION_TYPE.EPISODE_OVERDUE, payload: { path: ['episodeId'], equals: episode.id } },
      });
      if (alreadyFlagged) continue;
      const studio = await this.notifications.projectStudioAccountIds(episode.movieId, episode.movie.project?.studioId);
      await this.notifications.notify([...studio, episode.movie.project?.managerId, ...admins], {
        type: NOTIFICATION_TYPE.EPISODE_OVERDUE,
        title: `Tập ${episode.episodeNumber} của phim "${episode.movie.title}" đã trễ hạn`,
        body: `Hạn giao tập này là ngày ${episode.dueDate?.toISOString().slice(0, 10)} và tập vẫn chưa được giao.`,
        link: `/projects/${episode.movieId}`,
        payload: { projectId: episode.movieId, episodeId: episode.id },
      });
      flagged += 1;
    }
    return flagged;
  }

  /** Announces every undelivered episode due today or within {@link DUE_SOON_DAYS} days; returns how many. */
  async remindDueSoon(now = new Date()): Promise<number> {
    const startOfToday = businessDay(now);
    const soon = await this.prisma.episode.findMany({
      where: {
        status: EpisodeStatus.AWAITING_MEDIA,
        dueDate: { gte: startOfToday, lte: new Date(startOfToday.getTime() + DUE_SOON_DAYS * DAY_MS) },
        movie: { project: { status: { in: DELIVERY_PROJECT_STATUSES } } },
      },
      include: { movie: { select: { title: true, project: { select: { managerId: true, studioId: true } } } } },
    });

    let reminded = 0;
    for (const episode of soon) {
      const dueDate = episode.dueDate!.toISOString().slice(0, 10);
      // Once per due date: a new date set by the Content Manager is announced again.
      const already = await this.prisma.notification.count({
        where: {
          type: NOTIFICATION_TYPE.EPISODE_DUE_SOON,
          AND: [
            { payload: { path: ['episodeId'], equals: episode.id } },
            { payload: { path: ['dueDate'], equals: dueDate } },
          ],
        },
      });
      if (already) continue;
      const studio = await this.notifications.projectStudioAccountIds(episode.movieId, episode.movie.project?.studioId);
      await this.notifications.notify([...studio, episode.movie.project?.managerId], {
        type: NOTIFICATION_TYPE.EPISODE_DUE_SOON,
        title: `Tập ${episode.episodeNumber} của phim "${episode.movie.title}" sắp đến hạn giao`,
        body: `Hạn giao tập này là ngày ${viDay(episode.dueDate!)} và tập vẫn chưa được giao.`,
        link: `/projects/${episode.movieId}/episodes/${episode.id}`,
        payload: { projectId: episode.movieId, episodeId: episode.id, dueDate },
      });
      reminded += 1;
    }
    return reminded;
  }
}
