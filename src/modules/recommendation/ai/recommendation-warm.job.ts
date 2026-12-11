import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { RecommendationAiOrchestrator } from './recommendation-ai.orchestrator';
import { RecommendationAiLogService } from './recommendation-ai.log.service';
import { RecommendationService } from '../recommendation.service';

/** Warm tick and the activity window it considers (plan §8.1: every 6 hours). */
const WARM_INTERVAL_MS = 6 * 3600 * 1000;
const ACTIVE_WINDOW_MS = 30 * 24 * 3600 * 1000;
/** Members warmed per tick, most recently active first. */
const WARM_BATCH = 50;

/**
 * Pre-computes the `for-you` list of recently active members every 6 hours (plan §8.1) so
 * their first request hits the recommendation cache instead of paying recall (+ LLM re-rank)
 * on the spot. Only members the AI layer is enabled for are warmed; when the mode is off the
 * tick is a no-op. The same tick runs the log-based alerts (fallback rate / p95 latency).
 * Note the list cache is per-instance memory: with several API instances the warm tick only
 * heats the instance whose worker picks the job up.
 */
@Injectable()
export class RecommendationWarmJob implements OnModuleInit {
  private readonly logger = new Logger(RecommendationWarmJob.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly recommendations: RecommendationService,
    private readonly orchestrator: RecommendationAiOrchestrator,
    private readonly runLog: RecommendationAiLogService,
    private readonly queue: JobQueue,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    this.queue.every('recommendation.warm', WARM_INTERVAL_MS, () => this.warm());
  }

  async warm(): Promise<void> {
    if (this.config.recommendationAi.mode === 'off') return;

    const since = new Date(Date.now() - ACTIVE_WINDOW_MS);
    const active = await this.prisma.watchProgress.findMany({
      where: { updatedAt: { gte: since } },
      select: { userId: true },
      orderBy: { updatedAt: 'desc' },
      distinct: ['userId'],
      take: WARM_BATCH,
    });

    let warmed = 0;
    for (const { userId } of active) {
      if (!this.orchestrator.isEnabledFor(userId)) continue;
      try {
        await this.recommendations.forYou(userId);
        warmed += 1;
      } catch (error) {
        this.logger.warn(`Warming for-you for ${userId} failed: ${(error as Error).message}`);
      }
    }
    if (warmed) this.logger.log(`Warmed for-you cache for ${warmed} active members`);

    try {
      await this.runLog.checkAlerts();
    } catch (error) {
      this.logger.warn(`AI recommendation alert check failed: ${(error as Error).message}`);
    }
  }
}
