import { NotFoundException } from '@nestjs/common';
import { DeviceAdminService } from './device-admin.service';

interface GroupArgs {
  where: { platform?: string; OR: { name?: { contains: string } }[] };
}

const firstArg = <T>(fn: jest.Mock): T => (fn.mock.calls as unknown[][])[0][0] as T;

function setup() {
  const prisma = {
    userDevice: {
      groupBy: jest.fn().mockResolvedValue([]),
      findMany: jest.fn().mockResolvedValue([]),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'd-new' }),
    },
    user: { findFirst: jest.fn().mockResolvedValue({ id: 'u-1' }), findMany: jest.fn().mockResolvedValue([]) },
  };
  const access = {
    runningPlanOf: jest.fn().mockResolvedValue(null),
    freePlanOf: jest.fn().mockResolvedValue({ id: 'free' }),
  };
  const eligibility = { register: jest.fn().mockResolvedValue('d-new') };
  const service = new DeviceAdminService(prisma as never, access as never, eligibility as never);
  return { service, prisma, access, eligibility };
}

describe('DeviceAdminService', () => {
  it('lists each member once with their devices, the latest seen first, by search and platform', async () => {
    const { service, prisma } = setup();
    prisma.userDevice.groupBy.mockResolvedValue([{ userId: 'u-2' }, { userId: 'u-1' }, { userId: 'u-3' }]);
    prisma.user.findMany.mockResolvedValue([
      { id: 'u-1', fullName: 'An', email: 'an@example.com' },
      { id: 'u-2', fullName: 'Bình', email: 'binh@example.com' },
    ]);
    prisma.userDevice.findMany.mockResolvedValue([
      { id: 'd-1', name: 'Pixel', userId: 'u-1' },
      { id: 'd-2', name: 'iPad', userId: 'u-2' },
      { id: 'd-3', name: 'Galaxy', userId: 'u-1' },
    ]);

    const result = await service.list({ search: ' an ', platform: 'android', page: 1, pageSize: 2 });

    const group = firstArg<GroupArgs>(prisma.userDevice.groupBy);
    expect(group.where.platform).toBe('ANDROID');
    expect(group.where.OR).toHaveLength(3);
    expect(group.where.OR[0].name?.contains).toBe('an');
    expect(firstArg<{ where: unknown }>(prisma.userDevice.findMany).where).toEqual({
      userId: { in: ['u-2', 'u-1'] },
      platform: 'ANDROID',
    });
    expect(result).toEqual({
      items: [
        { member: { id: 'u-2', fullName: 'Bình', email: 'binh@example.com' }, devices: [{ id: 'd-2', name: 'iPad' }] },
        {
          member: { id: 'u-1', fullName: 'An', email: 'an@example.com' },
          devices: [
            { id: 'd-1', name: 'Pixel' },
            { id: 'd-3', name: 'Galaxy' },
          ],
        },
      ],
      total: 3,
      page: 1,
      pageSize: 2,
    });
  });

  it('caps the page size', async () => {
    const { service } = setup();
    await expect(service.list({ page: 2, pageSize: 500 })).resolves.toMatchObject({ page: 2, pageSize: 100 });
  });

  it('adds a device through the plan limit check, on the Free plan when none runs', async () => {
    const { service, eligibility } = setup();
    await expect(service.create('u-1', { name: 'Galaxy', platform: 'ANDROID' })).resolves.toEqual({ id: 'd-new' });
    const [userId, device, plan] = (eligibility.register.mock.calls as unknown[][])[0] as [
      string,
      { key: string },
      unknown,
    ];
    expect(userId).toBe('u-1');
    expect(device).toMatchObject({ name: 'Galaxy', platform: 'ANDROID' });
    expect(device.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(plan).toEqual({ id: 'free' });
  });

  it('refuses to add a device to an account that is not a member', async () => {
    const { service, prisma, eligibility } = setup();
    prisma.user.findFirst.mockResolvedValue(null);
    await expect(service.create('u-x', { name: 'A', platform: 'ANDROID' })).rejects.toBeInstanceOf(NotFoundException);
    expect(eligibility.register).not.toHaveBeenCalled();
  });
});
