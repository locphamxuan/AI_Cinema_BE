import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import {
  activitySince,
  DEVICE_ACTIVITY_WINDOW_DAYS,
  deviceActivityByMember,
  deviceActivityOf,
  deviceLimitRefused,
  deviceRegistered,
  deviceRemoved,
  sharingSignals,
} from './device-activity';

describe('device activity (MF-4)', () => {
  const groupBy = jest.fn();
  const db = { auditLog: { groupBy } } as unknown as PrismaService;

  beforeEach(() => groupBy.mockReset());

  it('files every device event under the member account', () => {
    expect(deviceRegistered('u-1', { id: 'd-1', platform: 'ANDROID' })).toEqual({
      action: 'DEVICE_REGISTERED',
      entityType: 'User',
      entityId: 'u-1',
      projectId: null,
      actorId: 'u-1',
      payload: { deviceId: 'd-1', platform: 'ANDROID' },
    });
    expect(deviceRemoved('u-1', 'd-1', 'admin-1')).toMatchObject({
      action: 'DEVICE_REMOVED',
      entityId: 'u-1',
      actorId: 'admin-1',
      payload: { deviceId: 'd-1' },
    });
    expect(deviceLimitRefused('u-1', 'CONCURRENT_LIMIT_REACHED')).toMatchObject({
      action: 'DEVICE_LIMIT_REFUSED',
      entityId: 'u-1',
      payload: { reason: 'CONCURRENT_LIMIT_REACHED' },
    });
  });

  it('starts the window 30 days back', () => {
    const now = new Date('2026-12-31T00:00:00Z');
    expect(activitySince(now)).toEqual(new Date('2026-12-01T00:00:00Z'));
    expect(DEVICE_ACTIVITY_WINDOW_DAYS).toBe(30);
  });

  it('counts the window per member from one grouped query', async () => {
    groupBy.mockResolvedValue([
      { entityId: 'u-1', action: 'DEVICE_REGISTERED', _count: { _all: 3 } },
      { entityId: 'u-1', action: 'DEVICE_REMOVED', _count: { _all: 2 } },
      { entityId: 'u-2', action: 'DEVICE_LIMIT_REFUSED', _count: { _all: 4 } },
    ]);
    const since = new Date('2026-12-01T00:00:00Z');

    const byMember = await deviceActivityByMember(db, since);

    expect(groupBy).toHaveBeenCalledWith({
      by: ['entityId', 'action'],
      where: {
        entityType: 'User',
        action: { in: ['DEVICE_REGISTERED', 'DEVICE_REMOVED', 'DEVICE_LIMIT_REFUSED'] },
        createdAt: { gte: since },
      },
      _count: { _all: true },
    });
    expect(byMember.get('u-1')).toEqual({ newDevices: 3, removedDevices: 2, limitRefusals: 0 });
    expect(byMember.get('u-2')).toEqual({ newDevices: 0, removedDevices: 0, limitRefusals: 4 });
  });

  it("reads one member's activity, zero when it has none", async () => {
    groupBy.mockResolvedValue([]);

    await expect(deviceActivityOf(db, 'u-9')).resolves.toEqual({ newDevices: 0, removedDevices: 0, limitRefusals: 0 });
    expect(groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ entityType: 'User', entityId: 'u-9' }) }),
    );
  });

  it.each([
    [{ newDevices: 2, removedDevices: 2, limitRefusals: 2 }, []],
    [{ newDevices: 0, removedDevices: 0, limitRefusals: 3 }, ['LIMIT_REFUSALS']],
    [{ newDevices: 3, removedDevices: 0, limitRefusals: 0 }, ['DEVICE_CHURN']],
    [{ newDevices: 0, removedDevices: 3, limitRefusals: 5 }, ['LIMIT_REFUSALS', 'DEVICE_CHURN']],
  ])('flags %p as %p', (activity, signals) => {
    expect(sharingSignals(activity)).toEqual(signals);
  });
});
