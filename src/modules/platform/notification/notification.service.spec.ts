import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { runAsActor } from 'src/common/http/request-actor';
import { NotificationService } from './notification.service';
import { ADMIN_FOLLOWED_TYPES, NOTIFICATION_TYPE } from './notification-types';

describe('NotificationService', () => {
  const prisma = {
    notification: { createMany: jest.fn(), updateMany: jest.fn(), count: jest.fn() },
    notificationRealtimeEvent: { createMany: jest.fn(), create: jest.fn(), findMany: jest.fn(), deleteMany: jest.fn() },
    user: { findMany: jest.fn() },
    contract: { count: jest.fn() },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((work: unknown) =>
    typeof work === 'function'
      ? (work as (tx: typeof prisma) => Promise<unknown>)(prisma)
      : Promise.all(work as Promise<unknown>[]),
  );
  const service = new NotificationService(prisma as unknown as PrismaService);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.user.findMany.mockResolvedValue([]);
  });

  it('notifies every distinct recipient once and skips empty ids', async () => {
    await service.notify(['a', null, 'b', 'a', undefined], {
      type: NOTIFICATION_TYPE.MEDIA_FAILED,
      title: 'Episode 2 failed',
    });

    const [{ data }] = prisma.notification.createMany.mock.calls[0] as [{ data: { userId: string }[] }];
    expect(data.map((row) => row.userId)).toEqual(['a', 'b']);
  });

  it('fits a title made from a long movie title into its column and drops a link too long to keep', async () => {
    await service.notify(['a'], {
      type: NOTIFICATION_TYPE.MEDIA_READY,
      title: `Tập 1 của phim "${'x'.repeat(255)}" đã sẵn sàng`,
      link: `/projects/${'y'.repeat(600)}`,
    });
    const [{ data }] = prisma.notification.createMany.mock.calls[0] as [{ data: { title: string; link?: string }[] }];
    expect(data[0].title).toHaveLength(255);
    expect(data[0].title.endsWith('…')).toBe(true);
    expect(data[0].link).toBeUndefined();
  });

  it('writes nothing without a recipient', async () => {
    await service.notify([null], { type: NOTIFICATION_TYPE.MEDIA_READY, title: 'x' });
    expect(prisma.notification.createMany).not.toHaveBeenCalled();
  });

  it('writes inside the given transaction', async () => {
    const tx = {
      notification: { createMany: jest.fn() },
      notificationRealtimeEvent: { createMany: jest.fn() },
      user: { findMany: jest.fn().mockResolvedValue([]) },
    };
    await service.notify(['a'], { type: NOTIFICATION_TYPE.MEDIA_READY, title: 'x' }, tx as never);
    expect(tx.notification.createMany).toHaveBeenCalled();
    expect(tx.notificationRealtimeEvent.createMany).toHaveBeenCalledWith({ data: [{ userId: 'a' }] });
    expect(prisma.notification.createMany).not.toHaveBeenCalled();
  });

  it('marks only the caller notification as read', async () => {
    prisma.notification.updateMany.mockResolvedValue({ count: 1 });
    await service.markRead('user-1', 'n1');
    expect(prisma.notification.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'n1', userId: 'user-1', readAt: null } }),
    );
    expect(prisma.notificationRealtimeEvent.create).toHaveBeenCalledWith({ data: { userId: 'user-1' } });
  });

  it('answers 404 for a notification of someone else', async () => {
    prisma.notification.updateMany.mockResolvedValue({ count: 0 });
    prisma.notification.count.mockResolvedValue(0);
    await expect(service.markRead('user-1', 'n2')).rejects.toThrow(NotFoundException);
    expect(prisma.notificationRealtimeEvent.create).not.toHaveBeenCalled();
  });

  it('publishes a realtime invalidation only when mark-all-read changes rows', async () => {
    prisma.notification.updateMany.mockResolvedValue({ count: 2 });
    await expect(service.markAllRead('user-1')).resolves.toEqual({ updated: 2 });
    expect(prisma.notificationRealtimeEvent.create).toHaveBeenCalledWith({ data: { userId: 'user-1' } });

    prisma.notificationRealtimeEvent.create.mockClear();
    prisma.notification.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.markAllRead('user-1')).resolves.toEqual({ updated: 0 });
    expect(prisma.notificationRealtimeEvent.create).not.toHaveBeenCalled();
  });

  it('lists the active admins', async () => {
    prisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }]);
    await expect(service.adminIds()).resolves.toEqual(['admin-1']);
  });

  it('copies the followed project notifications to the Admins except the one who acted', async () => {
    prisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }, { id: 'admin-2' }]);
    await runAsActor('admin-1', () =>
      service.notify(['rev'], { type: NOTIFICATION_TYPE.EPISODE_PUBLISHED, title: 'Đã phát tập 1' }),
    );
    const [{ data }] = prisma.notification.createMany.mock.calls[0] as [{ data: { userId: string }[] }];
    expect(data.map((row) => row.userId)).toEqual(['rev', 'admin-2']);
  });

  it('reaches the Admins even with no other recipient, and leaves other notifications alone', async () => {
    prisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }]);
    await service.notify([], { type: NOTIFICATION_TYPE.EPISODE_OVERDUE, title: 'Tập trễ hạn' });
    await service.notify(['m1'], { type: NOTIFICATION_TYPE.COIN_SPENT, title: 'Trừ Xu' });
    const calls = prisma.notification.createMany.mock.calls as [{ data: { userId: string }[] }][];
    expect(calls[0][0].data.map((row) => row.userId)).toEqual(['admin-1']);
    expect(calls[1][0].data.map((row) => row.userId)).toEqual(['m1']);
  });

  it('tells the Admins when a project is stopped, as when one is cancelled (BR-102)', async () => {
    prisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }]);
    await service.notify(['manager', 'studio-1'], {
      type: NOTIFICATION_TYPE.PROJECT_STOPPED,
      title: 'Dự án đã bị dừng',
    });
    const [{ data }] = prisma.notification.createMany.mock.calls[0] as [{ data: { userId: string }[] }];
    expect(data.map((row) => row.userId)).toEqual(['manager', 'studio-1', 'admin-1']);
  });

  it('copies only project events to the Admins, never Member or support notifications', () => {
    const memberOrDesk = [
      NOTIFICATION_TYPE.ROOM_INVITE,
      NOTIFICATION_TYPE.COIN_SPENT,
      NOTIFICATION_TYPE.SUB_RENEWED,
      NOTIFICATION_TYPE.REWARD_SPIN_WON,
      NOTIFICATION_TYPE.SUPPORT_AGENT_REPLIED,
      NOTIFICATION_TYPE.SUPPORT_CASE_ESCALATED,
    ];
    for (const type of memberOrDesk) expect(ADMIN_FOLLOWED_TYPES.has(type)).toBe(false);
  });

  describe('projectStudioAccountIds', () => {
    it('tells the studio nothing about a project before a contract was sent to it', async () => {
      prisma.contract.count.mockResolvedValue(0);
      await expect(service.projectStudioAccountIds('p1', 's1')).resolves.toEqual([]);
      expect(prisma.user.findMany).not.toHaveBeenCalled();
    });

    it("returns the studio's accounts once a contract was sent", async () => {
      prisma.contract.count.mockResolvedValue(1);
      prisma.user.findMany.mockResolvedValue([{ id: 'st1' }]);
      await expect(service.projectStudioAccountIds('p1', 's1')).resolves.toEqual(['st1']);
      expect(prisma.contract.count).toHaveBeenCalledWith({ where: { projectId: 'p1', studioId: 's1' } });
    });

    it('returns no one without a studio', async () => {
      await expect(service.projectStudioAccountIds('p1', null)).resolves.toEqual([]);
    });
  });
});
