import type { Episode, Movie, MovieProject } from '@prisma/client';
import type { PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import type { NotificationService } from 'src/modules/platform/notification/notification.service';

type ReleasedEpisode = Pick<Episode, 'id' | 'movieId' | 'episodeNumber'> & {
  movie: Pick<Movie, 'title'>;
  project: Pick<MovieProject, 'managerId' | 'studioId'>;
};

/**
 * An episode went out: its Content Manager and, since 13/12/2026, the studio that made it are told (the Admins follow
 * it through `ADMIN_FOLLOWED_TYPES`). The link is the episode page, the same path on the web portal and Studio Web.
 */
export async function tellReleased(
  tx: PrismaTx,
  notifications: NotificationService,
  episode: ReleasedEpisode,
  publicationId: string,
): Promise<void> {
  const studio = await notifications.studioAccountIds(episode.project.studioId, tx);
  await notifications.notify(
    [episode.project.managerId, ...studio],
    {
      type: NOTIFICATION_TYPE.EPISODE_PUBLISHED,
      title: `Tập ${episode.episodeNumber} của phim "${episode.movie.title}" đã phát hành`,
      link: `/projects/${episode.movieId}/episodes/${episode.id}`,
      payload: { projectId: episode.movieId, episodeId: episode.id, publicationId },
    },
    tx,
  );
}
