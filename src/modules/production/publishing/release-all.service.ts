import { ConflictException, Injectable } from '@nestjs/common';
import { EpisodeStatus, ProjectStatus } from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import { assertProjectStatus, DELIVERY_PROJECT_STATUSES } from 'src/modules/production/project-access/project-rules';
import { PublicationService } from './publication.service';
import { assertProjectComplete, missingForRelease } from './release-gate';

const RELEASING_PROJECT: ProjectStatus[] = [...DELIVERY_PROJECT_STATUSES, ProjectStatus.COMPLETED];

/**
 * "Phát hành tất cả" (owner, 05/12/2026): once every episode of the project is confirmed as its Final Film, the
 * Content Manager releases all those never released in one step. Every episode is checked first, so nothing goes
 * out while one of them still misses its price, label or legal check; each is then released as one by one would be.
 */
@Injectable()
export class ReleaseAllService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly publications: PublicationService,
  ) {}

  async releaseAll(projectId: string, user: AuthenticatedUser): Promise<{ released: number[] }> {
    const project = await this.access.project(projectId, user, 'read');
    assertProjectStatus(project.status, RELEASING_PROJECT, 'publish');
    const ready = await this.prisma.episode.findMany({
      where: { movieId: projectId, status: EpisodeStatus.COMPLIANCE_PASSED, finalConfirmedAt: { not: null } },
      include: { movie: true },
      orderBy: { episodeNumber: 'asc' },
    });
    if (!ready.length) {
      throw new ConflictException({
        message: 'No confirmed Final Film is waiting for its release',
        details: { reason: 'NOTHING_TO_RELEASE' },
      });
    }
    await assertProjectComplete(this.prisma, projectId, ready[0].id);
    const blocked: { episodeNumber: number; missing: string[] }[] = [];
    for (const episode of ready) {
      const missing = await missingForRelease(this.prisma, episode);
      if (missing.length) blocked.push({ episodeNumber: episode.episodeNumber, missing });
    }
    if (blocked.length) {
      throw new ConflictException({
        message: 'Some episodes cannot be released yet (BR-19)',
        details: { reason: 'EPISODES_NOT_READY', episodes: blocked },
      });
    }
    for (const episode of ready) await this.publications.publish(episode.id, {}, user);
    return { released: ready.map((episode) => episode.episodeNumber) };
  }
}
