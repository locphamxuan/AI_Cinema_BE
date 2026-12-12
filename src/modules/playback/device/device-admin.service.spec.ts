import { NotFoundException } from '@nestjs/common';
import { DeviceAdminService } from './device-admin.service';

interface FindArgs {
  where: { platform?: string; OR: { name?: { contains: string } }[] };
  take: number;
  skip: number;
}

const firstArg = <T>(fn: jest.Mock): T => (fn.mock.calls as unknown[][])[0][0] as T;

function setup() {
  const prisma = {
    userDevice: {
      count: jest.fn().mockResolvedValue(1),
      findMany: jest.fn().mockResolvedValue([{ id: 'd-1' }]),
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'd-new' }),
      update: jest.fn().mockResolvedValue({ id: 'd-1' }),
    },
    user: { findFirst: jest.fn().mockResolvedValue({ id: 'u-1' }) },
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
  it('lists member devices by search and platform, capping the page size', async () => {
    const { service, prisma } = setup();
    const result = await service.list({ search: ' an ', platform: 'android', page: 2, pageSize: 500 });
    const args = firstArg<FindArgs>(prisma.userDevice.findMany);
    expect(args.where.platform).toBe('ANDROID');
    expect(args.where.OR).toHaveLength(3);
    expect(args.where.OR[0].name?.contains).toBe('an');
    expect(args.take).toBe(100);
    expect(args.skip).toBe(100);
    expect(result).toEqual({ items: [{ id: 'd-1' }], total: 1, page: 2, pageSize: 100 });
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

  it("renames only the member's own device", async () => {
    const { service, prisma } = setup();
    prisma.userDevice.findFirst.mockResolvedValueOnce(null);
    await expect(service.update('u-1', 'd-9', { name: 'X' })).rejects.toBeInstanceOf(NotFoundException);
    prisma.userDevice.findFirst.mockResolvedValueOnce({ id: 'd-1' });
    await service.update('u-1', 'd-1', { name: '  Phone  ', platform: 'web' });
    expect(firstArg<{ data: unknown }>(prisma.userDevice.update).data).toEqual({ name: 'Phone', platform: 'WEB' });
  });
});
