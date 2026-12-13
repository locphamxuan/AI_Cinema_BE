import { OverdueEpisodesJob } from './overdue-episodes.job';

const EPISODE = {
  id: 'e1',
  movieId: 'p1',
  episodeNumber: 3,
  dueDate: new Date('2026-11-01T00:00:00Z'),
  movie: { title: 'Phim A', project: { managerId: 'rev', studioId: 's1' } },
};

function setup(alreadyFlagged = 0) {
  const prisma = {
    episode: { findMany: jest.fn().mockResolvedValue([EPISODE]) },
    notification: { count: jest.fn().mockResolvedValue(alreadyFlagged) },
  };
  const notifications = {
    notify: jest.fn(),
    projectStudioAccountIds: jest.fn().mockResolvedValue(['st1']),
    adminIds: jest.fn().mockResolvedValue(['admin']),
  };
  const job = new OverdueEpisodesJob(prisma as never, {} as never, notifications as never, {} as never);
  return { job, notifications };
}

describe('OverdueEpisodesJob (BR-38, audit 2026-11-12)', () => {
  it('flags a late episode to its studio, its Content Manager and the Admins', async () => {
    const { job, notifications } = setup();
    await expect(job.sweep(new Date('2026-11-12T03:00:00Z'))).resolves.toBe(1);
    expect(notifications.notify).toHaveBeenCalledWith(
      ['st1', 'rev', 'admin'],
      expect.objectContaining({ payload: { projectId: 'p1', episodeId: 'e1' } }),
    );
  });

  it('flags an episode only once', async () => {
    const { job, notifications } = setup(1);
    await expect(job.sweep(new Date('2026-11-12T03:00:00Z'))).resolves.toBe(0);
    expect(notifications.notify).not.toHaveBeenCalled();
  });
});

describe('OverdueEpisodesJob.remindDueSoon (13/12/2026)', () => {
  const NOW = new Date('2026-12-13T03:00:00Z');
  const DUE = { ...EPISODE, dueDate: new Date('2026-12-15T00:00:00Z') };

  function soon(already = 0) {
    const prisma = {
      episode: { findMany: jest.fn().mockResolvedValue([DUE]) },
      notification: { count: jest.fn().mockResolvedValue(already) },
    };
    const notifications = { notify: jest.fn(), projectStudioAccountIds: jest.fn().mockResolvedValue(['st1']) };
    const job = new OverdueEpisodesJob(prisma as never, {} as never, notifications as never, {} as never);
    return { job, prisma, notifications };
  }

  it('looks at undelivered episodes due from today up to two days ahead', async () => {
    const { job, prisma } = soon();
    await job.remindDueSoon(NOW);
    expect(prisma.episode.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'AWAITING_MEDIA',
          dueDate: { gte: new Date('2026-12-13T00:00:00Z'), lte: new Date('2026-12-15T00:00:00Z') },
        }),
      }),
    );
  });

  it('tells the studio and the Content Manager, not the Admins, with the due date', async () => {
    const { job, notifications } = soon();
    await expect(job.remindDueSoon(NOW)).resolves.toBe(1);
    expect(notifications.notify).toHaveBeenCalledWith(['st1', 'rev'], {
      type: 'EPISODE_DUE_SOON',
      title: 'Tập 3 của phim "Phim A" sắp đến hạn giao',
      body: 'Hạn giao tập này là ngày 15/12/2026 và tập vẫn chưa được giao.',
      link: '/projects/p1/episodes/e1',
      payload: { projectId: 'p1', episodeId: 'e1', dueDate: '2026-12-15' },
    });
  });

  it('announces a due date only once', async () => {
    const { job, notifications } = soon(1);
    await expect(job.remindDueSoon(NOW)).resolves.toBe(0);
    expect(notifications.notify).not.toHaveBeenCalled();
  });
});
