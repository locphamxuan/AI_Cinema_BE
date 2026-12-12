import { randomUUID } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { DeviceEligibilityPort } from '../playback-access/device-eligibility.port';
import { PlaybackAccessService } from '../playback-access/playback-access.service';

/** At most this many devices a page of the Admin's device table shows. */
export const DEVICE_PAGE_SIZE_MAX = 100;

export interface DeviceListQuery {
  search?: string;
  platform?: string;
  page?: number;
  pageSize?: number;
}

export interface DeviceInput {
  name: string;
  platform: string;
}

const DEVICE_ROW = {
  id: true,
  name: true,
  platform: true,
  createdAt: true,
  lastSeenAt: true,
  user: { select: { id: true, fullName: true, email: true } },
} as const;

/**
 * The Admin's device table (owner, 12/12/2026): every member device in one list, to search, add for a member (it
 * takes a slot of the plan's device limit like any other), rename and remove (removing stays on DeviceService, which
 * also signs the device out).
 */
@Injectable()
export class DeviceAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PlaybackAccessService,
    private readonly eligibility: DeviceEligibilityPort,
  ) {}

  /** Member devices, the most recently seen first, by device name, member name or email, and by platform. */
  async list(query: DeviceListQuery) {
    const pageSize = Math.min(Math.max(query.pageSize ?? 20, 1), DEVICE_PAGE_SIZE_MAX);
    const page = Math.max(query.page ?? 1, 1);
    const search = query.search?.trim();
    const where: Prisma.UserDeviceWhereInput = {
      user: { role: UserRole.MEMBER },
      ...(query.platform ? { platform: query.platform.trim().toUpperCase() } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { user: { fullName: { contains: search, mode: 'insensitive' } } },
              { user: { email: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      this.prisma.userDevice.count({ where }),
      this.prisma.userDevice.findMany({
        where,
        orderBy: { lastSeenAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: DEVICE_ROW,
      }),
    ]);
    return { items, total, page, pageSize };
  }

  /** Adds a device to a member, within the device limit of the plan they are on (DEVICE_LIMIT_REACHED past it). */
  async create(userId: string, input: DeviceInput) {
    await this.memberOf(userId);
    const plan = (await this.access.runningPlanOf(userId)) ?? (await this.access.freePlanOf());
    const deviceId = await this.eligibility.register(
      userId,
      { key: randomUUID(), name: input.name, platform: input.platform },
      plan,
    );
    return this.prisma.userDevice.findUniqueOrThrow({ where: { id: deviceId }, select: DEVICE_ROW });
  }

  /** Renames a member's device or corrects its platform. */
  async update(userId: string, deviceId: string, input: Partial<DeviceInput>) {
    const device = await this.prisma.userDevice.findFirst({ where: { id: deviceId, userId }, select: { id: true } });
    if (!device) throw new NotFoundException('Device not found');
    return this.prisma.userDevice.update({
      where: { id: deviceId },
      data: {
        ...(input.name ? { name: input.name.trim().slice(0, 120) } : {}),
        ...(input.platform ? { platform: input.platform.trim().toUpperCase() } : {}),
      },
      select: DEVICE_ROW,
    });
  }

  private async memberOf(userId: string) {
    const member = await this.prisma.user.findFirst({
      where: { id: userId, role: UserRole.MEMBER },
      select: { id: true },
    });
    if (!member) throw new NotFoundException('Member not found');
  }
}
