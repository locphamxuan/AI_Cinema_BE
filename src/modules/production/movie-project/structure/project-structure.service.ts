import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { EpisodeStatus, type Episode } from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import {
  assertEpisodeStatus,
  assertFormatAllows,
  assertProjectStatus,
  assertScriptEditable,
  EPISODE_STATUSES_BEFORE_APPROVAL,
  initialEpisodeStatus,
  OPEN_PROJECT_STATUSES,
} from 'src/modules/production/project-access/project-rules';
import type { NewEpisodeDto, NewSeasonDto } from '../dto/create-movie-project.request.dto';
import type { UpdateEpisodeRequestDto, UpdateSeasonRequestDto } from '../dto/project-actions.request.dto';
import { assertDeliveredBeforeRelease, changedDay, deadlineDay, seasonRelease } from '../episode-schedule';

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
    const release = seasonRelease(dto);
    assertDeliveredBeforeRelease(
      dto.episodes.map((episode) => deadlineDay(episode.deliveryDeadline)),
      release.releaseStartDate,
    );
    return this.prisma.$transaction(async (tx) => {
      await this.lockMovie(tx, projectId);
      await this.assertProjectEditable(tx, projectId, 'add a season');
      const last = await tx.season.aggregate({ where: { movieId: projectId }, _max: { seasonNumber: true } });
      assertFormatAllows(project.projectType, {
        seasons: (last._max.seasonNumber ?? 0) + 1,
        episodesInSeason: dto.episodes.length,
      });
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
          ...release,
        },
      });
      await this.createEpisodes(tx, projectId, season.id, dto.episodes, initialEpisodeStatus(project.status));
      return tx.season.findUniqueOrThrow({
        where: { id: season.id },
        include: { episodes: { orderBy: { episodeNumber: 'asc' } } },
      });
    });
  }

  /** Title and release day of a season. */
  async updateSeason(seasonId: string, dto: UpdateSeasonRequestDto, user: AuthenticatedUser) {
    const season = await this.prisma.season.findUnique({ where: { id: seasonId } });
    if (!season) throw new NotFoundException('Season not found');
    const project = await this.access.project(season.movieId, user, 'manager');
    assertProjectStatus(project.status, OPEN_PROJECT_STATUSES, 'edit a season');
    const releaseStartDate = changedDay(dto.releaseStartDate, season.releaseStartDate);
    return this.prisma.$transaction(async (tx) => {
      await this.lockMovie(tx, project.id);
      await this.assertProjectEditable(tx, project.id, 'edit a season');
      if (dto.releaseStartDate !== undefined) {
        const episodes = await tx.episode.findMany({ where: { seasonId }, select: { deliveryDeadline: true } });
        assertDeliveredBeforeRelease(
          episodes.map((episode) => episode.deliveryDeadline),
          releaseStartDate,
        );
      }
      const updated = await tx.season.update({ where: { id: seasonId }, data: { title: dto.title, releaseStartDate } });
      await this.record(tx, CONTENT_EVENT.SEASON_UPDATED, 'Season', seasonId, project.id, user.id, Object.keys(dto));
      return updated;
    });
  }

  async addEpisode(seasonId: string, dto: NewEpisodeDto, user: AuthenticatedUser) {
    const season = await this.prisma.season.findUnique({ where: { id: seasonId } });
    if (!season) throw new NotFoundException('Season not found');
    const project = await this.access.project(season.movieId, user, 'manager');
    assertProjectStatus(project.status, OPEN_PROJECT_STATUSES, 'add an episode');
    assertDeliveredBeforeRelease([deadlineDay(dto.deliveryDeadline)], season.releaseStartDate);
    return this.prisma.$transaction(async (tx) => {
      await this.lockMovie(tx, project.id);
      await this.assertProjectEditable(tx, project.id, 'add an episode');
      const inSeason = await tx.episode.count({ where: { seasonId } });
      assertFormatAllows(project.projectType, { seasons: 1, episodesInSeason: inSeason + 1 });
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
    const { deliveryDeadline, ...fields } = dto;
    const schedule = this.scheduleChange(episode, deliveryDeadline);
    if (deliveryDeadline !== undefined && episode.seasonId) {
      const season = await this.prisma.season.findUnique({
        where: { id: episode.seasonId },
        select: { releaseStartDate: true },
      });
      assertDeliveredBeforeRelease([deadlineDay(deliveryDeadline)], season?.releaseStartDate);
    }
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

  /** A moved deadline is also the studio due date once handed off: one deadline per episode (BR-38). */
  private scheduleChange(episode: Episode, deadlineValue?: string) {
    if (deadlineValue === undefined) return {};
    assertEpisodeStatus(episode.status, EPISODE_STATUSES_BEFORE_APPROVAL, 'move the deadline');
    const deadline = deadlineDay(deadlineValue);
    return { deliveryDeadline: deadline, ...(episode.dueDate ? { dueDate: deadline } : {}) };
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
    status: ReturnType<typeof initialEpisodeStatus>,
  ) {
    const last = await tx.episode.aggregate({ where: { movieId: projectId }, _max: { episodeNumber: true } });
    let episodeNumber = (last._max.episodeNumber ?? 0) + 1;
    const created: Episode[] = [];
    for (const episode of episodes) {
      const deliveryDeadline = deadlineDay(episode.deliveryDeadline);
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
