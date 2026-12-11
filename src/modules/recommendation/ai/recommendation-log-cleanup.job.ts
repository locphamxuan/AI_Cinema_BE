import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { RecommendationAiLogService } from './recommendation-ai.log.service';

/** Cleanup tick (plan §8.1: daily). */
const CLEANUP_INTERVAL_MS = 24 * 3600 * 1000;

/**
 * Deletes AI recommendation runs older than `RECOMMENDATION_AI_LOG_RETENTION_DAYS`
 * (plan §8.1). A retention of 0 keeps everything and the tick is a no-op.
 */
@Injectable()
export class RecommendationLogCleanupJob implements OnModuleInit {
  private readonly logger = new Logger(RecommendationLogCleanupJob.name);

  constructor(
    private readonly runLog: RecommendationAiLogService,
    private readonly queue: JobQueue,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    this.queue.every('recommendation.log.cleanup', CLEANUP_INTERVAL_MS, () => this.cleanup());
  }

  async cleanup(): Promise<void> {
    const days = this.config.recommendationAi.logRetentionDays;
    const deleted = await this.runLog.cleanupOlderThan(days);
    if (deleted) this.logger.log(`Deleted ${deleted} AI recommendation runs older than ${days} days`);
  }
}
