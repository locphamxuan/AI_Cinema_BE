import { FinanceJobs } from './finance.jobs';

function setup() {
  const order: string[] = [];
  const queue = { every: jest.fn<void, [string, number, () => Promise<void>]>() };
  const allocations = { shareIfChanged: jest.fn(() => order.push('share')) };
  const settlements = {
    recalculateIfOpen: jest.fn(() => order.push('recalculate')),
    acknowledgeOverdue: jest.fn(() => order.push('acknowledge')),
  };
  const config = { schedules: { revenueAllocationSweepMs: 60_000 } };
  const jobs = new FinanceJobs(queue as never, allocations as never, settlements as never, config as never);
  return { order, queue, allocations, settlements, jobs };
}

describe('FinanceJobs', () => {
  it('shares last month, then works out its statements, then acknowledges the overdue ones', async () => {
    const { jobs, order, allocations, settlements } = setup();
    const now = new Date('2026-12-01T03:00:00.000Z');

    await jobs.monthly(now);

    expect(order).toEqual(['share', 'recalculate', 'acknowledge']);
    expect(allocations.shareIfChanged).toHaveBeenCalledWith('2026-11', now);
    expect(settlements.recalculateIfOpen).toHaveBeenCalledWith('2026-11', now);
    expect(settlements.acknowledgeOverdue).toHaveBeenCalledWith(now);
  });

  it('runs on the revenue sweep schedule', async () => {
    const { jobs, queue, order } = setup();
    jobs.onModuleInit();
    expect(queue.every).toHaveBeenCalledWith('finance.revenue-allocation', 60_000, expect.any(Function));
    await queue.every.mock.calls[0][2]();
    expect(order).toEqual(['share', 'recalculate', 'acknowledge']);
  });
});
