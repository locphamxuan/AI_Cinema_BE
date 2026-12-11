import { NotFoundException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import { DeviceMonitorService } from './device-monitor.service';
import type { DeviceService } from './device.service';

describe('DeviceMonitorService (MF-4 back office)', () => {
  const prisma = {
    user: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn() },
    userDevice: { count: jest.fn() },
    streamingSession: { count: jest.fn() },
    auditLog: { groupBy: jest.fn() },
  };
  const settings = { get: jest.fn().mockResolvedValue({ playbackHeartbeatTimeoutSeconds: 90 }) };
  const devices = { overview: jest.fn() };
  const service = new DeviceMonitorService(
    prisma as unknown as PrismaService,
    settings as unknown as PlatformSettingService,
    devices as unknown as DeviceService,
  );
  const member = { id: 'u-1', fullName: 'Lan', email: 'lan@example.com' };
  const row = (entityId: string, action: string, count: number) => ({ entityId, action, _count: { _all: count } });

  beforeEach(() => jest.clearAllMocks());

  it("reads a member's devices with the device activity of the window", async () => {
    prisma.user.findFirst.mockResolvedValue(member);
    devices.overview.mockResolvedValue({
      limits: { maxRegisteredDevices: 4, maxConcurrentStreams: 2 },
      devices: [],
      activeSessions: [],
    });
    prisma.auditLog.groupBy.mockResolvedValue([row('u-1', 'DEVICE_LIMIT_REFUSED', 3)]);

    const view = await service.memberDevices('u-1');

    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: { id: 'u-1', role: UserRole.MEMBER },
      select: { id: true, fullName: true, email: true },
    });
    // No X-Device-Id: the back office never stands on one of the member's devices.
    expect(devices.overview).toHaveBeenCalledWith('u-1');
    expect(view).toEqual({
      member,
      limits: { maxRegisteredDevices: 4, maxConcurrentStreams: 2 },
      devices: [],
      activeSessions: [],
      activity: { windowDays: 30, newDevices: 0, removedDevices: 0, limitRefusals: 3, signals: ['LIMIT_REFUSALS'] },
    });
  });

  it('answers 404 for an account that is not a member', async () => {
    prisma.user.findFirst.mockResolvedValue(null);

    await expect(service.memberDevices('admin-1')).rejects.toBeInstanceOf(NotFoundException);
    expect(devices.overview).not.toHaveBeenCalled();
  });

  it('totals the platform and lists the flagged accounts, busiest first', async () => {
    prisma.userDevice.count.mockResolvedValue(12);
    prisma.user.count.mockResolvedValue(7);
    prisma.streamingSession.count.mockResolvedValue(3);
    prisma.auditLog.groupBy.mockResolvedValue([
      row('quiet', 'DEVICE_REGISTERED', 1),
      row('churn', 'DEVICE_REGISTERED', 3),
      row('busy', 'DEVICE_LIMIT_REFUSED', 6),
      row('busy', 'DEVICE_REMOVED', 3),
      row('gone', 'DEVICE_LIMIT_REFUSED', 10),
    ]);
    prisma.user.findMany.mockResolvedValue([
      { id: 'churn', fullName: 'B', email: 'b@example.com' },
      { id: 'busy', fullName: 'A', email: 'a@example.com' },
    ]);

    const overview = await service.platformOverview();

    expect(prisma.user.count).toHaveBeenCalledWith({ where: { devices: { some: {} } } });
    expect(prisma.streamingSession.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ status: 'ACTIVE' }),
    });
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['gone', 'busy', 'churn'] } } }),
    );
    expect(overview).toMatchObject({ windowDays: 30, registeredDevices: 12, membersWithDevices: 7, liveStreams: 3 });
    // 'quiet' raises no signal; 'gone' was deleted meanwhile, so it has no account to show.
    expect(overview.flaggedAccounts).toEqual([
      {
        member: { id: 'busy', fullName: 'A', email: 'a@example.com' },
        newDevices: 0,
        removedDevices: 3,
        limitRefusals: 6,
        signals: ['LIMIT_REFUSALS', 'DEVICE_CHURN'],
      },
      {
        member: { id: 'churn', fullName: 'B', email: 'b@example.com' },
        newDevices: 3,
        removedDevices: 0,
        limitRefusals: 0,
        signals: ['DEVICE_CHURN'],
      },
    ]);
  });
});
