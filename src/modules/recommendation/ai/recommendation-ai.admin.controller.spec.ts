import { PERMISSION } from 'src/common/auth/permissions';
import { PERMISSIONS_KEY } from 'src/common/decorators/require-permission.decorator';
import type { MovieEmbeddingJob, MovieEmbeddingStatus } from './movie-embedding.job';
import { RecommendationAiAdminController } from './recommendation-ai.admin.controller';
import type { AiRecommendationRunSummary, RecommendationAiLogService } from './recommendation-ai.log.service';

describe('RecommendationAiAdminController', () => {
  const status = {
    mode: 'off',
    embeddingModel: 'embed-model',
    dimensions: 768,
    listedMovies: 2,
    tasteProfiles: 0,
    ready: 1,
    pending: 0,
    failed: 0,
    missing: 1,
    stale: 0,
  } as MovieEmbeddingStatus;
  const summary = {
    windowHours: 24,
    totalRuns: 0,
    okRuns: 0,
    fallbackRuns: 0,
    errorRuns: 0,
    fallbackRate: 0,
    avgLatencyMs: null,
    p95LatencyMs: null,
    promptTokens: 0,
    completionTokens: 0,
    alerts: [],
  } as AiRecommendationRunSummary;
  const job = {
    reindexAll: jest.fn().mockResolvedValue({ total: 2, queued: 2 }),
    reindexOne: jest.fn().mockResolvedValue({ movieId: 'm1', queued: true }),
    status: jest.fn().mockResolvedValue(status),
  };
  const runLog = {
    summary: jest.fn().mockResolvedValue(summary),
    listRecent: jest.fn().mockResolvedValue([{ id: 'r1' }]),
  };
  const newController = () =>
    new RecommendationAiAdminController(
      job as unknown as MovieEmbeddingJob,
      runLog as unknown as RecommendationAiLogService,
    );

  beforeEach(() => {
    jest.clearAllMocks();
    job.status.mockResolvedValue(status);
    runLog.summary.mockResolvedValue(summary);
    runLog.listRecent.mockResolvedValue([{ id: 'r1' }]);
  });

  it('requires the recommendation:manage permission', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, RecommendationAiAdminController)).toEqual([
      PERMISSION.RECOMMENDATION_MANAGE,
    ]);
  });

  it('delegates reindex-all and reindex-one to the embedding job', async () => {
    const controller = newController();
    await expect(controller.reindexAll()).resolves.toEqual({ total: 2, queued: 2 });
    await expect(controller.reindexOne('m1')).resolves.toEqual({ movieId: 'm1', queued: true });
    expect(job.reindexOne).toHaveBeenCalledWith('m1');
  });

  it('merges index status with 24h run metrics and caches the result for 60s', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      const controller = newController();

      const first = await controller.status();
      expect(first).toMatchObject({ listedMovies: 2, runsLast24h: { windowHours: 24 } });

      await controller.status();
      expect(job.status).toHaveBeenCalledTimes(1);
      expect(runLog.summary).toHaveBeenCalledTimes(1);

      jest.spyOn(Date, 'now').mockReturnValue(1_000_000 + 61_000);
      await controller.status();
      expect(job.status).toHaveBeenCalledTimes(2);
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('clamps the runs limit between 1 and 200 with a default of 50', async () => {
    const controller = newController();

    await controller.runs(undefined);
    expect(runLog.listRecent).toHaveBeenLastCalledWith(50);

    await controller.runs('10');
    expect(runLog.listRecent).toHaveBeenLastCalledWith(10);

    await controller.runs('9999');
    expect(runLog.listRecent).toHaveBeenLastCalledWith(200);

    await controller.runs('không phải số');
    expect(runLog.listRecent).toHaveBeenLastCalledWith(50);
  });
});
