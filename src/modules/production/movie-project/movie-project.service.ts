import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ProductionCostEntryType, ProjectStatus, Prisma } from '@prisma/client';
import { paginate, type PaginateQuery } from '@nestarc/pagination';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { ProductionCostService } from 'src/modules/production/production-cost/production-cost.service';
import { CreateMovieProjectRequestDto } from './dto/create-movie-project.request.dto';
import { UpdateMovieProjectRequestDto } from './dto/update-movie-project.request.dto';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import {
  assertFormatAllows,
  assertProjectStatus,
  OPEN_PROJECT_STATUSES,
} from 'src/modules/production/project-access/project-rules';
import { revisionSummary } from './revision-summary';
import { resolveGenreIds } from './genre-resolver';
import { assertDeliveredBeforeRelease, deadlineDay, seasonRelease } from './episode-schedule';
import { enqueueMovieEmbedding } from 'src/modules/recommendation/ai/movie-embedding.service';
import { StudioService } from 'src/modules/production/studio/studio.service';
import { ProjectLifecycleService } from './project-lifecycle.service';
import { assertFormatChange } from './project-format';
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
    include: { createdBy: PERSON, studio: true },
  },
} satisfies Prisma.MovieProjectInclude;

type ListRow = Prisma.MovieProjectGetPayload<{ include: typeof LIST_ROW }>;

/** Fields of an update that the catalog shows; the others belong to the project row. */
const MOVIE_FIELDS: ReadonlySet<string> = new Set(['title', 'synopsis', 'ageRating', 'releaseYear']);

function splitUpdate(fields: Omit<UpdateMovieProjectRequestDto, 'genreIds'>) {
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
  private readonly logger = new Logger(MovieProjectService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly costs: ProductionCostService,
    private readonly studios: StudioService,
    private readonly lifecycle: ProjectLifecycleService,
    private readonly auditLog: AuditLogService,
    private readonly queue: JobQueue,
  ) {}

  /**
   * MF-1 (2026-11-28): a Content Manager creates the project and owns it from then on; no Admin approval of the
   * idea. A budget, when given, is the first entry of the cost ledger, written as the Cost tab would.
   */
  async create(dto: CreateMovieProjectRequestDto, user: AuthenticatedUser) {
    const studio = dto.studioId ? await this.studios.assertUsable(dto.studioId) : null;
    for (const season of dto.seasons ?? []) {
      assertFormatAllows(dto.projectType, { seasons: dto.seasons!.length, episodesInSeason: season.episodes.length });
    }
    const seasons = (dto.seasons ?? []).map((season) => {
      const release = seasonRelease(season);
      const episodes = season.episodes.map((episode) => ({
        episode,
        deliveryDeadline: deadlineDay(episode.deliveryDeadline),
      }));
      assertDeliveredBeforeRelease(
        episodes.map((e) => e.deliveryDeadline),
        release.releaseStartDate,
      );
      return { season, release, episodes };
    });
    const projectId = await this.prisma.$transaction(async (tx) => {
      const genreIds = await resolveGenreIds(tx, dto.genreIds);
      const movie = await tx.movie.create({
        data: {
          title: dto.title.trim(),
          synopsis: dto.synopsis?.trim() || undefined,
          releaseYear: dto.releaseYear,
          ageRating: dto.ageRating,
          genres: { create: genreIds.map((genreId) => ({ genreId })) },
          project: {
            create: {
              ideaDescription: dto.ideaDescription.trim(),
              projectType: dto.projectType,
              studioId: dto.studioId,
              managerId: user.id,
            },
          },
        },
      });
      let episodeNumber = 1;
      for (const [index, { season, release, episodes }] of seasons.entries()) {
        const created = await tx.season.create({
          data: {
            movieId: movie.id,
            seasonNumber: index + 1,
            title: season.title,
            ...release,
          },
        });
        await tx.episode.createMany({
          data: episodes.map(({ episode, deliveryDeadline }) => ({
            movieId: movie.id,
            seasonId: created.id,
            episodeNumber: episodeNumber++,
            title: episode.title.trim(),
            script: episode.script,
            targetDurationSeconds: episode.targetDurationSeconds,
            deliveryDeadline,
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
      // The studio is picked at creation, when the scripts are completed, or by a studio change: never by a
      // plain edit, which would skip the contract.
      throw new ForbiddenException('Pick the studio at creation, on the Final Script or by a studio change');
    }

    const { genreIds, ...fields } = dto;
    const changes = splitUpdate(fields);
    await this.prisma.$transaction(async (tx) => {
      if (dto.projectType && dto.projectType !== project.projectType)
        await assertFormatChange(tx, projectId, dto.projectType);
      await tx.movieProject.update({ where: { id: projectId }, data: changes.project });
      await tx.movie.update({ where: { id: projectId }, data: changes.movie });
      if (genreIds) {
        const kept = (await tx.movieGenre.findMany({ where: { movieId: projectId }, select: { genreId: true } })).map(
          (row) => row.genreId,
        );
        await this.replaceGenres(tx, projectId, await resolveGenreIds(tx, genreIds, kept));
      }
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
    // The project id is the movie id (1:1). Only embedding-text fields matter here; the index
    // job dedupes by content hash, and its sweep is the safety net when the queue is down.
    const touchesEmbeddingText =
      genreIds !== undefined ||
      'projectType' in changes.project ||
      'title' in changes.movie ||
      'synopsis' in changes.movie ||
      'releaseYear' in changes.movie;
    if (touchesEmbeddingText) await enqueueMovieEmbedding(this.queue, projectId, this.logger);
    return this.detail(projectId, user);
  }

  async events(projectId: string, user: AuthenticatedUser) {
    await this.access.project(projectId, user, 'read');
    return this.auditLog.findForProject(projectId);
  }

  private async replaceGenres(tx: PrismaTx, movieId: string, genreIds: string[]) {
    await tx.movieGenre.deleteMany({ where: { movieId } });
    await tx.movieGenre.createMany({ data: genreIds.map((genreId) => ({ movieId, genreId })) });
  }
}
