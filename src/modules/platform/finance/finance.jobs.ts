import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { previousPeriod } from './finance-period';
import { RevenueAllocationService } from './revenue-allocation.service';
import { SettlementService } from './settlement/settlement.service';

/**
 * BR-48: early each month the previous month's Monthly-plan revenue is shared once (the sweep repeats every few
 * hours and does nothing once the month has rows). Then the studio statements of that month are worked out again
 * while the Admin has not finalized it, and statements left unanswered for 7 days are acknowledged (clause 3.7).
 */
@Injectable()
export class FinanceJobs implements OnModuleInit {
  constructor(
    private readonly queue: JobQueue,
    private readonly allocations: RevenueAllocationService,
    private readonly settlements: SettlementService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    this.queue.every('finance.revenue-allocation', this.config.schedules.revenueAllocationSweepMs, () =>
      this.monthly().then(() => undefined),
    );
  }

  async monthly(now = new Date()): Promise<void> {
    const period = previousPeriod(now);
    await this.allocations.shareIfChanged(period, now);
    await this.settlements.recalculateIfOpen(period, now);
    await this.settlements.acknowledgeOverdue(now);
  }
}
