import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { paginate, type PaginateQuery } from '@nestarc/pagination';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { CONTRACT_DETAIL, OPEN_CONTRACT_STATUSES } from 'src/modules/production/contract/contract-rounds';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import { lastActivityOf, LIST_ROW, PROJECT_PAGE, titledProjects } from './project-list';

/** A list row plus what the role dashboards derive their work from; every relation is one query, however long the page. */
const PIPELINE_ROW = {
  ...LIST_ROW,
  movie: {
    include: {
      _count: { select: { episodes: true } },
      genres: { include: { genre: { select: { id: true, name: true } } } },
      episodes: {
        orderBy: { episodeNumber: 'asc' },
        select: {
          id: true,
          seasonId: true,
          season: { select: { seasonNumber: true } },
          episodeNumber: true,
          title: true,
          status: true,
          finalConfirmedAt: true,
          coinPrice: true,
          updatedAt: true,
        },
      },
    },
  },
  // At most one round is being negotiated at a time.
  contracts: {
    where: { status: { in: OPEN_CONTRACT_STATUSES } },
    orderBy: { round: 'desc' },
    take: 1,
    include: CONTRACT_DETAIL,
  },
} satisfies Prisma.MovieProjectInclude;

type PipelineRow = Prisma.MovieProjectGetPayload<{ include: typeof PIPELINE_ROW }>;
type PipelineEpisodeRow = PipelineRow['movie']['episodes'][number];

/**
 * Episodes are numbered across the whole film; a multi-season film names them by season ("Mùa 3 · Tập 2"), so each
 * one also carries its season number and its place within that season.
 */
export function withSeasonPlace(episodes: PipelineEpisodeRow[]) {
  const seen = new Map<string, number>();
  return episodes.map(({ season, ...episode }) => {
    const seasonEpisodeNumber = (seen.get(episode.seasonId) ?? 0) + 1;
    seen.set(episode.seasonId, seasonEpisodeNumber);
    return { ...episode, seasonNumber: season.seasonNumber, seasonEpisodeNumber };
  });
}

function pipelineView(row: PipelineRow, lastActivityAt: Date | undefined) {
  const {
    movie: { _count: movieCount, genres, episodes, ...movie },
    contracts,
    ...project
  } = row;
  return {
    ...movie,
    ...project,
    _count: { episodes: movieCount.episodes },
    lastActivityAt: lastActivityAt ?? project.updatedAt,
    genres: genres.map(({ genre }) => genre),
    episodes: withSeasonPlace(episodes),
    contract: contracts[0] ?? null,
  };
}

/**
 * Where each project stands, for the role dashboards: the same projects and paging as `GET /projects`, each with
 * when its scripts were completed, its episodes and open contract round, so a dashboard reads one page instead of two requests per project.
 */
@Injectable()
export class ProjectPipelineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
  ) {}

  async list(query: PaginateQuery, user: AuthenticatedUser) {
    const readable = await this.access.readableWhere(user);
    const page = await paginate(query, this.prisma.movieProject, {
      where: { AND: [readable, titledProjects(query)] },
      relations: PIPELINE_ROW,
      ...PROJECT_PAGE,
    });
    const rows = page.data as PipelineRow[];
    const lastActivity = await lastActivityOf(
      this.prisma,
      rows.map((row) => row.id),
    );
    return { ...page, data: rows.map((row) => pipelineView(row, lastActivity.get(row.id))) };
  }
}
