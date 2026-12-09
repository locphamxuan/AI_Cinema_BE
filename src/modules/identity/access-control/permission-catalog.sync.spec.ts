import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import {
  ADMIN_ONLY_PERMISSIONS,
  DEFAULT_ROLE_PERMISSIONS,
  LOCKED_ADMIN_PERMISSIONS,
  PERMISSION_CATALOG,
} from 'src/common/auth/permissions';
import { PermissionCatalogSync } from './permission-catalog.sync';

describe('PermissionCatalogSync', () => {
  const tx = {
    permission: { upsert: jest.fn(), deleteMany: jest.fn() },
    rolePermission: { count: jest.fn(), createMany: jest.fn(), deleteMany: jest.fn() },
  };
  const prisma = { $transaction: jest.fn((work: (t: typeof tx) => Promise<void>) => work(tx)) };
  const sync = new PermissionCatalogSync(prisma as unknown as PrismaService);

  beforeEach(() => jest.clearAllMocks());

  it('upserts every catalog key and drops the retired ones', async () => {
    tx.rolePermission.count.mockResolvedValue(1);
    await sync.onApplicationBootstrap();
    expect(tx.permission.upsert).toHaveBeenCalledTimes(Object.keys(PERMISSION_CATALOG).length);
    expect(tx.permission.deleteMany).toHaveBeenCalledWith({
      where: { key: { notIn: Object.keys(PERMISSION_CATALOG) } },
    });
    // Only the locked Admin keys are topped up; no role gets its defaults again.
    expect(tx.rolePermission.createMany).toHaveBeenCalledTimes(1);
  });

  it('keeps the locked keys on ADMIN and takes admin-only keys back from every other role', async () => {
    tx.rolePermission.count.mockResolvedValue(1);
    await sync.onApplicationBootstrap();
    expect(tx.rolePermission.createMany).toHaveBeenCalledWith({
      data: LOCKED_ADMIN_PERMISSIONS.map((permissionKey) => ({ role: 'ADMIN', permissionKey })),
      skipDuplicates: true,
    });
    expect(tx.rolePermission.deleteMany).toHaveBeenCalledWith({
      where: { role: { not: 'ADMIN' }, permissionKey: { in: ADMIN_ONLY_PERMISSIONS } },
    });
  });

  it('grants the defaults only to a role that has no grant yet', async () => {
    tx.rolePermission.count.mockImplementation(({ where }: { where: { role: string } }) =>
      Promise.resolve(where.role === 'STAFF' ? 0 : 3),
    );
    await sync.onApplicationBootstrap();
    expect(tx.rolePermission.createMany).toHaveBeenCalledTimes(2);
    expect(tx.rolePermission.createMany).toHaveBeenNthCalledWith(1, {
      data: DEFAULT_ROLE_PERMISSIONS.STAFF.map((permissionKey) => ({ role: 'STAFF', permissionKey })),
    });
  });
});
