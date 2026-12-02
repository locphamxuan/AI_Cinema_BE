import { EpisodeStatus, ProjectStatus, UserRole, type Episode, type Movie } from '@prisma/client';
import type { PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import type { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NOTIFICATION_TYPE, type NotificationType } from 'src/modules/platform/notification/notification-types';
import type { NotificationService } from 'src/modules/platform/notification/notification.service';
import { VISIBLE_EPISODE } from 'src/modules/catalog/episode-visibility';

type ShownEpisode = Pick<Episode, 'id' | 'movieId' | 'episodeNumber'> & { movie: Pick<Movie, 'title'> };

/** A project whose last episode went down for good becomes REMOVED from any of these (owner, 2026-12-01). */
const REMOVABLE_FROM: ProjectStatus[] = [
  ProjectStatus.IN_PRODUCTION,
  ProjectStatus.UNDER_REVISION,
  ProjectStatus.COMPLETED,
  ProjectStatus.STOPPED,
];

/** Members who watched, saved, liked or bought the film: they are told what happens to it. */
export async function audienceOf(tx: PrismaTx, movieId: string): Promise<string[]> {
  const rows = await Promise.all([
    tx.watchProgress.findMany({ where: { episode: { movieId } }, select: { userId: true }, distinct: ['userId'] }),
    tx.episodeAccess.findMany({ where: { episode: { movieId } }, select: { userId: true }, distinct: ['userId'] }),
    tx.movieLike.findMany({ where: { movieId }, select: { userId: true } }),
    tx.savedMovie.findMany({ where: { movieId }, select: { userId: true } }),
  ]);
  return [...new Set(rows.flat().map((row) => row.userId))];
}

function tell(
  tx: PrismaTx,
  notifications: NotificationService,
  to: string[],
  type: NotificationType,
  episode: ShownEpisode,
  title: string,
) {
  return notifications.notify(
    to,
    { type, title, link: `/movie/${episode.movieId}`, payload: { movieId: episode.movieId, episodeId: episode.id } },
    tx,
  );
}

/** A released episode went back to be fixed: its viewers see it under maintenance until the fix is out. */
export async function tellUnderMaintenance(tx: PrismaTx, notifications: NotificationService, episode: ShownEpisode) {
  const title = `Tập ${episode.episodeNumber} của phim "${episode.movie.title}" đang được sửa, sẽ phát lại khi xong`;
  await tell(
    tx,
    notifications,
    await audienceOf(tx, episode.movieId),
    NOTIFICATION_TYPE.EPISODE_UNDER_MAINTENANCE,
    episode,
    title,
  );
}

/** The fixed version of an episode is out again. */
export async function tellBack(tx: PrismaTx, notifications: NotificationService, episode: ShownEpisode) {
  const title = `Tập ${episode.episodeNumber} của phim "${episode.movie.title}" đã sửa xong và xem lại được`;
  await tell(tx, notifications, await audienceOf(tx, episode.movieId), NOTIFICATION_TYPE.EPISODE_BACK, episode, title);
}

/**
 * An episode went down for good. While the film keeps another episode its viewers are told about this one; once no
 * episode is left for the audience every member is told the film is gone (the CM's note stays internal). When every
 * episode of the project is down for good, the project is REMOVED: final, and the Admin may then delete it.
 */
export async function afterRemoval(
  tx: PrismaTx,
  deps: { notifications: NotificationService; auditLog: AuditLogService },
  episode: ShownEpisode,
  actorId: string,
): Promise<void> {
  const { movieId } = episode;
  const watchable = await tx.episode.count({ where: { movieId, ...VISIBLE_EPISODE } });
  if (watchable) {
    const title = `Tập ${episode.episodeNumber} của phim "${episode.movie.title}" đã được gỡ khỏi nền tảng`;
    await tell(
      tx,
      deps.notifications,
      await audienceOf(tx, movieId),
      NOTIFICATION_TYPE.EPISODE_REMOVED,
      episode,
      title,
    );
  } else {
    const members = await tx.user.findMany({ where: { role: UserRole.MEMBER, isActive: true }, select: { id: true } });
    const title = `Phim "${episode.movie.title}" đã được gỡ khỏi nền tảng`;
    await tell(
      tx,
      deps.notifications,
      members.map((member) => member.id),
      NOTIFICATION_TYPE.MOVIE_REMOVED,
      episode,
      title,
    );
  }

  const left = await tx.episode.count({ where: { movieId, status: { not: EpisodeStatus.UNPUBLISHED } } });
  if (left) return;
  const { count } = await tx.movieProject.updateMany({
    where: { id: movieId, status: { in: REMOVABLE_FROM } },
    data: { status: ProjectStatus.REMOVED },
  });
  if (!count) return;
  await deps.auditLog.record(
    {
      action: CONTENT_EVENT.PROJECT_REMOVED,
      entityType: 'MovieProject',
      entityId: movieId,
      projectId: movieId,
      actorId,
    },
    tx,
  );
}
