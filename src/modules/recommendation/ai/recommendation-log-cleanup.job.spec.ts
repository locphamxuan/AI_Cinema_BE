import type { AppConfig } from 'src/config/app-config';
import type { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { RecommendationLogCleanupJob } from './recommendation-log-cleanup.job';
import type { RecommendationAiLogService } from './recommendation-ai.log.service';

type CleanupHandler = () => Promise<void>;

function buildJob(retentionDays = 90) {
  const runLog = { cleanupOlderThan: jest.fn().mockResolvedValue(3) };
  const queue = { every: jest.fn(), register: jest.fn() };
  const config = { recommendationAi: { logRetentionDays: retentionDays } } as unknown as AppConfig;
  const job = new RecommendationLogCleanupJob(
    runLog as unknown as RecommendationAiLogService,
    queue as unknown as JobQueue,
    config,
  );
  return { runLog, queue, job };
}

describe('RecommendationLogCleanupJob', () => {
  it('registers the daily cleanup schedule', () => {
    const { queue, job } = buildJob();
    job.onModuleInit();
    expect(queue.every).toHaveBeenCalledWith('recommendation.log.cleanup', 24 * 3600 * 1000, expect.any(Function));
  });

  it('cleanup deletes runs older than the configured retention', async () => {
    const { runLog, queue, job } = buildJob();
    job.onModuleInit();
    const cleanup = (queue.every.mock.calls as unknown[][])[0][2] as CleanupHandler;

    await cleanup();

    expect(runLog.cleanupOlderThan).toHaveBeenCalledWith(90);
  });
});
