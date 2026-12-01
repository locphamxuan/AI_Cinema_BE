import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { EpisodeStatus, type Episode } from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import {
  assertEpisodeStatus,
  assertProjectStatus,
  assertScriptEditable,
  EPISODE_STATUSES_BEFORE_APPROVAL,
  initialEpisodeStatus,
  OPEN_PROJECT_STATUSES,
} from 'src/modules/production/project-access/project-rules';
import type { NewEpisodeDto, NewSeasonDto } from '../dto/create-movie-project.request.dto';
import type { UpdateEpisodeRequestDto, UpdateSeasonRequestDto } from '../dto/project-actions.request.dto';
import {
  assertExpectedRelease,
  assertReleaseWindow,
  changedDay,
  deadlineDay,
  newEpisodeSchedule,
  seasonWindow,
  type ReleaseWindow,
} from '../episode-schedule';

/** BR-37: at most 100 episodes in a season and 20 seasons in a movie, as the create form allows. */
export const MAX_EPISODES_PER_SEASON = 100;
export const MAX_SEASONS_PER_MOVIE = 20;

/** Seasons and episodes of a project; numbering goes on where the movie left off (BR-37). */
@Injectable()
export class ProjectStructureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly auditLog: AuditLogService,
  ) {}

  async addSeason(projectId: string, dto: NewSeasonDto, user: AuthenticatedUser) {
    const project = await this.access.project(projectId, user, 'manager');
    assertProjectStatus(project.status, OPEN_PROJECT_STATUSES, 'add a season');
    const window = seasonWindow(dto);
    return this.prisma.$transaction(async (tx) => {
      await this.lockMovie(tx, projectId);
      await this.assertProjectEditable(tx, projectId, 'add a season');
      const last = await tx.season.aggregate({ where: { movieId: projectId }, _max: { seasonNumber: true } });
      if ((last._max.seasonNumber ?? 0) >= MAX_SEASONS_PER_MOVIE) {
        throw new ConflictException({
          message: `A movie has at most ${MAX_SEASONS_PER_MOVIE} seasons`,
          details: { reason: 'SEASON_LIMIT_REACHED', max: MAX_SEASONS_PER_MOVIE },
        });
      }
      const season = await tx.season.create({
        data: {
          movieId: projectId,
          seasonNumber: (last._max.seasonNumber ?? 0) + 1,
          title: dto.title,
          ...window,
        },
      });
      await this.createEpisodes(tx, projectId, season.id, dto.episodes, window, initialEpisodeStatus(project.status));
      return tx.season.findUniqueOrThrow({
        where: { id: season.id },
        include: { episodes: { orderBy: { episodeNumber: 'asc' } } },
      });
    });
  }

  /** Title and release window; the window must still hold the expected release date of every episode (BR-60). */
  async updateSeason(seasonId: string, dto: UpdateSeasonRequestDto, user: AuthenticatedUser) {
    const season = await this.prisma.season.findUnique({
      where: { id: seasonId },
      include: { episodes: { select: { episodeNumber: true, expectedReleaseDate: true } } },
    });
    if (!season) throw new NotFoundException('Season not found');
    const project = await this.access.project(season.movieId, user, 'manager');
    assertProjectStatus(project.status, OPEN_PROJECT_STATUSES, 'edit a season');

    const window: ReleaseWindow = {
      releaseStartDate: changedDay(dto.releaseStartDate, season.releaseStartDate),
      releaseEndDate: changedDay(dto.releaseEndDate, season.releaseEndDate),
    };
    assertReleaseWindow(window);
    for (const episode of season.episodes) {
      try {
        assertExpectedRelease(episode.expectedReleaseDate, null, window);
      } catch {
        throw new BadRequestException(
          `Episode ${episode.episodeNumber} is expected outside the new release window; move it first`,
        );
      }
    }
    return this.prisma.$transaction(async (tx) => {
      await this.lockMovie(tx, project.id);
      await this.assertProjectEditable(tx, project.id, 'edit a season');
      const updated = await tx.season.update({ where: { id: seasonId }, data: { title: dto.title, ...window } });
      await this.record(tx, CONTENT_EVENT.SEASON_UPDATED, 'Season', seasonId, project.id, user.id, Object.keys(dto));
      return updated;
    });
  }

  async addEpisode(seasonId: string, dto: NewEpisodeDto, user: AuthenticatedUser) {
    const season = await this.prisma.season.findUnique({ where: { id: seasonId } });
    if (!season) throw new NotFoundException('Season not found');
    const project = await this.access.project(season.movieId, user, 'manager');
    assertProjectStatus(project.status, OPEN_PROJECT_STATUSES, 'add an episode');
    return this.prisma.$transaction(async (tx) => {
      await this.lockMovie(tx, project.id);
      await this.assertProjectEditable(tx, project.id, 'add an episode');
      const inSeason = await tx.episode.count({ where: { seasonId } });
      if (inSeason >= MAX_EPISODES_PER_SEASON) {
        throw new ConflictException({
          message: `A season has at most ${MAX_EPISODES_PER_SEASON} episodes`,
          details: { reason: 'EPISODE_LIMIT_REACHED', max: MAX_EPISODES_PER_SEASON },
        });
      }
      const [episode] = await this.createEpisodes(
        tx,
        project.id,
        seasonId,
        [dto],
        season,
        initialEpisodeStatus(project.status),
      );
      return episode;
    });
  }

  async updateEpisode(episodeId: string, dto: UpdateEpisodeRequestDto, user: AuthenticatedUser) {
    const episode = await this.access.episode(episodeId, user, 'manager');
    assertProjectStatus(episode.project.status, OPEN_PROJECT_STATUSES, 'edit an episode');
    if (dto.targetDurationSeconds !== undefined) {
      assertEpisodeStatus(episode.status, EPISODE_STATUSES_BEFORE_APPROVAL, 'change the target duration');
    }
    const { deliveryDeadline, expectedReleaseDate, ...fields } = dto;
    const schedule = await this.scheduleChange(episode, deliveryDeadline, expectedReleaseDate);
    return this.prisma.$transaction(async (tx) => {
      await this.lockMovie(tx, episode.project.id);
      await this.assertProjectEditable(tx, episode.project.id, 'edit an episode');
      const updated = await tx.episode.update({ where: { id: episodeId }, data: { ...fields, ...schedule } });
      await this.record(
        tx,
        CONTENT_EVENT.EPISODE_UPDATED,
        'Episode',
        episodeId,
        episode.project.id,
        user.id,
        Object.keys(dto),
      );
      return updated;
    });
  }

  /** The project history shows who changed a season or an episode, and which fields (§4.1.6). */
  private record(
    tx: PrismaTx,
    action: typeof CONTENT_EVENT.SEASON_UPDATED | typeof CONTENT_EVENT.EPISODE_UPDATED,
    entityType: 'Season' | 'Episode',
    entityId: string,
    projectId: string,
    actorId: string,
    fields: string[],
  ) {
    return this.auditLog.record({ action, entityType, entityId, projectId, actorId, payload: { fields } }, tx);
  }

  /**
   * Dates an edit changes. A moved deadline is also the studio due date once handed off: one deadline per
   * episode (BR-38). The expected release date must stay in the season window and after the deadline (BR-60).
   */
  private async scheduleChange(episode: Episode, deadlineValue?: string, releaseValue?: string | null) {
    if (deadlineValue === undefined && releaseValue === undefined) return {};
    let deadline = episode.deliveryDeadline;
    if (deadlineValue !== undefined) {
      assertEpisodeStatus(episode.status, EPISODE_STATUSES_BEFORE_APPROVAL, 'move the deadline');
      deadline = deadlineDay(deadlineValue);
    }
    const expected = changedDay(releaseValue, episode.expectedReleaseDate);
    const season = await this.prisma.season.findUniqueOrThrow({ where: { id: episode.seasonId } });
    assertExpectedRelease(expected, deadline, season);
    return {
      ...(deadlineValue === undefined
        ? {}
        : { deliveryDeadline: deadline, ...(episode.dueDate ? { dueDate: deadline } : {}) }),
      ...(releaseValue === undefined ? {} : { expectedReleaseDate: expected }),
    };
  }

  /** Episode numbers are unique per movie, so concurrent additions are serialised on the movie row. */
  private async lockMovie(tx: PrismaTx, projectId: string) {
    await tx.$queryRaw`SELECT id FROM movie_projects WHERE id = ${projectId}::uuid FOR UPDATE`;
  }

  private async assertProjectEditable(tx: PrismaTx, projectId: string, action: string) {
    const project = await tx.movieProject.findUniqueOrThrow({
      where: { id: projectId },
      select: { status: true, scriptCompletedAt: true },
    });
    assertProjectStatus(project.status, OPEN_PROJECT_STATUSES, action);
    assertScriptEditable(project.scriptCompletedAt);
  }

  private async createEpisodes(
    tx: PrismaTx,
    projectId: string,
    seasonId: string,
    episodes: NewEpisodeDto[],
    window: ReleaseWindow,
    status: ReturnType<typeof initialEpisodeStatus>,
  ) {
    const last = await tx.episode.aggregate({ where: { movieId: projectId }, _max: { episodeNumber: true } });
    let episodeNumber = (last._max.episodeNumber ?? 0) + 1;
    const created: Episode[] = [];
    for (const episode of episodes) {
      const { deliveryDeadline, expectedReleaseDate } = newEpisodeSchedule(episode, window);
      created.push(
        await tx.episode.create({
          data: {
            movieId: projectId,
            seasonId,
            episodeNumber: episodeNumber++,
            title: episode.title.trim(),
            script: episode.script,
            targetDurationSeconds: episode.targetDurationSeconds,
            deliveryDeadline,
            expectedReleaseDate,
            // Added after the hand-off: the studio is due on the deadline right away.
            ...(status === EpisodeStatus.AWAITING_MEDIA ? { dueDate: deliveryDeadline } : {}),
            status,
          },
        }),
      );
    }
    return created;
  }
}
