import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import type { UserRole } from '@prisma/client';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSION_CATALOG } from 'src/common/auth/permissions';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';

/**
 * Keeps the `permissions` table equal to the catalog in code on every start, so no seed is needed: new keys are
 * added, descriptions follow the code, retired keys go (their grants cascade). A role with no grant at all, such
 * as every role on an empty database, gets its default grants once; grants the Admin edited are never touched.
 */
@Injectable()
export class PermissionCatalogSync implements OnApplicationBootstrap {
  private readonly logger = new Logger(PermissionCatalogSync.name);

  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap(): Promise<void> {
    const keys = Object.keys(PERMISSION_CATALOG);
    const granted: string[] = [];
    try {
      await this.sync(keys, granted);
    } catch (error) {
      // Another instance starting at the same moment may win a race on a new key; the catalog it writes is the same.
      this.logger.warn(`Permission catalog not synced: ${(error as Error).message}`);
      return;
    }
    if (granted.length) this.logger.log(`Default permissions granted to ${granted.join(', ')}`);
  }

  private async sync(keys: string[], granted: string[]): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      for (const [key, { area, description }] of Object.entries(PERMISSION_CATALOG)) {
        await tx.permission.upsert({
          where: { key },
          update: { area, description },
          create: { key, area, description },
        });
      }
      await tx.permission.deleteMany({ where: { key: { notIn: keys } } });
      for (const [role, defaults] of Object.entries(DEFAULT_ROLE_PERMISSIONS) as [UserRole, string[]][]) {
        if (await tx.rolePermission.count({ where: { role } })) continue;
        await tx.rolePermission.createMany({ data: defaults.map((permissionKey) => ({ role, permissionKey })) });
        granted.push(role);
      }
    });
  }
}
