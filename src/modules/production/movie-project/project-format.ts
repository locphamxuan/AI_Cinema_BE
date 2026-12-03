import type { MovieProjectType } from '@prisma/client';
import type { PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import {
  assertFormatAllows,
  assertProjectStatus,
  assertScriptEditable,
  OPEN_PROJECT_STATUSES,
} from 'src/modules/production/project-access/project-rules';

/**
 * A Content Manager may change the film format chosen at creation (owner, 04/12/2026) while the structure is still
 * theirs to plan: the project is open and its script not yet completed (the completed script fixes the contract
 * scope). The seasons and episodes already planned must fit the new format: a feature film is one episode, a series
 * one season; a Content Manager removes the extra ones first.
 */
export async function assertFormatChange(
  tx: PrismaTx,
  projectId: string,
  projectType: MovieProjectType,
): Promise<void> {
  // Serialised with additions of seasons and episodes (ProjectStructureService.lockMovie).
  await tx.$queryRaw`SELECT id FROM movie_projects WHERE id = ${projectId}::uuid FOR UPDATE`;
  const project = await tx.movieProject.findUniqueOrThrow({
    where: { id: projectId },
    select: { status: true, scriptCompletedAt: true },
  });
  assertProjectStatus(project.status, OPEN_PROJECT_STATUSES, 'change the film format');
  assertScriptEditable(project.scriptCompletedAt);
  const seasons = await tx.season.findMany({
    where: { movieId: projectId },
    select: { _count: { select: { episodes: true } } },
  });
  assertFormatAllows(projectType, {
    seasons: seasons.length,
    episodesInSeason: Math.max(0, ...seasons.map((season) => season._count.episodes)),
  });
}
