import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { enqueueTasteRefresh, TASTE_PROFILE_JOB, TasteProfileService } from './taste-profile.service';

/** How often the sweep refreshes members active in the last 30 days (plan §8.1). */
const SWEEP_MS = 6 * 3600 * 1000;
const ACTIVE_WINDOW_MS = 30 * 24 * 3600 * 1000;
const SWEEP_BATCH = 50;

interface TasteRefreshJobData {
  userId: string;
}

/**
 * Background taste-profile refreshes (plan §8.1): one debounced job per member (a stable job
 * id collapses bursts of like/save/declare triggers into one run) plus a 6-hour sweep over
 * members active in the last 30 days. Refreshes only combine stored movie vectors, so a
 * provider outage never breaks them — the sweep simply retries on its next tick.
 */
@Injectable()
export class TasteProfileJob implements OnModuleInit {
  private readonly logger = new Logger(TasteProfileJob.name);
  private readonly running = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly profiles: TasteProfileService,
    private readonly queue: JobQueue,
  ) {}

  onModuleInit(): void {
    this.queue.register<TasteRefreshJobData>(TASTE_PROFILE_JOB, ({ userId }) => this.refreshOne(userId), {
      attempts: 3,
      backoffMs: 10_000,
      onFailed: ({ userId }, error) => {
        this.logger.warn(`Taste refresh for ${userId} failed for good: ${error.message}`);
        return Promise.resolve();
      },
    });
    this.queue.every('recommendation.taste.sweep', SWEEP_MS, () => this.sweep());
  }

  /** Queue one member's refresh; false when the queue refused it (sweep will retry). */
  async enqueue(userId: string): Promise<boolean> {
    return enqueueTasteRefresh(this.queue, userId, this.logger);
  }

  private async refreshOne(userId: string): Promise<void> {
    if (this.running.has(userId)) return;
    this.running.add(userId);
    try {
      await this.profiles.refresh(userId);
    } finally {
      this.running.delete(userId);
    }
  }

  private async sweep(): Promise<void> {
    const since = new Date(Date.now() - ACTIVE_WINDOW_MS);
    const active = await this.prisma.watchProgress.findMany({
      where: { updatedAt: { gte: since } },
      select: { userId: true },
      orderBy: { updatedAt: 'desc' },
      distinct: ['userId'],
      take: SWEEP_BATCH,
    });
    for (const { userId } of active) {
      try {
        await this.refreshOne(userId);
      } catch (error) {
        this.logger.warn(`Taste sweep refresh for ${userId} failed: ${(error as Error).message}`);
      }
    }
  }
}
