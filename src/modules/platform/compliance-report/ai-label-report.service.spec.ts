import { EpisodeStatus } from '@prisma/client';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { AiLabelReportService } from './ai-label-report.service';

describe('AiLabelReportService', () => {
  const prisma = {
    auditLog: { findMany: jest.fn() },
    episode: { findMany: jest.fn() },
    movie: { findMany: jest.fn() },
  };
  const service = new AiLabelReportService(prisma as unknown as PrismaService);
  const range = { from: new Date('2026-12-01T00:00:00+07:00'), to: new Date('2026-12-31T23:59:59.999+07:00') };
  const policy = {
    id: 'pol-1',
    name: 'Nhãn AI',
    version: '1.0',
    isActive: true,
    effectiveFrom: null,
    effectiveTo: null,
  };
  const label = { id: 'l1', labelType: 'AI_GENERATED', labelText: 'Phim do AI tạo', displayLocation: null, policy };

  const row = (
    action: string,
    payload: Record<string, unknown>,
    actor: unknown = { fullName: 'Lan', role: 'CONTENT_MANAGER' },
  ) => ({
    id: `log-${action}`,
    action,
    createdAt: new Date('2026-12-05T03:00:00Z'),
    projectId: 'movie-1',
    payload,
    actor,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.auditLog.findMany.mockResolvedValue([
      row(CONTENT_EVENT.AI_LABEL_APPLIED, {
        episodeId: 'ep-1',
        labelType: 'AI_GENERATED',
        labelText: 'Phim do AI tạo',
        policyVersion: '1.0',
        legalBasis: 'Điều 44',
        proposedLabelType: 'AI_EDITED',
        previous: null,
      }),
      row(CONTENT_EVENT.COMPLIANCE_PASSED, { episodeId: 'ep-1', results: { AI_LABEL_PRESENCE: 'PASS' } }),
      row(CONTENT_EVENT.AI_LABEL_PUBLISHED, { episodeId: 'ep-1', labelText: 'Phim do AI tạo' }, null),
    ]);
    prisma.episode.findMany.mockImplementation(({ where }: { where: { status?: string } }) =>
      Promise.resolve(
        where.status === EpisodeStatus.PUBLISHED
          ? [
              {
                id: 'ep-1',
                episodeNumber: 1,
                movie: { id: 'movie-1', title: 'Phim A' },
                approvedMediaAsset: { aiContentLabel: label },
              },
              {
                id: 'ep-2',
                episodeNumber: 2,
                movie: { id: 'movie-1', title: 'Phim A' },
                approvedMediaAsset: { aiContentLabel: null },
              },
            ]
          : [{ id: 'ep-1', episodeNumber: 1 }],
      ),
    );
    prisma.movie.findMany.mockResolvedValue([{ id: 'movie-1', title: 'Phim A' }]);
  });

  it('reads only the labelling events of the period and movie, oldest first', async () => {
    await service.events(range, 'movie-1');
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          action: {
            in: expect.arrayContaining([CONTENT_EVENT.AI_LABEL_APPLIED, CONTENT_EVENT.AI_LABEL_WITHDRAWN]) as unknown,
          },
          createdAt: { gte: range.from, lte: range.to },
          projectId: 'movie-1',
        },
        orderBy: { createdAt: 'asc' },
      }),
    );
  });

  it('names the movie, the episode, who acted and what the label said', async () => {
    const [applied, passed, published] = await service.events(range);
    expect(applied).toMatchObject({
      actionLabel: 'Gắn / đổi nhãn AI',
      actorName: 'Lan',
      movieTitle: 'Phim A',
      episodeNumber: 1,
      labelText: 'Phim do AI tạo',
      policyVersion: '1.0',
      detail: 'Hãng phim đề xuất: AI_EDITED',
    });
    expect(passed.detail).toBe('AI_LABEL_PRESENCE: PASS');
    expect(published).toMatchObject({ actorName: null, policyVersion: null });
  });

  it('counts the events and lists every published episode without a valid label', async () => {
    const report = await service.report(range);
    expect(report.summary).toEqual({
      labelsApplied: 1,
      labelsPublished: 1,
      labelsWithdrawn: 0,
      compliancePassed: 1,
      complianceFailed: 0,
      publishedEpisodes: 2,
      publishedWithValidLabel: 1,
    });
    expect(report.publishedWithoutValidLabel).toEqual([
      { episodeId: 'ep-2', episodeNumber: 2, movieId: 'movie-1', movieTitle: 'Phim A', missing: 'an AI label (BR-40)' },
    ]);
  });
});
