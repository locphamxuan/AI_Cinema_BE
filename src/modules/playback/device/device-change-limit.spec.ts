import { ForbiddenException } from '@nestjs/common';
import type { AppConfig } from 'src/config/app-config';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { RunningPlanSnapshot } from 'src/modules/episode-access/subscription/running-plan';
import type { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import type { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import type { WatchProgressService } from '../watch-progress/watch-progress.service';
import { DeviceEligibilityService } from './device-eligibility.service';

const KEY = '0f9c8e2a-2f1b-4a53-9d4f-6f0b6a1d2c33';
const ANDROID_ONLY = { playback: { allowedDevicePlatforms: ['ANDROID'] } } as AppConfig;
/** The Admin lets this plan register 2 devices and add 4 new ones in 30 days. */
const PLAN = {
  code: 'MONTHLY',
  features: { maxRegisteredDevices: 2, maxNewDevicesPer30Days: 4 },
} as unknown as RunningPlanSnapshot;

/** BR-34 (10/12/2026): device events feed the Admin's sharing signals; the plan may cap new devices per 30 days. */
describe('DeviceEligibilityService device activity', () => {
  const tx = {
    $executeRaw: jest.fn(),
    userDevice: { findUnique: jest.fn(), update: jest.fn(), count: jest.fn(), create: jest.fn() },
    auditLog: { groupBy: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn((work: (db: typeof tx) => Promise<unknown>) => work(tx)),
    streamingSession: { count: jest.fn() },
  };
  const settings = { get: jest.fn().mockResolvedValue({ playbackHeartbeatTimeoutSeconds: 90 }) };
  const audit = { record: jest.fn() };
  const service = new DeviceEligibilityService(
    prisma as unknown as PrismaService,
    settings as unknown as PlatformSettingService,
    audit as unknown as AuditLogService,
    {} as WatchProgressService,
    ANDROID_ONLY,
  );
  const added = (count: number) => [{ entityId: 'u-1', action: 'DEVICE_REGISTERED', _count: { _all: count } }];

  beforeEach(() => {
    jest.clearAllMocks();
    tx.userDevice.findUnique.mockResolvedValue(null);
    tx.userDevice.count.mockResolvedValue(1);
    tx.userDevice.create.mockResolvedValue({ id: 'dev-new', platform: 'ANDROID' });
    tx.auditLog.groupBy.mockResolvedValue([]);
  });

  it('records a new device under the member account in the registering transaction', async () => {
    await expect(service.register('u-1', { key: KEY, platform: 'ANDROID' }, PLAN)).resolves.toBe('dev-new');

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'DEVICE_REGISTERED',
        entityId: 'u-1',
        payload: { deviceId: 'dev-new', platform: 'ANDROID' },
      }),
      tx,
    );
  });

  it("lets a member replace a phone while the 30-day count is under the plan's new-device limit", async () => {
    tx.auditLog.groupBy.mockResolvedValue(added(3));

    await expect(service.register('u-1', { key: KEY, platform: 'ANDROID' }, PLAN)).resolves.toBe('dev-new');
  });

  it("refuses one more new phone once the account added the plan's new-device limit in 30 days", async () => {
    tx.auditLog.groupBy.mockResolvedValue(added(4));

    const refusal = service.register('u-1', { key: KEY, platform: 'ANDROID' }, PLAN);

    await expect(refusal).rejects.toBeInstanceOf(ForbiddenException);
    await expect(refusal).rejects.toMatchObject({
      response: {
        details: { reason: 'DEVICE_CHANGE_LIMIT_REACHED', maxNewDevicesPer30Days: 4, newDevices: 4, windowDays: 30 },
      },
    });
    expect(tx.userDevice.create).not.toHaveBeenCalled();
    // Recorded outside the refused transaction, so the attempt survives its rollback.
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'DEVICE_LIMIT_REFUSED', payload: { reason: 'DEVICE_CHANGE_LIMIT_REACHED' } }),
    );
  });

  it('sets no 30-day cap when the plan does not set one', async () => {
    const uncapped = { code: 'FREE', features: { maxRegisteredDevices: 2 } } as unknown as RunningPlanSnapshot;

    await expect(service.register('u-1', { key: KEY, platform: 'ANDROID' }, uncapped)).resolves.toBe('dev-new');
    expect(tx.auditLog.groupBy).not.toHaveBeenCalled();
  });

  it('records a refusal at the registered-device limit without reading the 30-day count', async () => {
    tx.userDevice.count.mockResolvedValue(2);

    await expect(service.register('u-1', { key: KEY, platform: 'ANDROID' }, PLAN)).rejects.toMatchObject({
      response: { details: { reason: 'DEVICE_LIMIT_REACHED' } },
    });
    expect(tx.auditLog.groupBy).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ payload: { reason: 'DEVICE_LIMIT_REACHED' } }));
  });

  it('records a refusal at the concurrent-stream limit outside the caller transaction', async () => {
    prisma.streamingSession.count.mockResolvedValue(1);
    const streamPlan = { code: 'FREE', features: { maxConcurrentStreams: 1 } } as unknown as RunningPlanSnapshot;

    await expect(service.check('u-1', streamPlan)).rejects.toBeInstanceOf(ForbiddenException);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'DEVICE_LIMIT_REFUSED', payload: { reason: 'CONCURRENT_LIMIT_REACHED' } }),
    );
  });
});
