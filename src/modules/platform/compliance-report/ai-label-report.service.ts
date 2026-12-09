import { Injectable } from '@nestjs/common';
import { EpisodeStatus } from '@prisma/client';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { ReportRange } from 'src/modules/episode-access/billing-reports/report-range';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { LABEL_FOR_RELEASE, labelProblem } from 'src/modules/production/content-review/ai-label-rules';
import { AI_LABEL_REPORT_EVENTS, eventDetail, labelColumns, type AiLabelReportEvent } from './ai-label-events';

/** More rows than a period of labelling ever holds; a wider export is asked for in several periods. */
const MAX_EVENTS = 10_000;

type Payload = Record<string, unknown>;

/**
 * Điều 44 Luật 134/2025/QH15, Điều 18 NĐ 142/2026/NĐ-CP: the AI label audit trail an Admin hands the regulator. Read
 * only from the append-only `audit_logs` (the database refuses to change or delete a row), plus a live check that
 * every episode on the platform right now carries a valid label.
 */
@Injectable()
export class AiLabelReportService {
  constructor(private readonly prisma: PrismaService) {}

  async report(range: ReportRange, movieId?: string) {
    const [events, published] = await Promise.all([this.events(range, movieId), this.publishedLabels(movieId)]);
    const count = (action: string) => events.filter((e) => e.action === action).length;
    return {
      range,
      summary: {
        labelsApplied: count(CONTENT_EVENT.AI_LABEL_APPLIED),
        labelsPublished: count(CONTENT_EVENT.AI_LABEL_PUBLISHED),
        labelsWithdrawn: count(CONTENT_EVENT.AI_LABEL_WITHDRAWN),
        compliancePassed: count(CONTENT_EVENT.COMPLIANCE_PASSED),
        complianceFailed: count(CONTENT_EVENT.COMPLIANCE_FAILED),
        publishedEpisodes: published.total,
        publishedWithValidLabel: published.total - published.problems.length,
      },
      publishedWithoutValidLabel: published.problems,
      events,
    };
  }

  /** The labelling events of the period, oldest first, as a regulator reads them. */
  async events(range: ReportRange, movieId?: string): Promise<AiLabelReportEvent[]> {
    const rows = await this.prisma.auditLog.findMany({
      where: {
        action: { in: Object.keys(AI_LABEL_REPORT_EVENTS) },
        createdAt: { gte: range.from, lte: range.to },
        ...(movieId ? { projectId: movieId } : {}),
      },
      orderBy: { createdAt: 'asc' },
      take: MAX_EVENTS,
      include: { actor: { select: { fullName: true, role: true } } },
    });
    const payloads = rows.map((row) => (row.payload ?? {}) as Payload);
    const episodeIds = [
      ...new Set(payloads.map((p) => p.episodeId).filter((id): id is string => typeof id === 'string')),
    ];
    const movieIds = [...new Set(rows.map((row) => row.projectId).filter((id): id is string => id !== null))];
    const [episodes, movies] = await Promise.all([
      this.prisma.episode.findMany({ where: { id: { in: episodeIds } }, select: { id: true, episodeNumber: true } }),
      this.prisma.movie.findMany({ where: { id: { in: movieIds } }, select: { id: true, title: true } }),
    ]);
    const episodeNumber = new Map(episodes.map((e) => [e.id, e.episodeNumber]));
    const movieTitle = new Map(movies.map((m) => [m.id, m.title]));

    return rows.map((row, i) => {
      const payload = payloads[i];
      const episodeId = typeof payload.episodeId === 'string' ? payload.episodeId : null;
      return {
        id: row.id,
        at: row.createdAt,
        action: row.action,
        actionLabel: AI_LABEL_REPORT_EVENTS[row.action],
        actorName: row.actor?.fullName ?? null,
        actorRole: row.actor?.role ?? null,
        movieId: row.projectId,
        movieTitle: row.projectId ? (movieTitle.get(row.projectId) ?? null) : null,
        episodeId,
        episodeNumber: episodeId ? (episodeNumber.get(episodeId) ?? null) : null,
        ...labelColumns(payload),
        detail: eventDetail(row.action, payload),
      };
    });
  }

  /** Every episode public right now and, of those, the ones whose label is missing or no longer valid. */
  private async publishedLabels(movieId?: string) {
    const episodes = await this.prisma.episode.findMany({
      where: { status: EpisodeStatus.PUBLISHED, ...(movieId ? { movieId } : {}) },
      orderBy: [{ movieId: 'asc' }, { episodeNumber: 'asc' }],
      select: {
        id: true,
        episodeNumber: true,
        movie: { select: { id: true, title: true } },
        approvedMediaAsset: { select: { aiContentLabel: { select: LABEL_FOR_RELEASE } } },
      },
    });
    const problems = episodes.flatMap((episode) => {
      const problem = labelProblem(episode.approvedMediaAsset?.aiContentLabel ?? null);
      return problem
        ? [
            {
              episodeId: episode.id,
              episodeNumber: episode.episodeNumber,
              movieId: episode.movie.id,
              movieTitle: episode.movie.title,
              missing: problem,
            },
          ]
        : [];
    });
    return { total: episodes.length, problems };
  }
}
