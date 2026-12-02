import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ContractStatus, ProjectStatus, StudioMilestoneStatus, type MovieProject, type Prisma } from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AccessControlService } from 'src/modules/identity/access-control/access-control.service';
import { liftProject, WITH_PROJECT } from './project-relations';

/** A project with the title of its catalog movie, which every message about it names. */
const WITH_TITLE = { movie: { select: { title: true } } } satisfies Prisma.MovieProjectInclude;
export type TitledProject = Prisma.MovieProjectGetPayload<{ include: typeof WITH_TITLE }>;

/**
 * Who may touch a movie project, on top of the endpoint permission (2026-11-28):
 * - read: its Content Manager, or anyone holding project:read.all (the Admin, who oversees every project);
 * - manager: only the Content Manager who owns it, for every change to it.
 * Someone who may not read a project gets 404, so ids of other projects reveal nothing.
 */
export type ProjectRole = 'read' | 'manager';

@Injectable()
export class ProjectAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accessControl: AccessControlService,
  ) {}

  /** Projects the caller may list; a movie the Admin deleted is listed to nobody. */
  async readableWhere(user: AuthenticatedUser): Promise<Prisma.MovieProjectWhereInput> {
    const kept = { status: { not: ProjectStatus.DELETED } };
    if (await this.readsAll(user)) return kept;
    return { ...kept, managerId: user.id };
  }

  async project(projectId: string, user: AuthenticatedUser, role: ProjectRole, tx?: PrismaTx): Promise<TitledProject> {
    const project = await (tx ?? this.prisma).movieProject.findUnique({
      where: { id: projectId },
      include: WITH_TITLE,
    });
    if (!project || !(await this.canRead(project, user))) throw new NotFoundException('Movie project not found');
    this.assertRole(project, user, role);
    return project;
  }

  /** The episode with its movie and project, checked the same way as the project. */
  async episode(episodeId: string, user: AuthenticatedUser, role: ProjectRole, tx?: PrismaTx) {
    const found = await (tx ?? this.prisma).episode.findUnique({ where: { id: episodeId }, include: WITH_PROJECT });
    const episode = found && liftProject(found);
    if (!episode || !(await this.canRead(episode.project, user))) throw new NotFoundException('Episode not found');
    this.assertRole(episode.project, user, role);
    return episode;
  }

  async mediaAsset(mediaAssetId: string, user: AuthenticatedUser, role: ProjectRole, tx?: PrismaTx) {
    const found = await (tx ?? this.prisma).mediaAsset.findUnique({
      where: { id: mediaAssetId },
      include: { episode: { include: WITH_PROJECT } },
    });
    const asset = found && { ...found, episode: liftProject(found.episode) };
    if (!asset || !(await this.canRead(asset.episode.project, user))) throw new NotFoundException('Media not found');
    this.assertRole(asset.episode.project, user, role);
    return asset;
  }

  /**
   * A STUDIO account reaches only the projects of its own studio (MF-1, 07/11/2026); with `delivering`, only once
   * the contract is signed and the project handed off to it — the studio never films before both signatures.
   */
  async studioProject(projectId: string, studioId: string, delivering = false, tx?: PrismaTx): Promise<TitledProject> {
    const db = tx ?? this.prisma;
    const project = await db.movieProject.findUnique({ where: { id: projectId }, include: WITH_TITLE });
    const sent = project && (await db.contract.count({ where: { projectId, studioId } }));
    const gone = project?.status === ProjectStatus.DELETED;
    if (!project || gone || !sent || project.studioId !== studioId)
      throw new NotFoundException('Movie project not found');
    if (delivering) {
      const live = await db.studioHandoff.count({
        where: {
          projectId,
          studioId,
          milestoneStatus: { not: StudioMilestoneStatus.SUPERSEDED },
          contracts: { some: { status: ContractStatus.SIGNED } },
        },
      });
      if (!live) throw new ConflictException('The contract of this project is not signed by both sides yet');
    }
    return project;
  }

  /** The episode of a studio's project, checked as studioProject. */
  async studioEpisode(episodeId: string, studioId: string, delivering = false, tx?: PrismaTx) {
    const found = await (tx ?? this.prisma).episode.findUnique({ where: { id: episodeId }, include: WITH_PROJECT });
    if (!found) throw new NotFoundException('Episode not found');
    const episode = liftProject(found);
    await this.studioProject(episode.project.id, studioId, delivering, tx);
    return episode;
  }

  private async canRead(project: MovieProject, user: AuthenticatedUser): Promise<boolean> {
    if (project.status === ProjectStatus.DELETED) return false;
    return project.managerId === user.id || this.readsAll(user);
  }

  /** Whoever publishes also sets the poster, e.g. the one the studio sent (22/11/2026). */
  async canPublish(user: AuthenticatedUser): Promise<boolean> {
    return (await this.accessControl.permissionsOf(user.role)).has(PERMISSION.EPISODE_PUBLISH);
  }

  /** The Admin's oversight (2026-11-28): reassign a project's manager and cancel any project. */
  async oversees(user: AuthenticatedUser): Promise<boolean> {
    return (await this.accessControl.permissionsOf(user.role)).has(PERMISSION.PROJECT_OVERSEE);
  }

  private async readsAll(user: AuthenticatedUser): Promise<boolean> {
    return (await this.accessControl.permissionsOf(user.role)).has(PERMISSION.PROJECT_READ_ALL);
  }

  private assertRole(project: MovieProject, user: AuthenticatedUser, role: ProjectRole): void {
    if (role === 'manager' && project.managerId !== user.id) {
      throw new ForbiddenException('Only the Content Manager in charge of this project can do that');
    }
  }
}
