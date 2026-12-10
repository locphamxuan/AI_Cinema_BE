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

  it('summarises fallback rate, p95 latency and token usage over the window', async () => {
    const prisma = {
      aiRecommendationRun: {
        groupBy: jest.fn().mockResolvedValue([
          { status: RecommendationRunStatus.OK, _count: { _all: 18 } },
          { status: RecommendationRunStatus.FALLBACK, _count: { _all: 2 } },
        ]),
        aggregate: jest.fn().mockResolvedValue({
          _avg: { latencyMs: 800 },
          _sum: { promptTokens: 10000, completionTokens: 2000 },
        }),
        findMany: jest.fn().mockResolvedValue(Array.from({ length: 20 }, (_, i) => ({ latencyMs: (i + 1) * 100 }))),
      },
    };
    const service = new RecommendationAiLogService(prisma as unknown as PrismaService);

    const summary = await service.summary(24, new Date('2026-12-11T00:00:00Z'));

    expect(summary).toMatchObject({
      totalRuns: 20,
      okRuns: 18,
      fallbackRuns: 2,
      errorRuns: 0,
      avgLatencyMs: 800,
      p95LatencyMs: 1900,
      promptTokens: 10000,
      completionTokens: 2000,
    });
    expect(summary.fallbackRate).toBeCloseTo(0.1);
    expect(summary.alerts).toHaveLength(1);
    expect(summary.alerts[0]).toContain('fallback rate');
  });

  it('alerts on p95 latency above 2000ms', async () => {
    const prisma = {
      aiRecommendationRun: {
        groupBy: jest.fn().mockResolvedValue([{ status: RecommendationRunStatus.OK, _count: { _all: 5 } }]),
        aggregate: jest
          .fn()
          .mockResolvedValue({ _avg: { latencyMs: 2600 }, _sum: { promptTokens: null, completionTokens: null } }),
        findMany: jest.fn().mockResolvedValue([{ latencyMs: 2600 }]),
      },
    };
    const service = new RecommendationAiLogService(prisma as unknown as PrismaService);

    const summary = await service.summary(24, new Date('2026-12-11T00:00:00Z'));

    expect(summary.p95LatencyMs).toBe(2600);
    expect(summary.alerts[0]).toContain('p95 latency 2600ms');
    expect(summary.promptTokens).toBe(0);
  });

  it('lists recent runs newest first with the requested limit', async () => {
    const prisma = { aiRecommendationRun: { findMany: jest.fn().mockResolvedValue([{ id: 'r1' }]) } };
    const service = new RecommendationAiLogService(prisma as unknown as PrismaService);

    await expect(service.listRecent(10)).resolves.toEqual([{ id: 'r1' }]);
    expect(prisma.aiRecommendationRun.findMany).toHaveBeenCalledWith({ orderBy: { createdAt: 'desc' }, take: 10 });
  });

  it('cleanup deletes runs older than the retention window and respects 0 = keep everything', async () => {
    const prisma = {
      aiRecommendationRun: { deleteMany: jest.fn().mockResolvedValue({ count: 7 }) },
    };
    const service = new RecommendationAiLogService(prisma as unknown as PrismaService);
    const now = new Date('2026-12-11T00:00:00Z');

    await expect(service.cleanupOlderThan(90, now)).resolves.toBe(7);
    expect(prisma.aiRecommendationRun.deleteMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: new Date(now.getTime() - 90 * 24 * 3600 * 1000) } },
    });

    await expect(service.cleanupOlderThan(0, now)).resolves.toBe(0);
    expect(prisma.aiRecommendationRun.deleteMany).toHaveBeenCalledTimes(1);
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
