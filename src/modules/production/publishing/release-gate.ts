import { ComplianceResult, EpisodeStatus, type Episode, type Movie, type MovieProject } from '@prisma/client';
import { ConflictException } from '@nestjs/common';
import type { PrismaService, PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import type { NotificationService } from 'src/modules/platform/notification/notification.service';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { LABEL_FOR_RELEASE, labelProblem } from 'src/modules/production/content-review/ai-label-rules';

const COMPLIANCE_ITEMS = 4;

/** What still blocks the release of an episode (BR-19, step 12); empty when it can go out. */
export async function missingForRelease(
  db: PrismaService | PrismaTx,
  episode: Episode & { movie: Movie },
): Promise<string[]> {
  const missing: string[] = [];
  const mediaAssetId = episode.approvedMediaAssetId;
  if (!mediaAssetId) missing.push('an approved media version');
  if (episode.status === EpisodeStatus.COMPLIANCE_PASSED && !episode.finalConfirmedAt) {
    missing.push('the Final Film confirmation of the Reviewer');
  }
  if (episode.coinPrice === null) missing.push('a Coin price (BR-29)');
  if (!episode.movie.synopsis?.trim()) missing.push('the movie synopsis');
  if (mediaAssetId) {
    const [label, passed] = await Promise.all([
      db.aiContentLabel.findUnique({ where: { mediaAssetId }, select: LABEL_FOR_RELEASE }),
      db.complianceCheck.count({ where: { mediaAssetId, result: ComplianceResult.PASS } }),
    ]);
    const labelMissing = labelProblem(label);
    if (labelMissing) missing.push(labelMissing);
    if (passed < COMPLIANCE_ITEMS) missing.push('a passed compliance check (BR-42)');
  }
  return missing;
}

/**
 * BR-52/BR-56: when a published episode is taken down, the Content Manager in charge learns it
 * with the reason (the Admins follow along through the MF-1 fan-out); the studio is told by the revision itself.
 */
export function announceTakedown(
  tx: PrismaTx,
  notifications: NotificationService,
  episode: Episode & { movie: Movie; project: MovieProject },
  takedown: { mode: string | null; note: string; publicationId: string },
): Promise<void> {
  const fixed = takedown.mode === 'REVISION';
  return notifications.notify(
    [episode.project.managerId],
    {
      type: NOTIFICATION_TYPE.EPISODE_UNPUBLISHED,
      title: `Tập ${episode.episodeNumber} của phim "${episode.movie.title}" đã bị gỡ ${fixed ? 'để sửa' : 'hẳn'}`,
      body: takedown.note,
      link: `/projects/${episode.movieId}/episodes/${episode.id}`,
      payload: {
        projectId: episode.movieId,
        episodeId: episode.id,
        publicationId: takedown.publicationId,
        mode: takedown.mode,
      },
    },
    tx,
  );
}

/** Episodes that no longer hold a release back: finished and confirmed, on their way out, out, or removed. */
const PROJECT_DONE_STATUSES = [
  EpisodeStatus.COMPLIANCE_PASSED,
  EpisodeStatus.SCHEDULED,
  EpisodeStatus.PUBLISHED,
  EpisodeStatus.UNPUBLISHED,
] as const;

/**
 * Owner, 03/12/2026: a movie goes out only once it is finished. Every other episode of the project must be ready
 * too (Final Film confirmed after compliance), already scheduled, published, or taken down for good, so members
 * never see a later season or episode before the earlier ones.
 */
export async function assertProjectComplete(
  db: PrismaService | PrismaTx,
  movieId: string,
  episodeId: string,
): Promise<void> {
  const unfinished = await db.episode.findMany({
    where: {
      movieId,
      id: { not: episodeId },
      OR: [
        { status: { notIn: [...PROJECT_DONE_STATUSES] } },
        { status: EpisodeStatus.COMPLIANCE_PASSED, finalConfirmedAt: null },
      ],
    },
    select: { episodeNumber: true },
    orderBy: { episodeNumber: 'asc' },
  });
  if (unfinished.length) {
    throw new ConflictException({
      message: 'Every episode of the project must be finished before any of them is released',
      details: { reason: 'PROJECT_NOT_COMPLETE', episodeNumbers: unfinished.map((e) => e.episodeNumber) },
    });
  }
}
