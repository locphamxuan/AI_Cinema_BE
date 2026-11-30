import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSION_CATALOG } from 'src/common/auth/permissions';
import { PermissionCatalogSync } from './permission-catalog.sync';

describe('PermissionCatalogSync', () => {
  const tx = {
    permission: { upsert: jest.fn(), deleteMany: jest.fn() },
    rolePermission: { count: jest.fn(), createMany: jest.fn() },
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
    expect(tx.rolePermission.createMany).not.toHaveBeenCalled();
  });

  it('grants the defaults only to a role that has no grant yet', async () => {
    tx.rolePermission.count.mockImplementation(({ where }: { where: { role: string } }) =>
      Promise.resolve(where.role === 'STAFF' ? 0 : 3),
    );
    await sync.onApplicationBootstrap();
    expect(tx.rolePermission.createMany).toHaveBeenCalledTimes(1);
    expect(tx.rolePermission.createMany).toHaveBeenCalledWith({
      data: DEFAULT_ROLE_PERMISSIONS.STAFF.map((permissionKey) => ({ role: 'STAFF', permissionKey })),
    });
  });
});
