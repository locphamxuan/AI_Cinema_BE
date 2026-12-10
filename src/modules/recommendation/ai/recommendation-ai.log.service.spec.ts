import { RecommendationRunStatus } from '@prisma/client';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { RecommendationAiLogService } from './recommendation-ai.log.service';

describe('RecommendationAiLogService', () => {
  it('writes one metadata row per run, truncating the fallback reason', async () => {
    const prisma = { aiRecommendationRun: { create: jest.fn().mockResolvedValue({}) } };
    const service = new RecommendationAiLogService(prisma as unknown as PrismaService);

    await service.record({
      userId: 'u1',
      surface: 'for-you',
      mode: 'full',
      model: 'gemini-test',
      candidateCount: 15,
      resultCount: 0,
      latencyMs: 120,
      promptTokens: 900,
      completionTokens: 200,
      status: RecommendationRunStatus.FALLBACK,
      fallbackReason: 'x'.repeat(300),
    });

    expect(prisma.aiRecommendationRun.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'u1',
        surface: 'for-you',
        mode: 'full',
        status: RecommendationRunStatus.FALLBACK,
        fallbackReason: 'x'.repeat(200),
      }),
    });
  });

  it('never throws when the log table cannot be written', async () => {
    const prisma = {
      aiRecommendationRun: { create: jest.fn().mockRejectedValue(new Error('relation does not exist')) },
    };
    const service = new RecommendationAiLogService(prisma as unknown as PrismaService);

    await expect(
      service.record({
        surface: 'after',
        mode: 'full',
        candidateCount: 3,
        resultCount: 0,
        latencyMs: 5,
        status: RecommendationRunStatus.ERROR,
      }),
    ).resolves.toBeUndefined();
  });
});
