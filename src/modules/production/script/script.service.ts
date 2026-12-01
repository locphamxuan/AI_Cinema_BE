import { ConflictException, Injectable } from '@nestjs/common';
import { IdeaFilePurpose, ProjectStatus } from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { assertScriptEditable, STATUS_REASON } from 'src/modules/production/project-access/project-rules';
import { ContractService } from 'src/modules/production/contract/contract.service';
import { ProjectLifecycleService } from 'src/modules/production/movie-project/project-lifecycle.service';
import { ProjectAccessService, type TitledProject } from 'src/modules/production/project-access/project-access.service';
import { StudioMailService } from 'src/modules/production/studio/studio-mail.service';
import { StudioService } from 'src/modules/production/studio/studio.service';
import type { CompleteScriptRequestDto } from './dto/script.request.dto';

/** `details.reason` of the 409s of "Hoàn tất kịch bản". */
export const SCRIPT_REASON = {
  /** Scripts are completed while the project is DRAFT, before the studio is contracted. */
  PROJECT_STATUS: 'PROJECT_STATUS_NOT_ALLOWED',
  /** The scripts were already completed and the contract sent. */
  ALREADY_COMPLETED: STATUS_REASON.SCRIPT_ALREADY_COMPLETED,
  /** Some episodes have neither script text nor a script file. */
  EPISODES_WITHOUT_SCRIPT: 'EPISODES_WITHOUT_SCRIPT',
} as const;

/**
 * Scripts per episode (owner's decision, 2026-12-01): the Content Manager writes each episode's script (text and/or
 * a file) in the episode form; there is no script review. Once every episode of every season has one, "Hoàn tất kịch
 * bản" has the system send the studio its template contract.
 */
@Injectable()
export class ScriptService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly contracts: ContractService,
    private readonly studios: StudioService,
    private readonly notifications: NotificationService,
    private readonly auditLog: AuditLogService,
    private readonly mails: StudioMailService,
    private readonly lifecycle: ProjectLifecycleService,
  ) {}

  async complete(projectId: string, dto: CompleteScriptRequestDto, user: AuthenticatedUser) {
    const project = await this.access.project(projectId, user, 'manager');
    this.assertDraft(project.status);
    const completedAt = new Date();
    let mailId: string | null = null;
    const { studio } = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM movie_projects WHERE id = ${projectId}::uuid FOR UPDATE`;
      const current = await tx.movieProject.findUniqueOrThrow({
        where: { id: projectId },
        select: {
          scriptCompletedAt: true,
          status: true,
          studioId: true,
          managerId: true,
          movie: { select: { title: true } },
        },
      });
      this.assertDraft(current.status);
      assertScriptEditable(current.scriptCompletedAt);
      const studio = await this.assertReady({ ...project, studioId: current.studioId }, dto.studioId, tx);
      // Only the first press goes through: a double click cannot send the contract twice.
      const done = await tx.movieProject.updateMany({
        where: { id: projectId, scriptCompletedAt: null },
        data: { scriptCompletedAt: completedAt, studioId: studio.id },
      });
      if (!done.count) {
        throw new ConflictException({
          message: 'The scripts were already completed',
          details: { reason: SCRIPT_REASON.ALREADY_COMPLETED },
        });
      }
      if (studio.id !== current.studioId) await this.lifecycle.announceStudio(projectId, studio, tx);
      await this.auditLog.record(
        {
          action: CONTENT_EVENT.SCRIPT_FINALIZED,
          entityType: 'MovieProject',
          entityId: projectId,
          projectId,
          actorId: user.id,
          payload: { studioId: studio.id },
        },
        tx,
      );
      await this.notifications.notify(
        [current.managerId],
        {
          type: NOTIFICATION_TYPE.SCRIPT_UPDATED,
          title: `Kịch bản phim "${current.movie.title}" đã hoàn tất`,
          body: `Hệ thống đã gửi hợp đồng mẫu cho hãng phim "${studio.name}".`,
          link: `/projects/${projectId}`,
          payload: { projectId },
        },
        tx,
      );
      ({ mailId } = await this.contracts.sendTemplate(tx, projectId, user.id, dto.terms));
      return { studio };
    });
    await this.mails.dispatch(mailId);
    return { projectId, scriptCompletedAt: completedAt.toISOString(), studioId: studio.id };
  }

  private assertDraft(status: ProjectStatus): void {
    if (status !== ProjectStatus.DRAFT) {
      throw new ConflictException({
        message: `Scripts are completed while the project is DRAFT, not ${status}`,
        details: { reason: SCRIPT_REASON.PROJECT_STATUS, status, allowed: [ProjectStatus.DRAFT] },
      });
    }
  }

  /** The studio must be chosen (and active), and every episode needs a deadline and a script; returns the studio. */
  private async assertReady(
    project: TitledProject,
    studioId: string | undefined,
    tx: PrismaTx,
  ): Promise<{ id: string; name: string }> {
    const chosen = studioId ?? project.studioId;
    if (!chosen) throw new ConflictException('Pick the studio to send the contract to (studioId)');
    const studio = await this.studios.assertUsable(chosen);
    const episodes = await tx.episode.findMany({
      where: { movieId: project.id },
      select: {
        episodeNumber: true,
        deliveryDeadline: true,
        script: true,
        scriptFiles: { where: { purpose: IdeaFilePurpose.SCRIPT }, select: { id: true }, take: 1 },
      },
      orderBy: { episodeNumber: 'asc' },
    });
    if (!episodes.length) throw new ConflictException('Plan at least one episode first');
    if (episodes.some((e) => !e.deliveryDeadline)) {
      throw new ConflictException('Every episode needs a delivery deadline before the studio is contracted');
    }
    const missing = episodes.filter((e) => !e.script?.trim() && !e.scriptFiles.length).map((e) => e.episodeNumber);
    if (missing.length) {
      throw new ConflictException({
        message: 'Every episode needs its script (text or file) first',
        details: { reason: SCRIPT_REASON.EPISODES_WITHOUT_SCRIPT, episodeNumbers: missing },
      });
    }
    return { id: studio.id, name: studio.name };
  }
}
