import { Injectable, StreamableFile } from '@nestjs/common';
import { ContentReviewDecision, IdeaFilePurpose, ProjectStatus } from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { streamIdeaFile } from 'src/modules/production/movie-project/idea-file/idea-file.stream';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import { StudioAccountService } from 'src/modules/production/studio/studio-account.service';
import { STUDIO_POSTER_FIELDS, studioPosterOf } from './poster/studio-poster.view';

/** Why and when a project ended early (BR-39 cancel, BR-102 stop), shown to its studio. */
const CLOSURE_FIELDS = { stopReason: true, stoppedAt: true, cancelReason: true, cancelledAt: true } as const;

/**
 * What a logged-in studio sees (MF-1): the projects it was sent a contract for, each season and episode script,
 * the deadlines, and the Reviewer's change requests on what it delivered. Nothing
 * of other studios, budgets or the internal team leaks through here.
 */
@Injectable()
export class StudioPortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly accounts: StudioAccountService,
    private readonly storage: ObjectStorage,
  ) {}

  studioOf(user: AuthenticatedUser): Promise<string> {
    return this.accounts.studioOf(user);
  }

  async me(user: AuthenticatedUser) {
    const studioId = await this.accounts.studioOf(user);
    return this.prisma.studio.findUniqueOrThrow({
      where: { id: studioId },
      select: { id: true, name: true, email: true, contactName: true, phone: true },
    });
  }

  async projects(user: AuthenticatedUser) {
    const studioId = await this.accounts.studioOf(user);
    const projects = await this.prisma.movieProject.findMany({
      where: { studioId, contracts: { some: { studioId } }, status: { not: ProjectStatus.DELETED } },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        status: true,
        projectType: true,
        ...CLOSURE_FIELDS,
        handedOffAt: true,
        movie: { select: { title: true, _count: { select: { episodes: true } } } },
        contracts: {
          where: { studioId },
          orderBy: { round: 'desc' },
          take: 1,
          select: { id: true, status: true, costVnd: true },
        },
      },
    });
    return projects.map(({ movie, contracts, ...project }) => ({
      ...project,
      title: movie.title,
      episodeCount: movie._count.episodes,
      contract: contracts[0] ?? null,
    }));
  }

  async project(projectId: string, user: AuthenticatedUser) {
    const studioId = await this.accounts.studioOf(user);
    await this.access.studioProject(projectId, studioId);
    const project = await this.prisma.movieProject.findUniqueOrThrow({
      where: { id: projectId },
      select: {
        id: true,
        status: true,
        projectType: true,
        ...CLOSURE_FIELDS,
        ideaDescription: true,
        ideaFiles: {
          where: { purpose: { not: IdeaFilePurpose.SCRIPT } },
          orderBy: [{ fileName: 'asc' }, { version: 'desc' }],
          distinct: ['fileName'],
          select: { id: true, fileName: true, purpose: true, version: true, sizeBytes: true, createdAt: true },
        },
        handedOffAt: true,
        ...STUDIO_POSTER_FIELDS,
        movie: {
          select: {
            title: true,
            synopsis: true,
            ageRating: true,
            seasons: { select: { seasonNumber: true } },
          },
        },
        contracts: { where: { studioId }, orderBy: { round: 'asc' } },
      },
    });
    const episodes = await this.prisma.episode.findMany({
      where: { movieId: projectId },
      orderBy: { episodeNumber: 'asc' },
      select: {
        id: true,
        episodeNumber: true,
        title: true,
        season: { select: { seasonNumber: true } },
        script: true,
        scriptFiles: {
          where: { purpose: IdeaFilePurpose.SCRIPT },
          orderBy: { createdAt: 'desc' },
          select: { id: true, fileName: true, version: true, sizeBytes: true, createdAt: true },
        },
        status: true,
        targetDurationSeconds: true,
        deliveryDeadline: true,
        dueDate: true,
        mediaAssets: {
          orderBy: { version: 'desc' },
          take: 1,
          select: {
            id: true,
            version: true,
            ingestStatus: true,
            failureReason: true,
            createdAt: true,
            contentReviews: {
              where: { decision: ContentReviewDecision.CHANGES_REQUESTED },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { comments: true, createdAt: true },
            },
          },
        },
      },
    });
    const { movie, ideaFiles, studioPosterFileName, studioPosterUploadedAt, ...rest } = project;
    const { seasons, ...movieFields } = movie;
    return {
      ...rest,
      ...movieFields,
      seasonCount: seasons.length,
      ideaFiles: ideaFiles.map((file) => ({ ...file, sizeBytes: Number(file.sizeBytes) })),
      studioPoster: studioPosterOf({ studioPosterFileName, studioPosterUploadedAt }),
      episodes: episodes.map(({ mediaAssets, scriptFiles, season, ...episode }) => {
        const latest = mediaAssets[0];
        return {
          ...episode,
          seasonNumber: season.seasonNumber,
          scriptFiles: scriptFiles.map((file) => ({ ...file, sizeBytes: Number(file.sizeBytes) })),
          latestDelivery: latest
            ? { ...latest, contentReviews: undefined, changeRequest: latest.contentReviews[0] ?? null }
            : null,
        };
      }),
    };
  }

  /** An idea or synopsis file of a project the studio was sent a contract for. */
  async ideaFile(projectId: string, fileId: string, user: AuthenticatedUser): Promise<StreamableFile> {
    await this.access.studioProject(projectId, await this.accounts.studioOf(user));
    return streamIdeaFile(this.prisma, this.storage, projectId, fileId);
  }
}
