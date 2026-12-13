import { Injectable } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';

/** At most this many devices a page of the Admin's device table shows. */
export const DEVICE_PAGE_SIZE_MAX = 100;

export interface DeviceListQuery {
  search?: string;
  platform?: string;
  page?: number;
  pageSize?: number;
}

const MEMBER_ROW = { id: true, fullName: true, email: true } as const;
const DEVICE_FIELDS = { id: true, name: true, platform: true, createdAt: true, lastSeenAt: true } as const;

/**
 * The Admin's device table (owner, 12/12/2026): members with their devices, to search. Removing one stays on
 * DeviceService, which also signs it out. The Admin neither renames nor adds a device (owner 13/12/2026): a phone joins
 * the account only when its member signs in on it.
 */
@Injectable()
export class DeviceAdminService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Members with devices, one row each (owner 13/12/2026: a member no longer shows once per device), the member whose
   * device was seen most recently first, each with their devices. Search matches a device name, the member's name or
   * email; the platform filter narrows both the members and the devices listed.
   */
  async list(query: DeviceListQuery) {
    const pageSize = Math.min(Math.max(query.pageSize ?? 20, 1), DEVICE_PAGE_SIZE_MAX);
    const page = Math.max(query.page ?? 1, 1);
    const search = query.search?.trim();
    const platform: Prisma.UserDeviceWhereInput = query.platform
      ? { platform: query.platform.trim().toUpperCase() }
      : {};
    const where: Prisma.UserDeviceWhereInput = {
      user: { role: UserRole.MEMBER },
      ...platform,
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
    const groups = await this.prisma.userDevice.groupBy({
      by: ['userId'],
      where,
      _max: { lastSeenAt: true },
      orderBy: [{ _max: { lastSeenAt: 'desc' } }, { userId: 'asc' }],
    });
    const ids = groups.slice((page - 1) * pageSize, page * pageSize).map((group) => group.userId);
    const [members, devices] = await Promise.all([
      this.prisma.user.findMany({ where: { id: { in: ids } }, select: MEMBER_ROW }),
      this.prisma.userDevice.findMany({
        where: { userId: { in: ids }, ...platform },
        orderBy: { lastSeenAt: 'desc' },
        select: { ...DEVICE_FIELDS, userId: true },
      }),
    ]);
    const memberOf = new Map(members.map((member) => [member.id, member]));
    const items = ids.flatMap((id) => {
      const member = memberOf.get(id);
      if (!member) return [];
      const own = devices.filter((device) => device.userId === id).map(({ userId: _owner, ...device }) => device);
      return [{ member, devices: own }];
    });
    return { items, total: groups.length, page, pageSize };
  }
}
