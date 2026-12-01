import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { EpisodeStatus, ProductionCostEntryType, ProjectStatus, Prisma } from '@prisma/client';
import { paginate, type PaginateQuery } from '@nestarc/pagination';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { ProductionCostService } from 'src/modules/production/production-cost/production-cost.service';
import { CreateMovieProjectRequestDto } from './dto/create-movie-project.request.dto';
import { UpdateMovieProjectRequestDto } from './dto/update-movie-project.request.dto';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import { assertProjectStatus, OPEN_PROJECT_STATUSES } from 'src/modules/production/project-access/project-rules';
import { revisionSummary } from './revision-summary';
import { resolveGenreIds } from './genre-resolver';
import { newEpisodeSchedule, seasonWindow } from './episode-schedule';
import { StudioService } from 'src/modules/production/studio/studio.service';
import { ProjectLifecycleService } from './project-lifecycle.service';
import { studioPosterOf } from 'src/modules/production/studio-portal/poster/studio-poster.view';
import { lastActivityOf, LIST_ROW, PERSON, PROJECT_PAGE, titledProjects } from './project-list';

/** Reason of the budget entry written with the project. */
const PROJECT_BUDGET_REASON = 'Ngân sách sản xuất khi tạo dự án';

const PROJECT_DETAIL = {
  movie: {
    include: {
      genres: { include: { genre: true } },
      seasons: {
        orderBy: { seasonNumber: 'asc' },
        include: {
          episodes: {
            orderBy: { episodeNumber: 'asc' },
            include: {
              mediaAssets: {
                orderBy: { version: 'desc' },
                take: 1,
                select: { id: true, version: true, ingestStatus: true, durationSeconds: true },
              },
            },
          },
        },
      },
    },
  },
  manager: PERSON,
  ideaFiles: { orderBy: [{ fileName: 'asc' }, { version: 'desc' }] },
  studio: true,
  studioHandoffs: {
    orderBy: { createdAt: 'desc' },
    // The email status tells whether a studio change would cost the old studio's fee (BR-59).
    include: { createdBy: PERSON, studio: true, emailMessage: { select: { status: true } } },
  },
} satisfies Prisma.MovieProjectInclude;

type ListRow = Prisma.MovieProjectGetPayload<{ include: typeof LIST_ROW }>;

/** Fields of an update that the catalog shows; the others belong to the project row. */
const MOVIE_FIELDS: ReadonlySet<string> = new Set(['title', 'synopsis', 'defaultLanguage', 'ageRating', 'releaseYear']);

function splitUpdate(fields: Omit<UpdateMovieProjectRequestDto, 'genreIds' | 'genreNames'>) {
  const entries = Object.entries(fields);
  return {
    movie: Object.fromEntries(entries.filter(([key]) => MOVIE_FIELDS.has(key))) as Prisma.MovieUpdateInput,
    project: Object.fromEntries(
      entries.filter(([key]) => !MOVIE_FIELDS.has(key)),
    ) as Prisma.MovieProjectUncheckedUpdateInput,
  };
}

@Injectable()
export class MovieProjectService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly costs: ProductionCostService,
    private readonly studios: StudioService,
    private readonly lifecycle: ProjectLifecycleService,
    private readonly auditLog: AuditLogService,
  ) {}

  /**
   * MF-1 (2026-11-28): a Content Manager creates the project and owns it from then on; no Admin approval of the
   * idea. A budget, when given, is the first entry of the cost ledger, written as the Cost tab would.
   */
  async create(dto: CreateMovieProjectRequestDto, user: AuthenticatedUser) {
    const studio = dto.studioId ? await this.studios.assertUsable(dto.studioId) : null;
    const seasons = (dto.seasons ?? []).map((season) => {
      const window = seasonWindow(season);
      return {
        season,
        window,
        episodes: season.episodes.map((episode) => ({ episode, ...newEpisodeSchedule(episode, window) })),
      };
    });
    const projectId = await this.prisma.$transaction(async (tx) => {
      const genreIds = await resolveGenreIds(tx, dto.genreIds, dto.genreNames);
      const movie = await tx.movie.create({
        data: {
          title: dto.title.trim(),
          synopsis: dto.synopsis?.trim() || undefined,
          releaseYear: dto.releaseYear,
          ageRating: dto.ageRating,
          defaultLanguage: dto.defaultLanguage,
          genres: { create: genreIds.map((genreId) => ({ genreId })) },
          project: {
            create: { ideaDescription: dto.ideaDescription.trim(), studioId: dto.studioId, managerId: user.id },
          },
        },
      });
      let episodeNumber = 1;
      for (const [index, { season, window, episodes }] of seasons.entries()) {
        const created = await tx.season.create({
          data: {
            movieId: movie.id,
            seasonNumber: index + 1,
            title: season.title,
            ...window,
          },
        });
        await tx.episode.createMany({
          data: episodes.map(({ episode, deliveryDeadline, expectedReleaseDate }) => ({
            movieId: movie.id,
            seasonId: created.id,
            episodeNumber: episodeNumber++,
            title: episode.title.trim(),
            synopsis: episode.synopsis,
            targetDurationSeconds: episode.targetDurationSeconds,
            deliveryDeadline,
            expectedReleaseDate,
          })),
        });
      }
      await this.auditLog.record(
        {
          action: CONTENT_EVENT.PROJECT_CREATED,
          entityType: 'MovieProject',
          entityId: movie.id,
          projectId: movie.id,
          actorId: user.id,
        },
        tx,
      );
      return movie.id;
    });
    if (dto.budgetVnd) {
      await this.costs.addEntry(
        projectId,
        { entryType: ProductionCostEntryType.BUDGET, amountVnd: dto.budgetVnd, reason: PROJECT_BUDGET_REASON },
        user,
      );
    }
    if (studio) await this.lifecycle.announceStudio(projectId, studio);
    return this.detail(projectId, user);
  }

  /** One row per project, its catalog fields alongside, with the open change requests (§4.1.8). */
  async list(query: PaginateQuery, user: AuthenticatedUser) {
    const readable = await this.access.readableWhere(user);
    const page = await paginate(query, this.prisma.movieProject, {
      where: { AND: [readable, titledProjects(query)] },
      relations: LIST_ROW,
      ...PROJECT_PAGE,
    });
    const lastActivity = await lastActivityOf(
      this.prisma,
      page.data.map((project) => project.id),
    );
    return {
      ...page,
      data: (page.data as ListRow[]).map(({ movie: { _count: movieCount, ...movie }, ...project }) => ({
        ...movie,
        ...project,
        _count: { episodes: movieCount.episodes },
        lastActivityAt: lastActivity.get(project.id) ?? project.updatedAt,
      })),
    };
  }

  /** The project with its catalog fields flattened in, as the production screens read it. */
  async detail(projectId: string, user: AuthenticatedUser) {
    await this.access.project(projectId, user, 'read');
    const project = await this.prisma.movieProject.findUniqueOrThrow({
      where: { id: projectId },
      include: PROJECT_DETAIL,
    });
    const {
      movie: { genres, ...movie },
      studioPosterKey: _key,
      studioPosterMimeType: _mime,
      studioPosterFileName,
      studioPosterUploadedAt,
      ...rest
    } = project;
    return {
      ...movie,
      ...rest,
      studioPoster: studioPosterOf({ studioPosterFileName, studioPosterUploadedAt }),
      genres: genres.map(({ genre }) => genre),
      cost: await this.costs.summary(projectId),
      revision: revisionSummary(movie.seasons),
    };
  }

  async update(projectId: string, dto: UpdateMovieProjectRequestDto, user: AuthenticatedUser) {
    const project = await this.access.project(projectId, user, 'manager');
    assertProjectStatus(
      project.status,
      [...OPEN_PROJECT_STATUSES, ProjectStatus.COMPLETED, ProjectStatus.UNDER_REVISION],
      'edit the project',
    );
    if (dto.studioId && dto.studioId !== project.studioId) {
      // The studio is picked at creation, on the Final Script, or by a studio change after the hand-off: never by a
      // plain edit, which would skip the contract.
      throw new ForbiddenException('Pick the studio at creation, on the Final Script or by a studio change');
    }

    const { genreIds, genreNames, ...fields } = dto;
    const changes = splitUpdate(fields);
    await this.prisma.$transaction(async (tx) => {
      await tx.movieProject.update({ where: { id: projectId }, data: changes.project });
      await tx.movie.update({ where: { id: projectId }, data: changes.movie });
      if (genreIds || genreNames)
        await this.replaceGenres(tx, projectId, await resolveGenreIds(tx, genreIds, genreNames));
      await this.auditLog.record(
        {
          action: CONTENT_EVENT.PROJECT_UPDATED,
          entityType: 'MovieProject',
          entityId: projectId,
          projectId,
          actorId: user.id,
          payload: { fields: Object.keys(dto) },
        },
        tx,
      );
    });
    return this.detail(projectId, user);
  }

  async events(projectId: string, user: AuthenticatedUser) {
    await this.access.project(projectId, user, 'read');
    return this.auditLog.findForProject(projectId);
  }

  /**
   * Admin (sensitive): permanently delete a movie project and its catalog movie. A movie that reached the
   * audience (a PUBLISHED episode) is refused — unpublish it first. A movie that still holds production or
   * financial records (cost entries, media, publications, Coin purchases) is refused too, so the Coin ledger
   * and audit trail stay intact (BR-19, BR-52); cancel it and refund its payments first.
   */
  async remove(projectId: string, user: AuthenticatedUser) {
    const project = await this.access.project(projectId, user, 'read');
    const published = await this.prisma.episode.count({
      where: { movieId: projectId, status: EpisodeStatus.PUBLISHED },
    });
    if (published) {
      throw new ConflictException({
        message: 'A movie with a published episode cannot be deleted; unpublish it first',
        details: { reason: 'PROJECT_HAS_PUBLISHED_EPISODE' },
      });
    }
    try {
      await this.prisma.$transaction(async (tx) => {
        // Deleting the catalog movie cascades to the project, seasons, episodes and their children; a
        // Restrict foreign key (cost entries, media, publications, Coin purchases) aborts the whole delete.
        await tx.movie.delete({ where: { id: projectId } });
        await this.auditLog.record(
          {
            action: CONTENT_EVENT.PROJECT_DELETED,
            entityType: 'MovieProject',
            entityId: projectId,
            projectId: null,
            actorId: user.id,
            payload: { title: project.movie.title },
          },
          tx,
        );
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'P2003') {
        throw new ConflictException({
          message: 'The movie has production or financial records; cancel it and refund its payments first',
          details: { reason: 'PROJECT_HAS_RECORDS' },
        });
      }
      throw error;
    }
  }

  private async replaceGenres(tx: PrismaTx, movieId: string, genreIds: string[]) {
    await tx.movieGenre.deleteMany({ where: { movieId } });
    await tx.movieGenre.createMany({ data: genreIds.map((genreId) => ({ movieId, genreId })) });
  }
}
