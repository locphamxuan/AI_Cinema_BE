import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { TasteProfileJob } from './taste-profile.job';
import { TASTE_PROFILE_JOB, type TasteProfileService } from './taste-profile.service';

type SweepHandler = () => Promise<void>;

function buildJob() {
  const db = { watchProgress: { findMany: jest.fn() } };
  const service = { refresh: jest.fn().mockResolvedValue(null) };
  const queue = {
    register: jest.fn(),
    every: jest.fn(),
    add: jest.fn().mockResolvedValue(undefined),
  };
  const job = new TasteProfileJob(
    db as unknown as PrismaService,
    service as unknown as TasteProfileService,
    queue as unknown as JobQueue,
  );
  return { db, service, queue, job };
}

describe('TasteProfileJob', () => {
  it('registers the refresh job with retries and the 6-hour sweep', () => {
    const { queue, job } = buildJob();

    job.onModuleInit();

    expect(queue.register).toHaveBeenCalledWith(
      TASTE_PROFILE_JOB,
      expect.any(Function),
      expect.objectContaining({ attempts: 3 }),
    );
    expect(queue.every).toHaveBeenCalledWith('recommendation.taste.sweep', 6 * 3600 * 1000, expect.any(Function));
  });

  it('sweep refreshes members active in the last 30 days and continues past a failure', async () => {
    const { db, service, queue, job } = buildJob();
    job.onModuleInit();
    const sweep = (queue.every.mock.calls as unknown[][])[0][2] as SweepHandler;
    db.watchProgress.findMany.mockResolvedValue([{ userId: 'u1' }, { userId: 'u2' }]);
    service.refresh.mockRejectedValueOnce(new Error('db hiccup')).mockResolvedValue(null);

    await sweep();

    expect(db.watchProgress.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { updatedAt: { gte: expect.any(Date) } },
        distinct: ['userId'],
      }),
    );
    expect(service.refresh).toHaveBeenCalledWith('u1');
    expect(service.refresh).toHaveBeenCalledWith('u2');
  });

  it('enqueue reports false when the queue refuses the job', async () => {
    const { queue, job } = buildJob();
    queue.add.mockRejectedValue(new Error('redis down'));

    await expect(job.enqueue('u1')).resolves.toBe(false);
  });
});
