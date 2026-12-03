import { ConflictException, Injectable } from '@nestjs/common';
import {
  ContentReviewDecision,
  EpisodeStatus,
  MediaIngestStatus,
  type Episode,
  type MediaAsset,
  type Movie,
  type MovieProject,
} from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import {
  assertEpisodeStatus,
  assertProjectStatus,
  changedMeanwhile,
  DELIVERY_PROJECT_STATUSES,
} from 'src/modules/production/project-access/project-rules';
import { StudioMailService } from 'src/modules/production/studio/studio-mail.service';
import { reopenOnChanges } from 'src/modules/production/studio-handoff/milestone/deliver-on-submission';
import type { ReviewMediaRequestDto } from './dto/content-review.request.dto';

/** Until it is scheduled, a reviewed episode can still be sent back to the studio. */
export const REVIEWED_STATUSES: EpisodeStatus[] = [
  EpisodeStatus.APPROVED,
  EpisodeStatus.LABELED,
  EpisodeStatus.COMPLIANCE_PASSED,
];

/** 409 for a review step on a version that is not the one the episode is reviewed with. */
function notCurrentVersion(): ConflictException {
  return new ConflictException({
    message: 'This is not the version under review; open the latest one',
    details: { reason: 'NOT_CURRENT_VERSION' },
  });
}

/** BR-31: an actual length this far from the target is flagged on the review sheet. */
const DURATION_WARNING_RATIO = 0.2;

/** A delivered version with its episode, the episode's catalog movie and its project. */
export type ReviewedAsset = MediaAsset & { episode: Episode & { movie: Movie; project: MovieProject } };

/** MF-1 §5: the Reviewer approves a delivered version or asks the studio for changes directly (BR-16, BR-18). */
@Injectable()
export class ContentReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly auditLog: AuditLogService,
    private readonly notifications: NotificationService,
    private readonly mails: StudioMailService,
  ) {}

  async review(mediaAssetId: string, dto: ReviewMediaRequestDto, user: AuthenticatedUser) {
    const asset = await this.access.mediaAsset(mediaAssetId, user, 'manager');
    assertProjectStatus(asset.episode.project.status, DELIVERY_PROJECT_STATUSES, 'review media');

    // While the episode is IN_REVIEW only its newest delivery is judged, never an older version that was READY.
    if (asset.episode.status === EpisodeStatus.IN_REVIEW) await this.assertLatestVersion(asset);
    if (dto.decision === ContentReviewDecision.CHANGES_REQUESTED) {
      this.assertUnderReview(asset, [EpisodeStatus.IN_REVIEW, ...REVIEWED_STATUSES]);
      await this.announce(
        await this.prisma.$transaction((tx) => this.requestChanges(tx, asset, user.id, dto.comments!.trim())),
      );
    } else {
      this.assertUnderReview(asset, [EpisodeStatus.IN_REVIEW]);
      await this.announce(
        await this.prisma.$transaction((tx) => this.approve(tx, asset, user.id, dto.comments?.trim() || null)),
      );
    }
    return this.sheet(mediaAssetId, user);
  }

  /**
   * Sends the version back: the episode waits for a new delivery and loses its approved version,
   * so a later delivery is reviewed, labeled and checked again (BR-18). Also used by a failed
   * compliance check (BR-42) and by a published episode taken down to be fixed (BR-56). Returns the email telling
   * the studio: pass it to announce() once the transaction committed.
   */
  async requestChanges(
    tx: PrismaTx,
    asset: ReviewedAsset,
    reviewerId: string,
    comments: string,
  ): Promise<string | null> {
    const { episode } = asset;
    const { count } = await tx.episode.updateMany({
      where: {
        id: episode.id,
        OR: [
          { status: EpisodeStatus.IN_REVIEW },
          { status: { in: [...REVIEWED_STATUSES, EpisodeStatus.PUBLISHED] }, approvedMediaAssetId: asset.id },
        ],
      },
      data: {
        status: EpisodeStatus.CHANGES_REQUESTED,
        approvedMediaAssetId: null,
        finalConfirmedAt: null,
        finalConfirmedById: null,
      },
    });
    if (count === 0) throw changedMeanwhile('The episode changed meanwhile; reload it');
    await reopenOnChanges(tx, this.auditLog, {
      handoffId: asset.studioHandoffId,
      projectId: episode.movieId,
      reviewerId,
    });
    const review = await tx.contentReview.create({
      data: { mediaAssetId: asset.id, reviewerId, decision: ContentReviewDecision.CHANGES_REQUESTED, comments },
    });
    await this.auditLog.record(
      {
        action: CONTENT_EVENT.CONTENT_CHANGES_REQUESTED,
        entityType: 'ContentReview',
        entityId: review.id,
        projectId: episode.movieId,
        actorId: reviewerId,
        payload: { episodeId: episode.id, mediaAssetId: asset.id, version: asset.version, comments },
      },
      tx,
    );
    // MF-1 §5 (07/11/2026): the Reviewer works with the studio directly; its accounts see the request on the portal.
    await this.notifications.notify(
      await this.notifications.studioAccountIds(episode.project.studioId, tx),
      {
        type: NOTIFICATION_TYPE.CONTENT_CHANGES_REQUESTED,
        title: `AI Cinema yêu cầu sửa tập ${episode.episodeNumber} của phim "${episode.movie.title}"`,
        body: `Sửa theo góp ý rồi gửi lại bản mới: ${comments}`,
        link: `/projects/${episode.movieId}`,
        payload: { projectId: episode.movieId, episodeId: episode.id, mediaAssetId: asset.id },
      },
      tx,
    );
    return this.mailStudio(tx, asset, `Yêu cầu sửa tập ${episode.episodeNumber} của phim "${episode.movie.title}"`, [
      `AI Cinema yêu cầu sửa tập ${episode.episodeNumber} (bản ${asset.version}) của phim "${episode.movie.title}":`,
      comments,
      'Sau khi sửa, vui lòng nộp lại bản mới trên Cổng hãng phim.',
    ]);
  }

  /** Sends the email a review queued, once its transaction committed. */
  announce(mailId: string | null): Promise<void> {
    return this.mails.dispatch(mailId);
  }

  /** The Reviewer in charge is the studio's contact on the films, whoever triggered the message. */
  private mailStudio(tx: PrismaTx, asset: ReviewedAsset, subject: string, lines: string[]): Promise<string | null> {
    const { episode } = asset;
    return this.mails.queue(tx, {
      studioId: episode.project.studioId,
      senderId: episode.project.managerId,
      subject: `[AI Cinema] ${subject}`,
      lines,
      portalPath: `/projects/${episode.movieId}/episodes/${episode.id}`,
      failureLink: `/projects/${episode.movieId}/episodes/${episode.id}`,
    });
  }

  /** Everything the Reviewer looks at for one version: disclosure, length, history, label, compliance. */
  async sheet(mediaAssetId: string, user: AuthenticatedUser) {
    await this.access.mediaAsset(mediaAssetId, user, 'read');
    const asset = await this.prisma.mediaAsset.findUniqueOrThrow({
      where: { id: mediaAssetId },
      include: {
        episode: {
          include: { movie: { select: { id: true, title: true, project: { select: { status: true } } } } },
        },
        submittedBy: { select: { id: true, fullName: true } },
        studioHandoff: { select: { id: true, studio: { select: { id: true, name: true } } } },
        contentReviews: {
          orderBy: { createdAt: 'desc' },
          include: { reviewer: { select: { id: true, fullName: true } } },
        },
        aiContentLabel: { include: { policy: { select: { id: true, name: true, documentReference: true } } } },
        complianceChecks: {
          orderBy: { checkType: 'asc' },
          include: { policy: { select: { id: true, name: true, documentReference: true } } },
        },
      },
    });
    const { episode, ...rest } = asset;
    return {
      ...rest,
      episode: {
        id: episode.id,
        episodeNumber: episode.episodeNumber,
        title: episode.title,
        status: episode.status,
        targetDurationSeconds: episode.targetDurationSeconds,
        movie: { id: episode.movie.id, title: episode.movie.title, status: episode.movie.project?.status },
      },
      isApprovedVersion: episode.approvedMediaAssetId === asset.id,
      durationCheck: durationCheck(episode.targetDurationSeconds, asset.durationSeconds),
    };
  }

  /** Throws unless `asset` is the version the episode is being reviewed with, in one of `allowed`. */
  assertUnderReview(asset: ReviewedAsset, allowed: EpisodeStatus[]): void {
    const { episode } = asset;
    assertEpisodeStatus(episode.status, allowed, 'review this version');
    const current =
      episode.status === EpisodeStatus.IN_REVIEW
        ? asset.ingestStatus === MediaIngestStatus.READY
        : episode.approvedMediaAssetId === asset.id;
    if (!current) throw notCurrentVersion();
  }

  private async assertLatestVersion(asset: ReviewedAsset): Promise<void> {
    const latest = await this.prisma.mediaAsset.findFirst({
      where: { episodeId: asset.episodeId },
      orderBy: { version: 'desc' },
      select: { id: true },
    });
    if (latest?.id !== asset.id) throw notCurrentVersion();
  }

  private async approve(
    tx: PrismaTx,
    asset: ReviewedAsset,
    reviewerId: string,
    comments: string | null,
  ): Promise<string | null> {
    const { episode } = asset;
    const { count } = await tx.episode.updateMany({
      where: { id: episode.id, status: EpisodeStatus.IN_REVIEW },
      data: { status: EpisodeStatus.APPROVED, approvedMediaAssetId: asset.id },
    });
    if (count === 0) throw changedMeanwhile('The episode changed meanwhile; reload it');
    const review = await tx.contentReview.create({
      data: { mediaAssetId: asset.id, reviewerId, decision: ContentReviewDecision.APPROVED, comments },
    });
    await this.auditLog.record(
      {
        action: CONTENT_EVENT.CONTENT_APPROVED,
        entityType: 'ContentReview',
        entityId: review.id,
        projectId: episode.movieId,
        actorId: reviewerId,
        payload: { episodeId: episode.id, mediaAssetId: asset.id, version: asset.version },
      },
      tx,
    );
    await this.notifications.notify(
      await this.notifications.studioAccountIds(episode.project.studioId, tx),
      {
        type: NOTIFICATION_TYPE.CONTENT_APPROVED,
        title: `Tập ${episode.episodeNumber} của phim "${episode.movie.title}" đã được duyệt`,
        body: `Bản ${asset.version} chuyển sang gắn nhãn AI và kiểm tra tuân thủ.`,
        link: `/projects/${episode.movieId}`,
        payload: { projectId: episode.movieId, episodeId: episode.id, mediaAssetId: asset.id },
      },
      tx,
    );
    return this.mailStudio(tx, asset, `Tập ${episode.episodeNumber} của phim "${episode.movie.title}" đã được duyệt`, [
      `AI Cinema đã duyệt bản ${asset.version} của tập ${episode.episodeNumber}, phim "${episode.movie.title}".`,
      'Tập phim chuyển sang gắn nhãn AI và kiểm tra tuân thủ.',
    ]);
  }
}

/** BR-31: no limit on length, only a warning when the delivery strays far from the target. */
export function durationCheck(targetSeconds: number, actualSeconds: number | null) {
  if (actualSeconds === null) return { targetSeconds, actualSeconds, deviationSeconds: null, warning: false };
  const deviationSeconds = actualSeconds - targetSeconds;
  return {
    targetSeconds,
    actualSeconds,
    deviationSeconds,
    warning: Math.abs(deviationSeconds) > targetSeconds * DURATION_WARNING_RATIO,
  };
}
