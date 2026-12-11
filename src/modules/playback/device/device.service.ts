import { Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { StreamingEndReason, StreamingSessionStatus, type StreamingSession } from '@prisma/client';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { NotificationRealtimeGateway } from 'src/modules/platform/notification/notification-realtime.gateway';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import { playingStreamsWhere } from '../playback-access/playing-streams';
import { DeviceEligibilityPort, deviceLimitsOf, type DeviceIdentity } from '../playback-access/device-eligibility.port';
import { PlaybackAccessService } from '../playback-access/playback-access.service';
import { sessionEnded } from '../streaming-session/playback-events';
import { deviceRemoved } from './device-activity';

const LIVE_SESSION_VIEW = {
  id: true,
  deviceId: true,
  startedAt: true,
  lastHeartbeatAt: true,
  lastPositionSeconds: true,
  durationSeconds: true,
  episode: { select: { id: true, title: true, episodeNumber: true, movie: { select: { title: true } } } },
} as const;

/**
 * MF-4 for the member managing their own devices: the registered devices and live streams
 * next to the limits of the plan they are on, removing a device and ending a stream elsewhere
 * to free a slot (BR-34). Ending a stream marks it KICKED; its player sees SESSION_NOT_ACTIVE
 * on the next heartbeat.
 */
@Injectable()
export class DeviceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: PlatformSettingService,
    private readonly access: PlaybackAccessService,
    private readonly audit: AuditLogService,
    private readonly eligibility: DeviceEligibilityPort,
    private readonly realtime: NotificationRealtimeGateway,
    private readonly notifications: NotificationService,
  ) {}

  /**
   * Registers the install a member just signed in on (BR-34), so every phone of the account shows in the device list
   * from the start, not only after its first play. Over the plan's limit it is refused with DEVICE_LIMIT_REACHED.
   */
  async registerThis(userId: string, device: DeviceIdentity | undefined) {
    if (device?.key && (await this.signedOut(userId, device.key))) {
      throw new UnauthorizedException({
        message: 'This device was removed from the account; sign in again',
        details: { reason: 'DEVICE_SIGNED_OUT' },
      });
    }
    const memberPlan = (await this.access.runningPlanOf(userId)) ?? (await this.access.freePlanOf());
    const deviceId = await this.eligibility.register(userId, device, memberPlan);
    return { deviceId };
  }

  /** `deviceKey` is the caller's X-Device-Id, so the list can say which device is this one. */
  async overview(userId: string, deviceKey?: string) {
    const memberPlan = (await this.access.runningPlanOf(userId)) ?? (await this.access.freePlanOf());
    const { playbackHeartbeatTimeoutSeconds } = await this.settings.get();
    const [devices, sessions] = await Promise.all([
      this.prisma.userDevice.findMany({ where: { userId }, orderBy: { lastSeenAt: 'desc' } }),
      this.prisma.streamingSession.findMany({
        where: playingStreamsWhere(userId, playbackHeartbeatTimeoutSeconds),
        orderBy: { startedAt: 'desc' },
        select: LIVE_SESSION_VIEW,
      }),
    ]);
    return {
      limits: deviceLimitsOf(memberPlan),
      devices: devices.map((d) => ({
        id: d.id,
        name: d.name,
        platform: d.platform,
        createdAt: d.createdAt,
        lastSeenAt: d.lastSeenAt,
        current: Boolean(deviceKey) && d.deviceKey === deviceKey,
      })),
      activeSessions: sessions.map((s) => ({
        id: s.id,
        deviceId: s.deviceId,
        startedAt: s.startedAt,
        lastHeartbeatAt: s.lastHeartbeatAt,
        positionSeconds: s.lastPositionSeconds,
        durationSeconds: s.durationSeconds,
        episode: {
          id: s.episode.id,
          title: s.episode.title,
          episodeNumber: s.episode.episodeNumber,
          movieTitle: s.episode.movie.title,
        },
      })),
    };
  }

  /**
   * Removes a device: ends what it plays, signs its sessions out (the refresh tokens opened on that install) and tells
   * the app on it to sign out now, so the removed phone cannot keep using the account (MF-4). `actorId` is the Admin
   * when one removes it for the member, who is then told so by an in-app notification.
   */
  async remove(userId: string, deviceId: string, actorId: string = userId): Promise<void> {
    const byAdmin = actorId !== userId;
    const deviceKey = await this.prisma.$transaction(async (tx) => {
      const device = await tx.userDevice.findFirst({
        where: { id: deviceId, userId },
        select: { id: true, deviceKey: true, name: true },
      });
      if (!device) throw new NotFoundException('Device not found');
      const live = await tx.streamingSession.findMany({
        where: { deviceId, status: StreamingSessionStatus.ACTIVE },
      });
      await this.kick(live, tx, actorId);
      await tx.userDevice.delete({ where: { id: deviceId } });
      await tx.refreshToken.updateMany({
        where: { userId, deviceKey: device.deviceKey, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.audit.record(deviceRemoved(userId, deviceId, actorId), tx);
      if (byAdmin) {
        await this.notifications.notify(
          [userId],
          {
            type: NOTIFICATION_TYPE.DEVICE_REMOVED_BY_ADMIN,
            title: 'Quản trị viên đã gỡ một thiết bị',
            body: `Thiết bị "${device.name}" đã bị gỡ khỏi tài khoản và đăng xuất. Liên hệ hỗ trợ nếu bạn cần trợ giúp.`,
            link: '/devices',
            payload: { deviceId },
          },
          tx,
        );
      }
      return device.deviceKey;
    });
    this.realtime.publishDeviceSignedOut(userId, deviceKey, byAdmin);
  }

  /** Whether every session ever opened on this install has been signed out (the device was removed or logged out). */
  private async signedOut(userId: string, deviceKey: string): Promise<boolean> {
    const sessions = await this.prisma.refreshToken.findMany({
      where: { userId, deviceKey },
      select: { revokedAt: true, expiresAt: true },
      orderBy: { createdAt: 'desc' },
      take: 1,
    });
    return sessions.length > 0 && sessions[0].revokedAt !== null && sessions[0].expiresAt > new Date();
  }

  /**
   * Ends one of the member's live streams so another device can play (MF-4 §4.4.2): the member's own choice, or an
   * Admin's (`actorId`), who then tells the member by an in-app notification.
   */
  async endSession(userId: string, sessionId: string, actorId: string = userId): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const session = await tx.streamingSession.findFirst({
        where: { id: sessionId, userId, status: StreamingSessionStatus.ACTIVE },
      });
      if (!session) throw new NotFoundException('Streaming session not found');
      await this.kick([session], tx, actorId);
      if (actorId === userId) return;
      await this.notifications.notify(
        [userId],
        {
          type: NOTIFICATION_TYPE.STREAM_ENDED_BY_ADMIN,
          title: 'Quản trị viên đã dừng một phiên xem',
          body: 'Một phiên xem phim trên tài khoản của bạn đã bị dừng. Liên hệ hỗ trợ nếu bạn cần trợ giúp.',
          link: '/devices',
          payload: { sessionId },
        },
        tx,
      );
    });
  }

  private async kick(sessions: StreamingSession[], tx: PrismaTx, actorId: string) {
    if (!sessions.length) return;
    await tx.streamingSession.updateMany({
      where: { id: { in: sessions.map((s) => s.id) }, status: StreamingSessionStatus.ACTIVE },
      data: { status: StreamingSessionStatus.ENDED, endReason: StreamingEndReason.KICKED, endedAt: new Date() },
    });
    await this.audit.recordMany(
      sessions.map((s) => ({ ...sessionEnded(s, StreamingEndReason.KICKED), actorId })),
      tx,
    );
  }
}
