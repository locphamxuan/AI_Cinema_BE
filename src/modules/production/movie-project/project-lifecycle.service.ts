import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import {
  ContractStatus,
  EpisodeStatus,
  ProjectStatus,
  StudioMilestoneStatus,
  UnpublishReason,
  UserRole,
} from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import {
  assertProjectStatus,
  changedMeanwhile,
  DELIVERY_PROJECT_STATUSES,
  OPEN_PROJECT_STATUSES,
} from 'src/modules/production/project-access/project-rules';
import { PublicationService } from 'src/modules/production/publishing/publication.service';

const projectLink = (projectId: string) => `/projects/${projectId}`;

/** Status changes of a movie project (§4.1.2). */
@Injectable()
export class ProjectLifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly notifications: NotificationService,
    private readonly auditLog: AuditLogService,
  ) {}

  /** Throws unless the account is active and holds the role, e.g. the Content Manager the Admin hands a project to. */
  async assertActive(userId: string, role: UserRole): Promise<void> {
    const account = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, isActive: true },
    });
    if (account?.role !== role || !account.isActive) {
      throw new BadRequestException(`Pick an active ${role} account`);
    }
  }

  /** The Content Manager is told which studio the project works with whenever it changes. */
  async announceStudio(projectId: string, studio: { id: string; name: string }, tx?: PrismaTx): Promise<void> {
    const project = await (tx ?? this.prisma).movieProject.findUniqueOrThrow({
      where: { id: projectId },
      include: { movie: { select: { title: true } } },
    });
    await this.notifications.notify(
      [project.managerId],
      {
        type: NOTIFICATION_TYPE.STUDIO_SELECTED,
        title: `Dự án "${project.movie.title}" làm việc với Studio "${studio.name}"`,
        body: 'Studio sản xuất của dự án đã được chọn; hợp đồng gửi Studio sau khi kịch bản được chốt.',
        link: projectLink(projectId),
        payload: { projectId, studioId: studio.id },
      },
      tx,
    );
  }

  /**
   * Oversight (2026-11-28): the Admin hands a project to another Content Manager, e.g. when its manager left or broke
   * the platform policy. Everything pending on the project follows it; both managers are told.
   */
  async reassignManager(projectId: string, managerId: string, reason: string, user: AuthenticatedUser): Promise<void> {
    const project = await this.access.project(projectId, user, 'read');
    if (project.managerId === managerId) throw new BadRequestException('This Content Manager already owns the project');
    await this.assertActive(managerId, UserRole.CONTENT_MANAGER);

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.movieProject.updateMany({
        where: { id: projectId, managerId: project.managerId },
        data: { managerId },
      });
      if (count === 0) throw changedMeanwhile('The project changed meanwhile; reload it');
      await this.notifications.notify(
        [managerId],
        {
          type: NOTIFICATION_TYPE.PROJECT_ASSIGNED,
          title: `Bạn được giao phụ trách dự án phim "${project.movie.title}"`,
          body: reason.trim(),
          link: projectLink(projectId),
          payload: { projectId },
        },
        tx,
      );
      await this.notifications.notify(
        [project.managerId],
        {
          type: NOTIFICATION_TYPE.PROJECT_ASSIGNED,
          title: `Dự án phim "${project.movie.title}" đã được giao cho người khác phụ trách`,
          body: reason.trim(),
          link: projectLink(projectId),
          payload: { projectId },
        },
        tx,
      );
      await this.auditLog.record(
        {
          action: CONTENT_EVENT.PROJECT_ASSIGNED,
          entityType: 'MovieProject',
          entityId: projectId,
          projectId,
          actorId: user.id,
          payload: { managerId, previousManagerId: project.managerId, reason: reason.trim() },
        },
        tx,
      );
    });
  }

  /**
   * Stop a project after contract signed.
   * - If no signed contract: delegates to cancel (direct cancellation).
   * - If signed contract: marks project as STOPPED with reason saved.
   * - If completed: throws error (should unpublish movies instead).
   */
  async stop(projectId: string, reason: string, user: AuthenticatedUser): Promise<void> {
    const role = (await this.access.oversees(user)) ? 'read' : 'manager';
    const project = await this.access.project(projectId, user, role);

    // Check if project is completed
    if (project.status === ProjectStatus.COMPLETED || project.status === ProjectStatus.UNDER_REVISION) {
      throw new ConflictException(
        'Dự án đã hoàn thành. Không thể dùng chức năng dừng dự án; hãy gỡ phim khỏi nền tảng thay vào đó.',
      );
    }

    // Check if there's a signed contract
    const signedContract = await this.prisma.contract.findFirst({
      where: { projectId, status: ContractStatus.SIGNED },
      select: { id: true },
    });

    // If no signed contract, delegate to cancel (direct cancellation)
    if (!signedContract) {
      return this.cancel(projectId, reason, user);
    }

    // Project has signed contract: mark as STOPPED with reason
    assertProjectStatus(project.status, OPEN_PROJECT_STATUSES, 'stop the project');

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.movieProject.updateMany({
        where: { id: projectId, status: { in: OPEN_PROJECT_STATUSES } },
        data: {
          status: ProjectStatus.STOPPED,
          stopReason: reason.trim(),
          stoppedAt: new Date(),
        },
      });
      if (count === 0) throw changedMeanwhile('The project changed meanwhile; reload it');

      // Withdraw scheduled releases
      const withdrawn = await this.withdrawScheduledReleases(tx, projectId, reason, user.id);

      // Notify studio and manager
      const studio = await this.notifications.studioAccountIds(project.studioId, tx);
      await this.notifications.notify(
        [project.managerId, ...studio],
        {
          type: NOTIFICATION_TYPE.PROJECT_CANCELLED,
          title: `Dự án phim "${project.movie.title}" đã bị dừng`,
          body: reason,
          link: projectLink(projectId),
        },
        tx,
      );

      await this.auditLog.record(
        {
          action: CONTENT_EVENT.PROJECT_CANCELLED,
          entityType: 'MovieProject',
          entityId: projectId,
          projectId,
          actorId: user.id,
          payload: { reason, withdrawnReleases: withdrawn, stopped: true },
        },
        tx,
      );
    });
  }

  /**
   * BR-39: cancel while no episode was ever published; the fees committed to studios stay a cost. Releases
   * still scheduled are withdrawn with it, so the scheduler never puts them out.
   */
  async cancel(projectId: string, reason: string, user: AuthenticatedUser): Promise<void> {
    // Its Content Manager cancels an own project; the Admin cancels any project, as oversight (2026-11-28).
    const role = (await this.access.oversees(user)) ? 'read' : 'manager';
    const project = await this.access.project(projectId, user, role);
    assertProjectStatus(project.status, OPEN_PROJECT_STATUSES, 'cancel the project');
    const published = await this.prisma.publication.count({
      where: { episode: { movieId: projectId }, publishedAt: { not: null } },
    });
    if (published) throw new ConflictException('An episode of this project was already published (BR-39)');

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.movieProject.updateMany({
        where: { id: projectId, status: { in: OPEN_PROJECT_STATUSES } },
        data: { status: ProjectStatus.CANCELLED, cancelReason: reason.trim(), cancelledAt: new Date() },
      });
      if (count === 0) throw changedMeanwhile('The project changed meanwhile; reload it');
      const withdrawn = await this.withdrawScheduledReleases(tx, projectId, reason, user.id);
      const closedDeals = await this.closeOpenDeals(tx, projectId);
      const studio = await this.notifications.studioAccountIds(project.studioId, tx);
      await this.notifications.notify(
        [project.managerId, ...studio],
        {
          type: NOTIFICATION_TYPE.PROJECT_CANCELLED,
          title: `Dự án phim "${project.movie.title}" đã bị huỷ`,
          body: reason,
          link: projectLink(projectId),
        },
        tx,
      );
      await this.auditLog.record(
        {
          action: CONTENT_EVENT.PROJECT_CANCELLED,
          entityType: 'MovieProject',
          entityId: projectId,
          projectId,
          actorId: user.id,
          payload: { reason, withdrawnReleases: withdrawn, ...closedDeals },
        },
        tx,
      );
    });
  }

  /** The rounds still negotiated and the hand-offs not yet signed end with the project: nobody can sign them later. */
  private async closeOpenDeals(tx: PrismaTx, projectId: string) {
    const contracts = await tx.contract.updateMany({
      where: {
        projectId,
        status: { in: [ContractStatus.SENT, ContractStatus.STUDIO_SIGNED, ContractStatus.ADMIN_COUNTERED] },
      },
      data: { status: ContractStatus.SUPERSEDED },
    });
    const handoffs = await tx.studioHandoff.updateMany({
      where: { projectId, milestoneStatus: StudioMilestoneStatus.BRIEF_SENT },
      data: { milestoneStatus: StudioMilestoneStatus.SUPERSEDED, statusNote: 'Dự án đã bị huỷ' },
    });
    return { closedContracts: contracts.count, closedHandoffs: handoffs.count };
  }

  /** Withdraws the scheduled releases of a cancelled project; returns how many there were. */
  private async withdrawScheduledReleases(tx: PrismaTx, projectId: string, reason: string, actorId: string) {
    const { count } = await tx.publication.updateMany({
      where: { episode: { movieId: projectId }, publishedAt: null, unpublishedAt: null },
      data: {
        unpublishedAt: new Date(),
        unpublishReason: UnpublishReason.MANUAL,
        unpublishNote: `Project cancelled: ${reason.trim()}`,
        unpublishedById: actorId,
      },
    });
    await tx.episode.updateMany({
      where: { movieId: projectId, status: EpisodeStatus.SCHEDULED },
      data: { status: EpisodeStatus.COMPLIANCE_PASSED },
    });
    return count;
  }

  /**
   * Step 16: the project is COMPLETED once every episode is out (BR-38), and again once the
   * episodes taken down to be fixed are back (BR-56). An episode taken down for good does not
   * hold the project open.
   */
  async completeIfAllPublished(projectId: string, tx: PrismaTx): Promise<boolean> {
    const pending = await tx.episode.count({
      where: { movieId: projectId, status: { notIn: [EpisodeStatus.PUBLISHED, EpisodeStatus.UNPUBLISHED] } },
    });
    if (pending) return false;
    const { count } = await tx.movieProject.updateMany({
      where: { id: projectId, status: { in: DELIVERY_PROJECT_STATUSES } },
      data: { status: ProjectStatus.COMPLETED, completedAt: new Date() },
    });
    if (count) {
      await this.auditLog.record(
        {
          action: CONTENT_EVENT.PROJECT_COMPLETED,
          entityType: 'MovieProject',
          entityId: projectId,
          projectId,
          actorId: null,
        },
        tx,
      );
    }
    return count > 0;
  }
}
