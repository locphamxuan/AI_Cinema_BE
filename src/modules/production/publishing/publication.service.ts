import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  EpisodeStatus,
  ProjectStatus,
  type Episode,
  type Movie,
  type Publication,
  UnpublishMode,
} from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { CdnPurgeService } from 'src/infrastructure/cdn/cdn-purge.service';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { EntitlementService } from 'src/modules/episode-access/entitlement/entitlement.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import { enqueueMovieEmbedding } from 'src/modules/recommendation/ai/movie-embedding.service';
import { ProjectLifecycleService } from 'src/modules/production/movie-project/project-lifecycle.service';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import {
  assertEpisodeStatus,
  assertProjectStatus,
  changedMeanwhile,
  DELIVERY_PROJECT_STATUSES,
} from 'src/modules/production/project-access/project-rules';
import { afterRemoval, tellBack, tellUnderMaintenance } from './audience-notice';
import type { PublishEpisodeRequestDto, UnpublishRequestDto } from './dto/publishing.request.dto';
import { EpisodeRevisionService } from './episode-revision.service';
import { isRefusal, withdrawFailedRelease } from './failed-release';
import { announceTakedown, assertProjectComplete, missingForRelease } from './release-gate';
import { RoomTerminationService } from 'src/modules/playback/watch-room/room-termination.service';
import { liftProject, WITH_PROJECT } from 'src/modules/production/project-access/project-relations';

/** A project releases episodes while the studio delivers, while it is fixed, and once complete. */
const RELEASING_PROJECT: ProjectStatus[] = [...DELIVERY_PROJECT_STATUSES, ProjectStatus.COMPLETED];

/** Releasable: checked and never released, taken down earlier, or already scheduled (reschedule). */
const RELEASABLE: EpisodeStatus[] = [
  EpisodeStatus.COMPLIANCE_PASSED,
  EpisodeStatus.UNPUBLISHED,
  EpisodeStatus.SCHEDULED,
];

type EpisodeWithMovie = Episode & { movie: Movie };

/**
 * MF-1 steps 12–16: the Content Manager schedules or publishes an episode with its reviewed version once they
 * confirmed it as the Final Film (BR-14, BR-19),
 * take it down, and complete the project once every episode is out (BR-38). The same gate is
 * enforced by database triggers, so no other code path can publish around it.
 */

@Injectable()
export class PublicationService {
  private readonly logger = new Logger(PublicationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly lifecycle: ProjectLifecycleService,
    private readonly auditLog: AuditLogService,
    private readonly notifications: NotificationService,
    private readonly revisions: EpisodeRevisionService,
    private readonly entitlements: EntitlementService,
    private readonly settings: PlatformSettingService,
    private readonly cdn: CdnPurgeService,
    private readonly roomTermination: RoomTerminationService,
    private readonly queue: JobQueue,
  ) {}

  async publish(episodeId: string, dto: PublishEpisodeRequestDto, user: AuthenticatedUser) {
    // MF-1: the Content Manager publishes (episode:publish), once the Final Film is confirmed.
    const episode = await this.access.episode(episodeId, user, 'read');
    assertProjectStatus(episode.project.status, RELEASING_PROJECT, 'publish');
    assertEpisodeStatus(episode.status, RELEASABLE, 'publish');
    const scheduledAt = dto.scheduledAt ? new Date(dto.scheduledAt) : null;
    if (scheduledAt && scheduledAt <= new Date()) {
      throw new BadRequestException('scheduledAt must be in the future; omit it to publish now');
    }
    const missing = await this.missingForRelease(episode);
    if (missing.length) {
      throw new ConflictException({ message: 'The episode cannot be released yet (BR-19)', details: missing });
    }
    await assertProjectComplete(this.prisma, episode.movieId, episodeId);

    let releasedMovieId: string | null = null;
    await this.prisma.$transaction(async (tx) => {
      const pending = await this.pendingPublication(tx, episodeId);
      const publication = pending
        ? await tx.publication.update({ where: { id: pending.id }, data: { scheduledAt, publishedById: user.id } })
        : await tx.publication.create({
            data: { episodeId, mediaAssetId: episode.approvedMediaAssetId!, scheduledAt, publishedById: user.id },
          });
      if (scheduledAt) {
        await this.moveEpisode(tx, episode, EpisodeStatus.SCHEDULED);
        await this.auditLog.record(
          {
            action: CONTENT_EVENT.EPISODE_SCHEDULED,
            entityType: 'Publication',
            entityId: publication.id,
            projectId: episode.movieId,
            actorId: user.id,
            payload: { episodeId, scheduledAt: scheduledAt.toISOString(), rescheduled: Boolean(pending) },
          },
          tx,
        );
      } else {
        releasedMovieId = await this.release(tx, publication, user.id);
      }
    });
    await enqueueMovieEmbedding(this.queue, releasedMovieId, this.logger);
    return this.list(episodeId, user);
  }

  /**
   * Takes a published episode down, to be fixed (REVISION, BR-56) or for good (REMOVAL, BR-52),
   * or cancels a release that is still scheduled.
   */
  async unpublish(publicationId: string, dto: UnpublishRequestDto, user: AuthenticatedUser) {
    const publication = await this.prisma.publication.findUnique({ where: { id: publicationId } });
    if (!publication) throw new NotFoundException('Publication not found');
    const episode = await this.access.episode(publication.episodeId, user, 'read');
    if (publication.unpublishedAt) throw new ConflictException('This release was already taken down');

    const live = publication.publishedAt !== null;
    assertEpisodeStatus(episode.status, [live ? EpisodeStatus.PUBLISHED : EpisodeStatus.SCHEDULED], 'unpublish');
    if (live && !dto.mode) {
      throw new BadRequestException(
        'Say whether the episode is taken down to be fixed (REVISION) or for good (REMOVAL)',
      );
    }
    const mode = live ? dto.mode! : null;
    // BR-102: a stopped project gets no new delivery, so its episodes can only be taken down for good.
    if (mode === UnpublishMode.REVISION) assertProjectStatus(episode.project.status, RELEASING_PROJECT, 'send back');
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.publication.updateMany({
        where: { id: publicationId, unpublishedAt: null, publishedAt: live ? { not: null } : null },
        data: {
          unpublishedAt: new Date(),
          unpublishReason: dto.reason,
          unpublishNote: dto.note.trim(),
          unpublishMode: mode,
          unpublishedById: user.id,
        },
      });
      if (count === 0) throw changedMeanwhile('The release changed meanwhile; reload it');
      if (mode === UnpublishMode.REVISION) {
        await this.revisions.sendBack(tx, publication, user.id, dto.note.trim());
        await tellUnderMaintenance(tx, this.notifications, episode);
      } else {
        // A cancelled schedule goes back to the checked state; a removed episode can be released again.
        await this.moveEpisode(tx, episode, live ? EpisodeStatus.UNPUBLISHED : EpisodeStatus.COMPLIANCE_PASSED);
        // BR-52: an episode taken down for good is paid back, so nobody keeps Coins for content
        // that is gone. The refunds commit with the take-down, never after it.
        if (mode === UnpublishMode.REMOVAL && live && (await this.settings.get()).refundOnRemoval) {
          await this.entitlements.refundEpisodeRemoval(tx, episode.id, dto.reason);
        }
        if (live)
          await afterRemoval(tx, { notifications: this.notifications, auditLog: this.auditLog }, episode, user.id);
      }
      await this.auditLog.record(
        {
          action: CONTENT_EVENT.EPISODE_UNPUBLISHED,
          entityType: 'Publication',
          entityId: publicationId,
          projectId: episode.movieId,
          actorId: user.id,
          payload: { episodeId: episode.id, mode, reason: dto.reason, note: dto.note.trim(), cancelledSchedule: !live },
        },
        tx,
      );
      if (live) await announceTakedown(tx, this.notifications, episode, { mode, note: dto.note.trim(), publicationId });
    });
    // The episode is down: drop its HLS objects from the edge cache, so a signed URL issued
    // before the take-down cannot keep playing cached segments. Best effort, never blocking.
    if (live) await this.cdn.purgeAsset(publication.mediaAssetId);
    // Edge 1.4 (BR-69): a live takedown reaches every watch room on the episode at once.
    if (live) await this.roomTermination.episodeTakenDown(episode.id);
    return this.list(episode.id, user);
  }

  /** Every release of an episode, newest first. */
  async list(episodeId: string, user: AuthenticatedUser) {
    await this.access.episode(episodeId, user, 'read');
    return this.prisma.publication.findMany({
      where: { episodeId },
      orderBy: { createdAt: 'desc' },
      include: {
        publishedBy: { select: { id: true, fullName: true } },
        unpublishedBy: { select: { id: true, fullName: true } },
      },
    });
  }

  /** Step 14 for scheduled releases that are due; returns how many went out. */
  async publishDue(now = new Date()): Promise<number> {
    const due = await this.prisma.publication.findMany({
      where: { scheduledAt: { lte: now }, publishedAt: null, unpublishedAt: null },
      orderBy: { scheduledAt: 'asc' },
    });
    let released = 0;
    for (const publication of due) {
      try {
        const movieId = await this.prisma.$transaction((tx) => this.release(tx, publication, null));
        released += 1;
        await enqueueMovieEmbedding(this.queue, movieId, this.logger);
      } catch (error) {
        this.logger.error(`Scheduled release ${publication.id} failed: ${(error as Error).message}`);
        // A refusal (business rule, database gate) would fail every later sweep the same way:
        // the schedule is withdrawn and the Content Manager told, instead of retrying it forever.
        // An outage is left due, so the next sweep tries again.
        if (isRefusal(error)) await this.withdraw(publication, (error as Error).message);
      }
    }
    return released;
  }

  private async withdraw(publication: Publication, cause: string): Promise<void> {
    try {
      await this.prisma.$transaction((tx) =>
        withdrawFailedRelease(tx, publication, cause, { auditLog: this.auditLog, notifications: this.notifications }),
      );
    } catch (error) {
      this.logger.error(`Withdrawing scheduled release ${publication.id} failed: ${(error as Error).message}`);
    }
  }

  /** What still blocks the release (BR-19, step 12); empty when it can go out. */
  missingForRelease(episode: EpisodeWithMovie): Promise<string[]> {
    return missingForRelease(this.prisma, episode);
  }

  /** Publishes now; returns the movie id so callers can queue its embedding after the transaction. */
  private async release(tx: PrismaTx, publication: Publication, actorId: string | null): Promise<string> {
    const now = new Date();
    const { count } = await tx.publication.updateMany({
      where: { id: publication.id, publishedAt: null, unpublishedAt: null },
      data: { publishedAt: now },
    });
    if (count === 0) throw changedMeanwhile('The release changed meanwhile; reload it');
    const episode = liftProject(
      await tx.episode.findUniqueOrThrow({ where: { id: publication.episodeId }, include: WITH_PROJECT }),
    );
    // A scheduled release of a project stopped meanwhile never goes out (BR-39).
    assertProjectStatus(episode.project.status, RELEASING_PROJECT, 'publish');
    await this.moveEpisode(tx, episode, EpisodeStatus.PUBLISHED);
    if (episode.revisionStartedAt) {
      // The fixed version is out: no longer shown as under maintenance (BR-56).
      await tx.episode.update({ where: { id: episode.id }, data: { revisionStartedAt: null } });
      await tellBack(tx, this.notifications, episode);
    }
    await this.auditLog.record(
      {
        action: CONTENT_EVENT.EPISODE_PUBLISHED,
        entityType: 'Publication',
        entityId: publication.id,
        projectId: episode.movieId,
        actorId,
        payload: {
          episodeId: episode.id,
          mediaAssetId: publication.mediaAssetId,
          coinPrice: episode.coinPrice,
          afterRevision: episode.revisionStartedAt !== null,
        },
      },
      tx,
    );
    await this.notifications.notify(
      [episode.project.managerId],
      {
        type: NOTIFICATION_TYPE.EPISODE_PUBLISHED,
        title: `Tập ${episode.episodeNumber} của phim "${episode.movie.title}" đã phát hành`,
        link: `/projects/${episode.movieId}/episodes/${episode.id}`,
        payload: { projectId: episode.movieId, episodeId: episode.id, publicationId: publication.id },
      },
      tx,
    );
    await this.lifecycle.completeIfAllPublished(episode.movieId, tx);
    return episode.movieId;
  }

  /** The scheduled release of an episode not out yet, if any. */
  private pendingPublication(tx: PrismaTx, episodeId: string) {
    return tx.publication.findFirst({ where: { episodeId, publishedAt: null, unpublishedAt: null } });
  }

  private async moveEpisode(tx: PrismaTx, episode: Episode, status: EpisodeStatus) {
    const { count } = await tx.episode.updateMany({
      where: { id: episode.id, status: episode.status },
      data: { status },
    });
    if (count === 0) throw changedMeanwhile('The episode changed meanwhile; reload it');
  }
}
