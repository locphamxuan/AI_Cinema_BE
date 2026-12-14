import { Logger } from '@nestjs/common';
import type { PlanPriceNoticeService } from './plan-price-notice.service';
import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import { PlanPeriod } from '@prisma/client';
import type { PrismaService, PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import type { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { assertPlanFeatures, MembershipPlanService, PLAN_REASON, purchasablePlan } from './membership-plan.service';

describe('purchasablePlan', () => {
  const tx = { membershipPlan: { findUnique: jest.fn() }, membershipPlanPrice: { findFirst: jest.fn() } };
  const plan = { id: 'p1', code: 'MONTHLY', period: PlanPeriod.MONTHLY, isActive: true, isFree: false };
  const price = { id: 'price-1', priceCoins: 900 };

  beforeEach(() => {
    jest.clearAllMocks();
    tx.membershipPlan.findUnique.mockResolvedValue(plan);
    tx.membershipPlanPrice.findFirst.mockResolvedValue(price);
  });

  it('returns the plan with the price in force', async () => {
    await expect(purchasablePlan(tx as unknown as PrismaTx, 'p1')).resolves.toEqual({ plan, price });
  });

  it('answers 404 for a missing plan', async () => {
    tx.membershipPlan.findUnique.mockResolvedValue(null);

    await expect(purchasablePlan(tx as unknown as PrismaTx, 'missing')).rejects.toMatchObject({
      status: 404,
      response: {
        details: {
          reason: 'PLAN_NOT_FOUND',
        },
      },
    });
  });

  it('answers 422 for a hidden plan', async () => {
    tx.membershipPlan.findUnique.mockResolvedValue({
      ...plan,
      isActive: false,
    });

    await expect(purchasablePlan(tx as unknown as PrismaTx, 'p1')).rejects.toMatchObject({
      status: 422,
      response: {
        details: {
          reason: PLAN_REASON.NOT_ACTIVE,
        },
      },
    });
  });

  it('answers 422 for the free plan and for a plan with no price', async () => {
    tx.membershipPlan.findUnique.mockResolvedValue({
      ...plan,
      isFree: true,
    });

    await expect(purchasablePlan(tx as unknown as PrismaTx, 'p1')).rejects.toBeInstanceOf(UnprocessableEntityException);

    tx.membershipPlan.findUnique.mockResolvedValue(plan);
    tx.membershipPlanPrice.findFirst.mockResolvedValue(null);

    await expect(purchasablePlan(tx as unknown as PrismaTx, 'p1')).rejects.toMatchObject({
      status: 422,
      response: {
        details: {
          reason: PLAN_REASON.NOT_PRICED,
        },
      },
    });
  });
});

describe('MembershipPlanService.setPrice', () => {
  const tx = {
    membershipPlan: { findUniqueOrThrow: jest.fn(), create: jest.fn(), update: jest.fn() },
    membershipPlanPrice: { findFirst: jest.fn(), update: jest.fn(), create: jest.fn(), deleteMany: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn((work: (t: typeof tx) => Promise<unknown>) => work(tx)),
    membershipPlan: { findMany: jest.fn(), findUniqueOrThrow: jest.fn() },
  };
  const auditLog = { record: jest.fn() };
  const priceNotice = { tell: jest.fn().mockResolvedValue(0) };
  const service = new MembershipPlanService(
    prisma as unknown as PrismaService,
    auditLog as unknown as AuditLogService,
    priceNotice as unknown as PlanPriceNoticeService,
  );

  const plan = {
    id: 'p1',
    code: 'MONTHLY',
    name: 'Monthly',
    description: null,
    period: PlanPeriod.MONTHLY,
    durationDays: 30,
    isFree: false,
    isActive: true,
    sortOrder: 1,
    isFeatured: false,
    features: null,
  };
  const current = { id: 'price-1', priceCoins: 900, effectiveFrom: new Date('2026-09-01T00:00:00.000Z') };
  // A start that stays in the future whenever the suite runs.
  const nextMonth = () => new Date(Date.now() + 30 * 24 * 3600 * 1000);

  beforeEach(() => {
    jest.clearAllMocks();
    tx.membershipPlan.findUniqueOrThrow.mockResolvedValue(plan);
    tx.membershipPlanPrice.findFirst.mockResolvedValue(current);
    tx.membershipPlanPrice.update.mockResolvedValue({ ...current, effectiveTo: new Date() });
    tx.membershipPlanPrice.create.mockImplementation(({ data }: { data: Record<string, unknown> }) => ({
      id: 'price-2',
      ...data,
    }));
  });

  it('closes the price in force and opens the new one, keeping history', async () => {
    const effectiveFrom = nextMonth();
    const result = await service.setPrice('p1', 950, effectiveFrom, 'admin-1');

    expect(tx.membershipPlanPrice.update).toHaveBeenCalledWith({
      where: { id: 'price-1' },
      data: { effectiveTo: effectiveFrom },
    });
    expect(tx.membershipPlanPrice.create).toHaveBeenCalledWith({
      data: { planId: 'p1', priceCoins: 950, effectiveFrom, setById: 'admin-1' },
    });
    expect(result.price).toMatchObject({ priceCoins: 950 });
    expect(result.plan).toMatchObject({ priceCoins: 950, priceId: 'price-2' });
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: CONTENT_EVENT.MEMBERSHIP_PLAN_PRICE_SET,
        entityType: 'MembershipPlanPrice',
        actorId: 'admin-1',
      }),
      tx,
    );
  });

  it('repeats the idempotent answer when the same price already stands', async () => {
    const result = await service.setPrice('p1', 900, new Date('2026-08-01T00:00:00.000Z'), 'admin-1');

    expect(result.price).toEqual(current);
    expect(priceNotice.tell).not.toHaveBeenCalled();
    expect(tx.membershipPlanPrice.update).not.toHaveBeenCalled();
    expect(tx.membershipPlanPrice.create).not.toHaveBeenCalled();
  });

  it('refuses a new price that would have started in the past', async () => {
    const lastWeek = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    await expect(service.setPrice('p1', 1200, lastWeek, 'admin-1')).rejects.toMatchObject({
      status: 400,
      response: { details: { reason: PLAN_REASON.PRICE_IN_PAST } },
    });
    expect(tx.membershipPlanPrice.update).not.toHaveBeenCalled();
    expect(tx.membershipPlanPrice.create).not.toHaveBeenCalled();
  });

  it('refuses to price the free plan', async () => {
    tx.membershipPlan.findUniqueOrThrow.mockResolvedValue({
      ...plan,
      isFree: true,
    });

    await expect(service.setPrice('p1', 100, new Date(), 'admin-1')).rejects.toMatchObject({
      status: 422,
      response: {
        details: {
          reason: PLAN_REASON.NOT_PRICED,
        },
      },
    });
  });

  it('opens the first price when the plan never had one', async () => {
    tx.membershipPlanPrice.findFirst.mockResolvedValue(null);

    await service.setPrice('p1', 900, nextMonth(), 'admin-1');

    expect(tx.membershipPlanPrice.update).not.toHaveBeenCalled();
    expect(tx.membershipPlanPrice.create).toHaveBeenCalled();
    // Nobody holds a plan that never had a price.
    expect(priceNotice.tell).not.toHaveBeenCalled();
  });

  it('replaces a price still waiting to start, then tells the members of the plan', async () => {
    const effectiveFrom = nextMonth();
    await service.setPrice('p1', 950, effectiveFrom, 'admin-1');

    expect(tx.membershipPlanPrice.deleteMany).toHaveBeenCalledWith({
      where: { planId: 'p1', effectiveFrom: { gt: expect.any(Date) as Date } },
    });
    expect(priceNotice.tell).toHaveBeenCalledWith({
      planId: 'p1',
      planName: 'Monthly',
      oldPriceCoins: 900,
      newPriceCoins: 950,
      effectiveFrom,
    });
  });

  it('keeps the new price when the notices cannot be sent', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementationOnce(() => undefined);
    priceNotice.tell.mockRejectedValueOnce(new Error('down'));
    await expect(service.setPrice('p1', 950, nextMonth(), 'admin-1')).resolves.toMatchObject({
      price: { priceCoins: 950 },
    });
  });
});

describe('MembershipPlanService lists', () => {
  const prisma = {
    $transaction: jest.fn(),
    membershipPlan: { findMany: jest.fn(), findUniqueOrThrow: jest.fn() },
  };
  const auditLog = { record: jest.fn() };
  const priceNotice = { tell: jest.fn().mockResolvedValue(0) };
  const service = new MembershipPlanService(
    prisma as unknown as PrismaService,
    auditLog as unknown as AuditLogService,
    priceNotice as unknown as PlanPriceNoticeService,
  );

  const row = {
    id: 'p1',
    code: 'MONTHLY',
    name: 'Monthly',
    period: PlanPeriod.MONTHLY,
    prices: [{ id: 'price-1', priceCoins: 900 }],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.membershipPlan.findMany.mockResolvedValue([row]);
  });

  it('listPublic reads only the plans on sale, with the price in force', async () => {
    const plans = await service.listPublic();

    expect(prisma.membershipPlan.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { isActive: true, OR: [{ isFree: true }, { period: PlanPeriod.MONTHLY }] },
        select: expect.anything(),
      }),
    );
    expect(plans).toEqual([{ ...row, prices: undefined, priceCoins: 900, priceId: 'price-1' }]);
  });

  it('listAll keeps the hidden ones for the Admin screen', async () => {
    await service.listAll();
    expect(prisma.membershipPlan.findMany).toHaveBeenCalledWith(expect.objectContaining({ select: expect.anything() }));
  });
});

describe('assertPlanFeatures (BR-29)', () => {
  it('lets a plan stream on as many devices as it registers, or fewer', () => {
    expect(() => assertPlanFeatures({ maxRegisteredDevices: 4, maxConcurrentStreams: 2 })).not.toThrow();
    expect(() => assertPlanFeatures({ maxRegisteredDevices: 2, maxConcurrentStreams: 2 })).not.toThrow();
    expect(() => assertPlanFeatures({ maxQuality: '720p' })).not.toThrow();
    expect(() => assertPlanFeatures(undefined)).not.toThrow();
    expect(() => assertPlanFeatures({ maxRegisteredDevices: 4, maxNewDevicesPer30Days: 4 })).not.toThrow();
    expect(() => assertPlanFeatures({ maxNewDevicesPer30Days: 1 })).not.toThrow();
  });

  it('refuses a new-device limit under the registered-device limit (10/12/2026)', () => {
    let error: unknown;
    try {
      assertPlanFeatures({ maxRegisteredDevices: 4, maxNewDevicesPer30Days: 3 });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      details: { reason: PLAN_REASON.NEW_DEVICES_UNDER_DEVICES, maxRegisteredDevices: 4, maxNewDevicesPer30Days: 3 },
    });
  });

  it('refuses more streams than devices', () => {
    let error: unknown;
    try {
      assertPlanFeatures({ maxRegisteredDevices: 1, maxConcurrentStreams: 2 });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      details: { reason: PLAN_REASON.STREAMS_OVER_DEVICES, maxRegisteredDevices: 1, maxConcurrentStreams: 2 },
    });
  });
});

describe('MembershipPlanService.create (code from the name)', () => {
  const tx = { membershipPlan: { findMany: jest.fn(), create: jest.fn() } };
  const prisma = { $transaction: jest.fn((work: (t: typeof tx) => Promise<unknown>) => work(tx)) };
  const auditLog = { record: jest.fn() };
  const priceNotice = { tell: jest.fn().mockResolvedValue(0) };
  const service = new MembershipPlanService(
    prisma as unknown as PrismaService,
    auditLog as unknown as AuditLogService,
    priceNotice as unknown as PlanPriceNoticeService,
  );
  const dto = { name: 'Gói Tháng Đặc Biệt', period: PlanPeriod.MONTHLY, durationDays: 30 };

  beforeEach(() => {
    jest.clearAllMocks();
    tx.membershipPlan.create.mockImplementation(({ data }: { data: object }) => Promise.resolve({ id: 'p9', ...data }));
  });

  it('generates the code from the name, numbered when it is taken', async () => {
    tx.membershipPlan.findMany.mockResolvedValue([{ code: 'goi_thang_dac_biet' }]);
    const plan = await service.create(dto, 'admin');
    expect(tx.membershipPlan.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { code: { startsWith: 'goi_thang_dac_biet' } } }),
    );
    expect(plan.code).toBe('goi_thang_dac_biet_2');
  });

  it('keeps a code the caller sends', async () => {
    const plan = await service.create({ ...dto, code: 'vip_month' }, 'admin');
    expect(tx.membershipPlan.findMany).not.toHaveBeenCalled();
    expect(plan.code).toBe('vip_month');
  });
});
