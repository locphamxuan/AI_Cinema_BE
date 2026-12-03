import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import type { PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import type { NotificationService } from 'src/modules/platform/notification/notification.service';
import type { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { afterRemoval, audienceOf, tellBack, tellUnderMaintenance } from './audience-notice';

const EPISODE = { id: 'e2', movieId: 'm1', episodeNumber: 2, movie: { title: 'Nexus' } };

function setup() {
  const tx = {
    watchProgress: { findMany: jest.fn().mockResolvedValue([{ userId: 'u1' }]) },
    episodeAccess: { findMany: jest.fn().mockResolvedValue([{ userId: 'u2' }]) },
    movieLike: { findMany: jest.fn().mockResolvedValue([{ userId: 'u1' }]) },
    savedMovie: { findMany: jest.fn().mockResolvedValue([{ userId: 'u3' }]) },
    user: { findMany: jest.fn().mockResolvedValue([{ id: 'a' }, { id: 'b' }]) },
    episode: { count: jest.fn() },
    movieProject: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const notifications = { notify: jest.fn() };
  const auditLog = { record: jest.fn() };
  const deps = {
    notifications: notifications as unknown as NotificationService,
    auditLog: auditLog as unknown as AuditLogService,
  };
  return { tx, notifications, auditLog, deps, db: tx as unknown as PrismaTx };
}

describe('audience notices (owner, 2026-12-01)', () => {
  it('counts each member who watched, bought, liked or saved the film once', async () => {
    const { db } = setup();
    await expect(audienceOf(db, 'm1')).resolves.toEqual(['u1', 'u2', 'u3']);
  });

  it('tells the audience an episode is being fixed and when it is back', async () => {
    const { db, notifications, deps } = setup();
    await tellUnderMaintenance(db, deps.notifications, EPISODE);
    await tellBack(db, deps.notifications, EPISODE);
    const types = notifications.notify.mock.calls.map((call: unknown[]) => (call[1] as { type: string }).type);
    expect(types).toEqual([NOTIFICATION_TYPE.EPISODE_UNDER_MAINTENANCE, NOTIFICATION_TYPE.EPISODE_BACK]);
    expect(notifications.notify).toHaveBeenNthCalledWith(1, ['u1', 'u2', 'u3'], expect.anything(), db);
  });

  it('tells the audience about one episode while the film keeps others, and keeps the project', async () => {
    const { tx, db, notifications, deps } = setup();
    tx.episode.count.mockResolvedValueOnce(3).mockResolvedValueOnce(4);
    await afterRemoval(db, deps, EPISODE, 'cm');
    expect(notifications.notify).toHaveBeenCalledWith(
      ['u1', 'u2', 'u3'],
      expect.objectContaining({ type: NOTIFICATION_TYPE.EPISODE_REMOVED, link: '/movie/m1' }),
      db,
    );
    expect(tx.movieProject.updateMany).not.toHaveBeenCalled();
  });

  it('tells every member the film is gone and marks the project REMOVED once nothing is left', async () => {
    const { tx, db, notifications, auditLog, deps } = setup();
    tx.episode.count.mockResolvedValue(0);
    await afterRemoval(db, deps, EPISODE, 'cm');
    expect(notifications.notify).toHaveBeenCalledWith(
      ['a', 'b'],
      expect.objectContaining({
        type: NOTIFICATION_TYPE.MOVIE_REMOVED,
        title: 'Phim "Nexus" đã được gỡ khỏi nền tảng',
      }),
      db,
    );
    expect(tx.movieProject.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'REMOVED' } }));
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: CONTENT_EVENT.PROJECT_REMOVED }),
      db,
    );
  });

  it('notifies everyone but keeps the project open while episodes are still in production', async () => {
    const { tx, db, notifications, deps } = setup();
    tx.episode.count.mockResolvedValueOnce(0).mockResolvedValueOnce(2);
    await afterRemoval(db, deps, EPISODE, 'cm');
    expect(notifications.notify).toHaveBeenCalledWith(['a', 'b'], expect.anything(), db);
    expect(tx.movieProject.updateMany).not.toHaveBeenCalled();
  });
});
