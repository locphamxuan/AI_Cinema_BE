import { Injectable, NotFoundException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import { liveStreamsWhere } from '../playback-access/playing-streams';
import {
  activitySince,
  DEVICE_ACTIVITY_WINDOW_DAYS,
  type DeviceActivity,
  deviceActivityByMember,
  deviceActivityOf,
  sharingSignals,
} from './device-activity';
import { DeviceService } from './device.service';

/** The most flagged accounts the overview lists, the busiest first. */
const FLAGGED_LIMIT = 50;

const MEMBER_VIEW = { id: true, fullName: true, email: true } as const;

function eventCount(activity: DeviceActivity): number {
  return activity.limitRefusals + activity.newDevices + activity.removedDevices;
}

function withSignals(activity: DeviceActivity) {
  return { windowDays: DEVICE_ACTIVITY_WINDOW_DAYS, ...activity, signals: sharingSignals(activity) };
}

/**
 * MF-4 read side for the back office: what devices one member holds (the Staff reads it while helping, the Admin
 * acts on it) and, for the Admin only, the platform-wide picture with the accounts that look shared.
 */
@Injectable()
export class DeviceMonitorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: PlatformSettingService,
    private readonly devices: DeviceService,
  ) {}

  /** One member's devices, live streams and plan limits, with the device activity of the last 30 days. */
  async memberDevices(userId: string) {
    const member = await this.prisma.user.findFirst({
      where: { id: userId, role: UserRole.MEMBER },
      select: MEMBER_VIEW,
    });
    if (!member) throw new NotFoundException('Member not found');
    const [overview, activity] = await Promise.all([
      this.devices.overview(userId),
      deviceActivityOf(this.prisma, userId),
    ]);
    return { member, ...overview, activity: withSignals(activity) };
  }

  /** Platform totals and the accounts whose device activity of the last 30 days looks like a shared account. */
  async platformOverview() {
    const { playbackHeartbeatTimeoutSeconds } = await this.settings.get();
    const [registeredDevices, membersWithDevices, liveStreams, activity] = await Promise.all([
      this.prisma.userDevice.count(),
      this.prisma.user.count({ where: { devices: { some: {} } } }),
      this.prisma.streamingSession.count({ where: liveStreamsWhere(playbackHeartbeatTimeoutSeconds) }),
      deviceActivityByMember(this.prisma, activitySince()),
    ]);
    const flagged = [...activity]
      .map(([userId, counts]) => ({ userId, ...counts, signals: sharingSignals(counts) }))
      .filter((row) => row.signals.length > 0)
      .sort((a, b) => eventCount(b) - eventCount(a))
      .slice(0, FLAGGED_LIMIT);
    const members = await this.prisma.user.findMany({
      where: { id: { in: flagged.map((row) => row.userId) } },
      select: MEMBER_VIEW,
    });
    const memberOf = new Map(members.map((m) => [m.id, m]));
    return {
      windowDays: DEVICE_ACTIVITY_WINDOW_DAYS,
      registeredDevices,
      membersWithDevices,
      liveStreams,
      flaggedAccounts: flagged.flatMap(({ userId, ...counts }) => {
        const member = memberOf.get(userId);
        return member ? [{ member, ...counts }] : [];
      }),
    };
  }
}
