import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { MediaIngestStatus, MediaSourceMethod, EpisodeStatus } from '@prisma/client';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { probeHls } from 'src/common/hls/hls-playlist';

export interface HlsCheckResult {
  checked: number;
  dead: number;
}

/**
 * BR-17: external HLS links of approved episodes (scheduled or published) are checked again
 * on a schedule. `last_checked_at` is the last time the link worked; a dead link is reported
 * once to the studio, the Content Manager and the Admins until it works again.
 */
@Injectable()
export class HlsLinkCheckJob implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: JobQueue,
    private readonly notifications: NotificationService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    return this.queue.every('media.hls-check', this.config.schedules.hlsCheckMs, () =>
      this.sweep().then(() => undefined),
    );
  }

  async sweep(): Promise<HlsCheckResult> {
    const assets = await this.prisma.mediaAsset.findMany({
      where: {
        sourceMethod: MediaSourceMethod.HLS_URL,
        ingestStatus: MediaIngestStatus.READY,
        approvedInEpisode: { isNot: null },
      },
      include: {
        episode: {
          include: {
            movie: { select: { id: true, title: true, project: { select: { managerId: true, studioId: true } } } },
          },
        },
      },
    });

    let dead = 0;
    for (const asset of assets) {
      try {
        await probeHls(asset.sourceUrl!, { allowPrivate: this.config.media.allowPrivateUrls });
        await this.prisma.mediaAsset.update({ where: { id: asset.id }, data: { lastCheckedAt: new Date() } });
      } catch (error) {
        dead += 1;
        const reported = await this.prisma.notification.count({
          where: {
            type: NOTIFICATION_TYPE.HLS_LINK_DEAD,
            payload: { path: ['mediaAssetId'], equals: asset.id },
            createdAt: { gt: asset.lastCheckedAt ?? asset.createdAt },
          },
        });
        if (reported) continue;
        const { movie } = asset.episode;
        const studio = await this.notifications.studioAccountIds(movie.project?.studioId);
        // A live episode fails its viewers right now: the Admins hear of it too and may take it down.
        const admins = asset.episode.status === EpisodeStatus.PUBLISHED ? await this.notifications.adminIds() : [];
        await this.notifications.notify([...studio, movie.project?.managerId, ...admins], {
          type: NOTIFICATION_TYPE.HLS_LINK_DEAD,
          title: `Link video tập ${asset.episode.episodeNumber} của phim "${movie.title}" không còn hoạt động`,
          // One wording for the studio and the platform side: it names no role.
          body: `${(error as Error).message}. Cần sửa link hoặc giao lại tập.`,
          link: `/projects/${movie.id}/episodes/${asset.episodeId}`,
          payload: { projectId: movie.id, episodeId: asset.episodeId, mediaAssetId: asset.id },
        });
      }
    }
    return { checked: assets.length, dead };
  }
}
