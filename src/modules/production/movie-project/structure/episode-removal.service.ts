import { ConflictException, Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { removeQuietly } from 'src/infrastructure/storage/remove-quietly';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import {
  assertProjectStatus,
  assertScriptEditable,
  OPEN_PROJECT_STATUSES,
} from 'src/modules/production/project-access/project-rules';

/**
 * 04/12/2026: an episode added by mistake (5 planned where the season has 4) is removed while the structure is still
 * being planned, that is before the script is completed and the contract sent. The episodes after it move up one
 * number, so the movie keeps numbering 1, 2, 3… without a gap (BR-37). Its script files go with it.
 */
@Injectable()
export class EpisodeRemovalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly auditLog: AuditLogService,
    private readonly storage: ObjectStorage,
  ) {}

  async remove(episodeId: string, user: AuthenticatedUser): Promise<void> {
    const episode = await this.access.episode(episodeId, user, 'manager');
    const projectId = episode.project.id;
    assertProjectStatus(episode.project.status, OPEN_PROJECT_STATUSES, 'delete an episode');
    const scriptKeys = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM movie_projects WHERE id = ${projectId}::uuid FOR UPDATE`;
      const project = await tx.movieProject.findUniqueOrThrow({
        where: { id: projectId },
        select: { status: true, scriptCompletedAt: true },
      });
      assertProjectStatus(project.status, OPEN_PROJECT_STATUSES, 'delete an episode');
      assertScriptEditable(project.scriptCompletedAt);
      const [media, publications] = await Promise.all([
        tx.mediaAsset.count({ where: { episodeId } }),
        tx.publication.count({ where: { episodeId } }),
      ]);
      if (media || publications) {
        throw new ConflictException({
          message: 'The episode already has a film; it cannot be deleted',
          details: { reason: 'EPISODE_HAS_MEDIA' },
        });
      }
      const files = await tx.movieIdeaFile.findMany({ where: { episodeId }, select: { storageKey: true } });
      await tx.episode.delete({ where: { id: episodeId } });
      const later = await tx.episode.findMany({
        where: { movieId: projectId, episodeNumber: { gt: episode.episodeNumber } },
        orderBy: { episodeNumber: 'asc' },
        select: { id: true, episodeNumber: true },
      });
      // Ascending, one at a time: each number moves into the slot just freed, so (movie, number) stays unique.
      for (const next of later) {
        await tx.episode.update({ where: { id: next.id }, data: { episodeNumber: next.episodeNumber - 1 } });
      }
      await this.auditLog.record(
        {
          action: CONTENT_EVENT.EPISODE_DELETED,
          entityType: 'Episode',
          entityId: episodeId,
          projectId,
          actorId: user.id,
          payload: { episodeNumber: episode.episodeNumber, title: episode.title },
        },
        tx,
      );
      return files.map((file) => file.storageKey);
    });
    for (const key of scriptKeys) await removeQuietly(this.storage, key, 'private');
  }
}
