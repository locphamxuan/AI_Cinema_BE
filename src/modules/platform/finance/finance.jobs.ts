import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { previousPeriod } from './finance-period';
import { RevenueAllocationService } from './revenue-allocation.service';

/**
 * BR-48: early each month the previous month's Monthly-plan revenue is shared once (the sweep repeats every few
 * hours and does nothing once the month has rows).
 */
@Injectable()
export class FinanceJobs implements OnModuleInit {
  constructor(
    private readonly queue: JobQueue,
    private readonly allocations: RevenueAllocationService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    this.queue.every('finance.revenue-allocation', this.config.schedules.revenueAllocationSweepMs, () =>
      this.allocateLastMonth().then(() => undefined),
    );
  }

  allocateLastMonth(now = new Date()): Promise<boolean> {
    return this.allocations.shareIfChanged(previousPeriod(now), now);
  }
}
