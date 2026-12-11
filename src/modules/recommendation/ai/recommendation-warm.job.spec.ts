import type { AppConfig } from 'src/config/app-config';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import type { RecommendationAiOrchestrator } from './recommendation-ai.orchestrator';
import type { RecommendationAiLogService } from './recommendation-ai.log.service';
import { RecommendationWarmJob } from './recommendation-warm.job';
import type { RecommendationService } from '../recommendation.service';

function buildJob(mode = 'embeddings') {
  const prisma = {
    watchProgress: {
      findMany: jest.fn().mockResolvedValue([{ userId: 'u1' }, { userId: 'u2' }, { userId: 'u3' }]),
    },
  };
  const recommendations = { forYou: jest.fn().mockResolvedValue([]) };
  const orchestrator = { isEnabledFor: jest.fn().mockReturnValue(true) };
  const runLog = { checkAlerts: jest.fn().mockResolvedValue([]) };
  const queue = { every: jest.fn(), register: jest.fn() };
  const config = { recommendationAi: { mode } } as unknown as AppConfig;
  const job = new RecommendationWarmJob(
    prisma as unknown as PrismaService,
    recommendations as unknown as RecommendationService,
    orchestrator as unknown as RecommendationAiOrchestrator,
    runLog as unknown as RecommendationAiLogService,
    queue as unknown as JobQueue,
    config,
  );
  return { prisma, recommendations, orchestrator, runLog, queue, job };
}

describe('RecommendationWarmJob', () => {
  it('registers the 6-hour warm schedule', () => {
    const { queue, job } = buildJob();
    job.onModuleInit();
    expect(queue.every).toHaveBeenCalledWith('recommendation.warm', 6 * 3600 * 1000, expect.any(Function));
  });

  it('warms the for-you cache of enabled active members only, then checks alerts', async () => {
    const { recommendations, orchestrator, runLog, job } = buildJob();
    orchestrator.isEnabledFor.mockImplementation((userId: string) => userId !== 'u2');

    await job.warm();

    expect(recommendations.forYou).toHaveBeenCalledTimes(2);
    expect(recommendations.forYou).toHaveBeenCalledWith('u1');
    expect(recommendations.forYou).toHaveBeenCalledWith('u3');
    expect(runLog.checkAlerts).toHaveBeenCalledTimes(1);
  });

  it('does nothing while the AI mode is off', async () => {
    const { prisma, recommendations, job } = buildJob('off');

    await job.warm();

    expect(prisma.watchProgress.findMany).not.toHaveBeenCalled();
    expect(recommendations.forYou).not.toHaveBeenCalled();
  });

  it('continues past a member whose warming fails', async () => {
    const { recommendations, job } = buildJob();
    recommendations.forYou.mockRejectedValueOnce(new Error('db hiccup')).mockResolvedValue([]);

    await expect(job.warm()).resolves.toBeUndefined();
    expect(recommendations.forYou).toHaveBeenCalledTimes(3);
  });
});
