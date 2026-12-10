import { Injectable, Logger } from '@nestjs/common';
import { RecommendationRunStatus, type AiRecommendationRun } from '@prisma/client';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';

export interface AiRecommendationRunRecord {
  userId?: string | null;
  surface: string;
  mode: string;
  model?: string | null;
  candidateCount: number;
  resultCount: number;
  latencyMs: number;
  promptTokens?: number | null;
  completionTokens?: number | null;
  status: RecommendationRunStatus;
  fallbackReason?: string | null;
}

/**
 * Writes the observability row of one AI run (plan §4.3). Metadata only — never prompts,
 * responses or personal data. Recording must never break a recommendation: any failure
 * (including the table not existing yet) is logged and swallowed.
 */
@Injectable()
export class RecommendationAiLogService {
  private readonly logger = new Logger(RecommendationAiLogService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(input: AiRecommendationRunRecord): Promise<void> {
    try {
      await this.prisma.aiRecommendationRun.create({
        data: {
          userId: input.userId ?? null,
          surface: input.surface,
          mode: input.mode,
          model: input.model ?? null,
          candidateCount: input.candidateCount,
          resultCount: input.resultCount,
          latencyMs: input.latencyMs,
          promptTokens: input.promptTokens ?? null,
          completionTokens: input.completionTokens ?? null,
          status: input.status,
          fallbackReason: input.fallbackReason?.slice(0, 200) ?? null,
        },
      });
    } catch (error) {
      this.logger.warn(`Could not record AI recommendation run: ${(error as Error).message}`);
    }
  }

  /** Most recent runs, newest first (admin runs endpoint). */
  async listRecent(limit = 50): Promise<AiRecommendationRun[]> {
    return this.prisma.aiRecommendationRun.findMany({ orderBy: { createdAt: 'desc' }, take: limit });
  }

  /** Aggregated run metrics over a trailing window, with alert messages when thresholds pass. */
  async summary(windowHours = 24, now = new Date()): Promise<AiRecommendationRunSummary> {
    const since = new Date(now.getTime() - windowHours * 3600 * 1000);
    const where = { createdAt: { gte: since } };
    const [grouped, aggregate, latencyRows] = await Promise.all([
      this.prisma.aiRecommendationRun.groupBy({ by: ['status'], where, _count: { _all: true } }),
      this.prisma.aiRecommendationRun.aggregate({
        where,
        _avg: { latencyMs: true },
        _sum: { promptTokens: true, completionTokens: true },
      }),
      this.prisma.aiRecommendationRun.findMany({
        where,
        select: { latencyMs: true },
        orderBy: { latencyMs: 'asc' },
      }),
    ]);

    const counts = new Map(grouped.map((row) => [row.status, row._count._all]));
    const okRuns = counts.get(RecommendationRunStatus.OK) ?? 0;
    const fallbackRuns = counts.get(RecommendationRunStatus.FALLBACK) ?? 0;
    const errorRuns = counts.get(RecommendationRunStatus.ERROR) ?? 0;
    const totalRuns = okRuns + fallbackRuns + errorRuns;
    const fallbackRate = totalRuns ? (fallbackRuns + errorRuns) / totalRuns : 0;
    const p95LatencyMs = latencyRows.length
      ? latencyRows[Math.min(latencyRows.length - 1, Math.ceil(0.95 * latencyRows.length) - 1)].latencyMs
      : null;

    const alerts: string[] = [];
    if (totalRuns >= 20 && fallbackRate > 0.05) {
      alerts.push(
        `AI recommendation fallback rate ${(fallbackRate * 100).toFixed(1)}% exceeds 5% in last ${windowHours}h (${fallbackRuns + errorRuns}/${totalRuns} runs)`,
      );
    }
    if (p95LatencyMs != null && p95LatencyMs > 2000) {
      alerts.push(`AI recommendation p95 latency ${p95LatencyMs}ms exceeds 2000ms in last ${windowHours}h`);
    }

    return {
      windowHours,
      totalRuns,
      okRuns,
      fallbackRuns,
      errorRuns,
      fallbackRate,
      avgLatencyMs: aggregate._avg.latencyMs,
      p95LatencyMs,
      promptTokens: aggregate._sum.promptTokens ?? 0,
      completionTokens: aggregate._sum.completionTokens ?? 0,
      alerts,
    };
  }

  /** Log-based alerting: warns for every threshold the summary reports (called by the warm sweep). */
  async checkAlerts(windowHours = 24): Promise<string[]> {
    const { alerts } = await this.summary(windowHours);
    for (const alert of alerts) this.logger.warn(alert);
    return alerts;
  }

  /** Deletes runs older than the retention window; 0 days means keep everything. */
  async cleanupOlderThan(retentionDays: number, now = new Date()): Promise<number> {
    if (retentionDays <= 0) return 0;
    const cutoff = new Date(now.getTime() - retentionDays * 24 * 3600 * 1000);
    const { count } = await this.prisma.aiRecommendationRun.deleteMany({ where: { createdAt: { lt: cutoff } } });
    return count;
  }
}

export interface AiRecommendationRunSummary {
  windowHours: number;
  totalRuns: number;
  okRuns: number;
  fallbackRuns: number;
  errorRuns: number;
  fallbackRate: number;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  promptTokens: number;
  completionTokens: number;
  alerts: string[];
}
