import { NotFoundException } from '@nestjs/common';
import { StreamingEndReason, StreamingSessionStatus } from '@prisma/client';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import type { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import type { DeviceEligibilityPort } from '../playback-access/device-eligibility.port';
import type { PlaybackAccessService } from '../playback-access/playback-access.service';
import type { NotificationRealtimeGateway } from 'src/modules/platform/notification/notification-realtime.gateway';
import type { NotificationService } from 'src/modules/platform/notification/notification.service';
import { DeviceService } from './device.service';

describe('DeviceService (MF-4)', () => {
  const tx = {
    userDevice: { findFirst: jest.fn(), findMany: jest.fn(), delete: jest.fn() },
    refreshToken: { updateMany: jest.fn(), findMany: jest.fn() },
    streamingSession: { findFirst: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
  };
  const prisma = { ...tx, $transaction: jest.fn((work: (db: typeof tx) => Promise<unknown>) => work(tx)) };
  const settings = { get: jest.fn().mockResolvedValue({ playbackHeartbeatTimeoutSeconds: 90 }) };
  const access = { runningPlanOf: jest.fn(), freePlanOf: jest.fn() };
  const audit = { record: jest.fn(), recordMany: jest.fn() };
  const eligibility = { register: jest.fn() };
  const realtime = { publishDeviceSignedOut: jest.fn() };
  const notifications = { notify: jest.fn() };
  const service = new DeviceService(
    prisma as unknown as PrismaService,
    settings as unknown as PlatformSettingService,
    access as unknown as PlaybackAccessService,
    audit as unknown as AuditLogService,
    eligibility as unknown as DeviceEligibilityPort,
    realtime as unknown as NotificationRealtimeGateway,
    notifications as unknown as NotificationService,
  );

  it('registers the phone a member just signed in on against the plan it is on (Free when none runs)', async () => {
    tx.refreshToken.findMany.mockResolvedValueOnce([{ revokedAt: null, expiresAt: new Date(Date.now() + 60_000) }]);
    access.runningPlanOf.mockResolvedValueOnce(null);
    access.freePlanOf.mockResolvedValueOnce({ code: 'free', features: { maxDevices: 1 } });
    eligibility.register.mockResolvedValueOnce('d-2');
    const device = { key: '0f8fad5b-d9cb-469f-a165-70867728950e', name: 'Máy 2', platform: 'ANDROID' };
    await expect(service.registerThis('u-1', device)).resolves.toEqual({ deviceId: 'd-2' });
    expect(eligibility.register).toHaveBeenCalledWith('u-1', device, { code: 'free', features: { maxDevices: 1 } });
  });
  const live = {
    id: 's-1',
    userId: 'u-1',
    episodeId: 'e-1',
    lastPositionSeconds: 30,
    totalWatchedSeconds: 30,
  };

  beforeEach(() => jest.clearAllMocks());

  it('lists devices with the current one flagged, live streams and the limits of the running plan', async () => {
    access.runningPlanOf.mockResolvedValue({
      code: 'MONTHLY',
      features: { maxRegisteredDevices: 4, maxConcurrentStreams: 2 },
    });
    tx.userDevice.findMany.mockResolvedValue([
      { id: 'd-1', deviceKey: 'k-1', name: 'iPhone', platform: 'IOS', createdAt: new Date(), lastSeenAt: new Date() },
      { id: 'd-2', deviceKey: 'k-2', name: 'Chrome', platform: 'WEB', createdAt: new Date(), lastSeenAt: new Date() },
    ]);
    tx.streamingSession.findMany.mockResolvedValue([
      {
        id: 's-1',
        deviceId: 'd-2',
        startedAt: new Date(),
        lastHeartbeatAt: new Date(),
        lastPositionSeconds: 42,
        episode: { id: 'e-1', title: 'Tập 1', episodeNumber: 1, movie: { title: 'Vùng dịch 704' } },
      },
    ]);

    const view = await service.overview('u-1', 'k-1');

    expect(access.freePlanOf).not.toHaveBeenCalled();
    expect(view.limits).toEqual({ maxRegisteredDevices: 4, maxConcurrentStreams: 2, maxNewDevicesPer30Days: null });
    expect(view.devices.map((d) => [d.id, d.current])).toEqual([
      ['d-1', true],
      ['d-2', false],
    ]);
    expect(view.activeSessions).toEqual([
      expect.objectContaining({
        id: 's-1',
        deviceId: 'd-2',
        positionSeconds: 42,
        episode: expect.objectContaining({ movieTitle: 'Vùng dịch 704' }),
      }),
    ]);
  });

  it('falls back to the Free plan limits for a member without a running plan', async () => {
    access.runningPlanOf.mockResolvedValue(null);
    access.freePlanOf.mockResolvedValue({
      code: 'FREE',
      features: { maxRegisteredDevices: 2, maxConcurrentStreams: 1 },
    });
    tx.userDevice.findMany.mockResolvedValue([]);
    tx.streamingSession.findMany.mockResolvedValue([]);

    expect((await service.overview('u-1')).limits).toEqual({
      maxRegisteredDevices: 2,
      maxConcurrentStreams: 1,
      maxNewDevicesPer30Days: null,
    });
  });

  it('removes a device after ending what it plays as KICKED', async () => {
    tx.userDevice.findFirst.mockResolvedValue({ id: 'd-1', deviceKey: 'key-b', name: 'Pixel 8' });
    tx.streamingSession.findMany.mockResolvedValue([live]);

    await service.remove('u-1', 'd-1');

    // The removed phone is signed out: its sessions are revoked and its app is told at once.
    expect(tx.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u-1', deviceKey: 'key-b', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(realtime.publishDeviceSignedOut).toHaveBeenCalledWith('u-1', 'key-b', false);

    expect(tx.streamingSession.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['s-1'] }, status: StreamingSessionStatus.ACTIVE },
      data: { status: StreamingSessionStatus.ENDED, endReason: StreamingEndReason.KICKED, endedAt: expect.any(Date) },
    });
    expect(audit.recordMany).toHaveBeenCalledWith([expect.objectContaining({ entityId: 's-1', actorId: 'u-1' })], tx);
    expect(tx.userDevice.delete).toHaveBeenCalledWith({ where: { id: 'd-1' } });
    // Filed under the member account for the Admin's device activity; the member removed it, so no notification.
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'DEVICE_REMOVED', entityType: 'User', entityId: 'u-1', actorId: 'u-1' }),
      tx,
    );
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('removes a device for the member when an Admin does it, and tells the member', async () => {
    tx.userDevice.findFirst.mockResolvedValue({ id: 'd-1', deviceKey: 'key-b', name: 'Pixel 8' });
    tx.streamingSession.findMany.mockResolvedValue([live]);

    await service.remove('u-1', 'd-1', 'admin-1');

    expect(audit.recordMany).toHaveBeenCalledWith([expect.objectContaining({ actorId: 'admin-1' })], tx);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'DEVICE_REMOVED',
        entityId: 'u-1',
        actorId: 'admin-1',
        payload: { deviceId: 'd-1' },
      }),
      tx,
    );
    expect(notifications.notify).toHaveBeenCalledWith(
      ['u-1'],
      expect.objectContaining({
        type: 'DEVICE_REMOVED_BY_ADMIN',
        link: '/devices',
        body: expect.stringContaining('Pixel 8'),
      }),
      tx,
    );
    expect(realtime.publishDeviceSignedOut).toHaveBeenCalledWith('u-1', 'key-b', true);
  });

  it("refuses another member's device and a stream that is not the caller's live one", async () => {
    tx.userDevice.findFirst.mockResolvedValue(null);
    await expect(service.remove('u-1', 'd-9')).rejects.toThrow(NotFoundException);
    expect(tx.userDevice.delete).not.toHaveBeenCalled();

    tx.streamingSession.findFirst.mockResolvedValue(null);
    await expect(service.endSession('u-1', 's-9')).rejects.toThrow(NotFoundException);
    expect(tx.streamingSession.updateMany).not.toHaveBeenCalled();
  });

  it("ends one of the member's live streams", async () => {
    tx.streamingSession.findFirst.mockResolvedValue(live);

    await service.endSession('u-1', 's-1');

    expect(tx.streamingSession.findFirst).toHaveBeenCalledWith({
      where: { id: 's-1', userId: 'u-1', status: StreamingSessionStatus.ACTIVE },
    });
    expect(tx.streamingSession.updateMany).toHaveBeenCalled();
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it("ends a member's live stream for an Admin, who is the audit actor, and tells the member", async () => {
    tx.streamingSession.findFirst.mockResolvedValue(live);

    await service.endSession('u-1', 's-1', 'admin-1');

    expect(audit.recordMany).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          entityId: 's-1',
          actorId: 'admin-1',
          payload: expect.objectContaining({ userId: 'u-1' }),
        }),
      ],
      tx,
    );
    expect(notifications.notify).toHaveBeenCalledWith(
      ['u-1'],
      expect.objectContaining({ type: 'STREAM_ENDED_BY_ADMIN', payload: { sessionId: 's-1' } }),
      tx,
    );
  });

  it('refuses to register again a phone whose sessions were signed out by a removal', async () => {
    tx.refreshToken.findMany.mockResolvedValueOnce([
      { revokedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) },
    ]);
    eligibility.register.mockClear();
    await expect(
      service.registerThis('u-1', { key: '0f8fad5b-d9cb-469f-a165-70867728950e', platform: 'ANDROID' }),
    ).rejects.toMatchObject({ response: expect.objectContaining({ details: { reason: 'DEVICE_SIGNED_OUT' } }) });
    expect(eligibility.register).not.toHaveBeenCalled();
  });
});
