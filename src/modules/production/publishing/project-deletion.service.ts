import { ConflictException, Injectable } from '@nestjs/common';
import { AccessSource, ContractStatus, ProjectStatus } from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { VISIBLE_EPISODE } from 'src/modules/catalog/episode-visibility';
import { EntitlementService } from 'src/modules/episode-access/entitlement/entitlement.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { OPEN_CONTRACT_STATUSES } from 'src/modules/production/contract/contract-rounds';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import { assertProjectStatus } from 'src/modules/production/project-access/project-rules';

/**
 * The movies an Admin may delete (owner, 2026-12-01): one never released (a draft, a cancelled or a stopped project)
 * or one whose every released episode went down for good (REMOVED). Anything still in production is cancelled first.
 */
const DELETABLE: ProjectStatus[] = [
  ProjectStatus.DRAFT,
  ProjectStatus.CANCELLED,
  ProjectStatus.STOPPED,
  ProjectStatus.REMOVED,
];

const DELETE_REASON = 'Phim đã bị xoá khỏi nền tảng';

/**
 * Admin, sensitive: deletes a movie. It is hidden from every screen (DELETED), whoever still holds a bought episode
 * gets their Coins back, an open contract round is closed, and the Coin ledger, the contracts and the audit trail stay.
 */
@Injectable()
export class ProjectDeletionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly entitlements: EntitlementService,
    private readonly auditLog: AuditLogService,
  ) {}

  async remove(projectId: string, user: AuthenticatedUser): Promise<void> {
    const project = await this.access.project(projectId, user, 'read');
    assertProjectStatus(project.status, DELETABLE, 'delete');
    await this.prisma.$transaction(async (tx) => {
      // Locked, so a release or a take-down running now finishes before or after the delete, never across it.
      await tx.$queryRaw`SELECT id FROM movie_projects WHERE id = ${projectId}::uuid FOR UPDATE`;
      const watchable = await tx.episode.count({ where: { movieId: projectId, ...VISIBLE_EPISODE } });
      if (watchable) {
        throw new ConflictException({
          message: 'A movie with an episode still on the platform or being fixed cannot be deleted; take it down first',
          details: { reason: 'PROJECT_HAS_LIVE_EPISODE' },
        });
      }
      const bought = await tx.episodeAccess.findMany({
        where: { episode: { movieId: projectId }, revokedAt: null, source: AccessSource.EPISODE_PURCHASE },
        select: { episodeId: true },
        distinct: ['episodeId'],
      });
      for (const { episodeId } of bought) await this.entitlements.refundEpisodeRemoval(tx, episodeId, DELETE_REASON);
      await tx.contract.updateMany({
        where: { projectId, status: { in: OPEN_CONTRACT_STATUSES } },
        data: { status: ContractStatus.SUPERSEDED },
      });
      await tx.movieProject.update({ where: { id: projectId }, data: { status: ProjectStatus.DELETED } });
      await this.auditLog.record(
        {
          action: CONTENT_EVENT.PROJECT_DELETED,
          entityType: 'MovieProject',
          entityId: projectId,
          projectId,
          actorId: user.id,
          payload: { title: project.movie.title, previousStatus: project.status, refundedEpisodes: bought.length },
        },
        tx,
      );
    });
  }
}
