import { BadRequestException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { StreamingEndReason, StreamingSessionStatus } from '@prisma/client';
import { isUUID } from 'class-validator';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import type { RunningPlanSnapshot } from 'src/modules/episode-access/subscription/running-plan';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import { DeviceEligibilityPort, deviceLimitsOf, type DeviceIdentity } from '../playback-access/device-eligibility.port';
import { playingStreamsWhere } from '../playback-access/playing-streams';
import { sessionEnded } from '../streaming-session/playback-events';
import { WatchProgressService } from '../watch-progress/watch-progress.service';
import {
  DEVICE_ACTIVITY_WINDOW_DAYS,
  type DeviceLimitReason,
  deviceActivityOf,
  deviceLimitRefused,
  deviceRegistered,
} from './device-activity';

const UNNAMED_DEVICE = 'Thiết bị chưa đặt tên';

/** Why a new device may not join: the body of the 403 the member's app reads. */
interface Refusal {
  message: string;
  details: { reason: Exclude<DeviceLimitReason, 'CONCURRENT_LIMIT_REACHED'> } & Record<string, unknown>;
}

/**
 * MF-4 for a member opening a stream: registers the device against the plan's
 * `maxRegisteredDevices`, then counts live sessions against `maxConcurrentStreams` (BR-34).
 * Only Android phones are registered; a computer, an iPhone or any other device is refused with
 * DEVICE_PLATFORM_NOT_SUPPORTED. A session whose heartbeat already timed out does not occupy a slot;
 * the expiry sweep closes it.
 */
@Injectable()
export class DeviceEligibilityService extends DeviceEligibilityPort {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: PlatformSettingService,
    private readonly audit: AuditLogService,
    private readonly progress: WatchProgressService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    super();
  }

  async register(
    userId: string,
    device: DeviceIdentity | undefined,
    memberPlan: RunningPlanSnapshot | null,
  ): Promise<string> {
    if (!device?.key || !isUUID(device.key, 4)) {
      throw new BadRequestException({
        message: 'Members must send X-Device-Id as a UUID v4',
        details: { reason: 'DEVICE_ID_REQUIRED' },
      });
    }
    const platform = device.platform?.trim().toUpperCase() ?? '';
    // Android phones only (BR-34, BR-83); a development server may also allow WEB to test in a browser.
    if (!this.config.playback.allowedDevicePlatforms.includes(platform)) {
      throw new ForbiddenException({
        message: 'Member accounts can only be watched on Android phones',
        details: { reason: 'DEVICE_PLATFORM_NOT_SUPPORTED', platform: platform || null },
      });
    }
    const name = device.name?.trim().slice(0, 120) || undefined;
    // Two first plays from new devices must not both slip under the limit.
    const outcome = await this.prisma.$transaction(async (tx): Promise<{ deviceId: string } | Refusal> => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'devices:' + userId}))`;
      const known = await tx.userDevice.findUnique({ where: { userId_deviceKey: { userId, deviceKey: device.key } } });
      if (known) {
        await tx.userDevice.update({
          where: { id: known.id },
          data: { lastSeenAt: new Date(), platform, ...(name ? { name } : {}) },
        });
        return { deviceId: known.id };
      }
      const refusal = await this.roomForNewDevice(tx, userId, deviceLimitsOf(memberPlan));
      if (refusal) return refusal;
      const created = await tx.userDevice.create({
        data: { userId, deviceKey: device.key, name: name ?? UNNAMED_DEVICE, platform },
      });
      await this.audit.record(deviceRegistered(userId, created), tx);
      return { deviceId: created.id };
    });
    if ('details' in outcome) {
      // Written outside the refused transaction, so the Admin still sees the attempt (device sharing signal).
      await this.audit.record(deviceLimitRefused(userId, outcome.details.reason));
      throw new ForbiddenException(outcome);
    }
    return outcome.deviceId;
  }

  /**
   * Why a new device may not join, or null when it may: the plan's `maxRegisteredDevices` is already used, or the
   * account already added the plan's `maxNewDevicesPer30Days` in the last 30 days, so removing a phone and adding
   * another cannot share one account without end (BR-34). A plan without that limit has no 30-day cap.
   */
  private async roomForNewDevice(
    tx: PrismaTx,
    userId: string,
    { maxRegisteredDevices, maxNewDevicesPer30Days }: ReturnType<typeof deviceLimitsOf>,
  ): Promise<Refusal | null> {
    // A computer or iPhone registered before BR-83 can never play again, so it does not hold a slot.
    const registeredDevices = await tx.userDevice.count({
      where: {
        userId,
        OR: this.config.playback.allowedDevicePlatforms.map((allowed) => ({
          platform: { equals: allowed, mode: 'insensitive' as const },
        })),
      },
    });
    if (registeredDevices >= maxRegisteredDevices) {
      return {
        message: 'Too many registered devices for this plan',
        details: { reason: 'DEVICE_LIMIT_REACHED', maxRegisteredDevices, registeredDevices },
      };
    }
    if (maxNewDevicesPer30Days === null) return null;
    const { newDevices } = await deviceActivityOf(tx, userId);
    if (newDevices >= maxNewDevicesPer30Days) {
      return {
        message: 'Too many new devices on this account in the last 30 days',
        details: {
          reason: 'DEVICE_CHANGE_LIMIT_REACHED',
          maxNewDevicesPer30Days,
          newDevices,
          windowDays: DEVICE_ACTIVITY_WINDOW_DAYS,
        },
      };
    }
    return null;
  }

  async check(
    userId: string,
    memberPlan: RunningPlanSnapshot | null,
    db?: PrismaTx,
    deviceId?: string | null,
  ): Promise<void> {
    const client: PrismaService | PrismaTx = db ?? this.prisma;
    if (deviceId) await this.stopWhatDevicePlays(userId, deviceId, client);
    const { playbackHeartbeatTimeoutSeconds } = await this.settings.get();
    const liveSessions = await client.streamingSession.count({
      where: playingStreamsWhere(userId, playbackHeartbeatTimeoutSeconds),
    });
    const { maxConcurrentStreams } = deviceLimitsOf(memberPlan);
    if (liveSessions >= maxConcurrentStreams) {
      // Outside the caller's transaction, which this refusal rolls back.
      await this.audit.record(deviceLimitRefused(userId, 'CONCURRENT_LIMIT_REACHED'));
      throw new ForbiddenException({
        message: 'Too many concurrent streams for this plan',
        details: { reason: 'CONCURRENT_LIMIT_REACHED', maxConcurrentStreams, liveSessions },
      });
    }
  }

  /**
   * The device moved on to another episode: the stream it was playing ends as STOPPED, its last
   * beat saved as the resume point in case the player's own stop has not landed yet.
   */
  private async stopWhatDevicePlays(userId: string, deviceId: string, client: PrismaService | PrismaTx) {
    const playing = await client.streamingSession.findMany({
      where: { userId, deviceId, status: StreamingSessionStatus.ACTIVE },
    });
    if (!playing.length) return;
    await client.streamingSession.updateMany({
      where: { id: { in: playing.map((s) => s.id) }, status: StreamingSessionStatus.ACTIVE },
      data: { status: StreamingSessionStatus.ENDED, endReason: StreamingEndReason.STOPPED, endedAt: new Date() },
    });
    await this.audit.recordMany(
      playing.map((s) => sessionEnded(s, StreamingEndReason.STOPPED)),
      client,
    );
    const at = new Date();
    // On the same client as the stop: a new session refused by the limit rolls these back too.
    for (const s of playing) {
      await this.progress.saveStopPoint(client, userId, s.episodeId, {
        positionSeconds: s.lastPositionSeconds,
        durationSeconds: s.durationSeconds,
        at,
      });
    }
  }
}
