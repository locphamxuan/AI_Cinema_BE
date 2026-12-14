import { UnprocessableEntityException } from '@nestjs/common';
import { SubscriptionStatus } from '@prisma/client';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import type { CoinSpendService } from '../coin-wallet/coin-spend.service';
import type { WalletService } from '../coin-wallet/wallet.service';
import type { NotificationService } from 'src/modules/platform/notification/notification.service';
import type { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import { SUB_REASON } from './subscription-rules';
import { SubscriptionService } from './subscription.service';

describe('SubscriptionService.subscribe', () => {
  const tx = {
    membershipPlan: { findUnique: jest.fn() },
    membershipPlanPrice: { findFirst: jest.fn() },
    subscription: { count: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn((work: (t: typeof tx) => Promise<unknown>) => work(tx)),
    subscription: { findFirst: jest.fn(), findUnique: jest.fn() },
    subscriptionCycle: { findMany: jest.fn() },
  };
  const coins = { spend: jest.fn(), credit: jest.fn() };
  const wallets = {
    walletOf: jest.fn().mockResolvedValue({ id: 'w1' }),
    affordability: jest
      .fn()
      .mockResolvedValue({ mainBalance: 10, bonusBalance: 120, enoughCoins: false, missingCoins: 770 }),
  };
  const settings = { get: jest.fn().mockResolvedValue({ subscriptionCancelWindowHours: 24 }) };
  const notifications = { notify: jest.fn() };
  const auditLog = { record: jest.fn() };
  const service = new SubscriptionService(
    prisma as unknown as PrismaService,
    coins as unknown as CoinSpendService,
    wallets as unknown as WalletService,
    settings as unknown as PlatformSettingService,
    notifications as unknown as NotificationService,
    auditLog as unknown as AuditLogService,
  );

  const plan = {
    id: 'p1',
    code: 'MONTHLY',
    name: 'Monthly',
    period: 'MONTHLY',
    durationDays: 30,
    isActive: true,
    isFree: false,
  };
  const price = { id: 'price-1', priceCoins: 900 };

  beforeEach(() => {
    jest.clearAllMocks();
    settings.get.mockResolvedValue({ subscriptionCancelWindowHours: 24 });
    wallets.walletOf.mockResolvedValue({ id: 'w1' });
    wallets.affordability.mockResolvedValue({
      mainBalance: 10,
      bonusBalance: 120,
      enoughCoins: false,
      missingCoins: 770,
    });
    tx.membershipPlan.findUnique.mockResolvedValue(plan);
    tx.membershipPlanPrice.findFirst.mockResolvedValue(price);
    tx.subscription.count.mockResolvedValue(0);
    tx.subscription.create.mockImplementation(({ data }: { data: Record<string, unknown> }) => ({
      id: 'sub-1',
      ...data,
    }));
  });

  it('replaces an earlier unpaid intent instead of refusing the new quote', async () => {
    await service.subscribe('u1', 'p1');

    expect(tx.subscription.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', status: SubscriptionStatus.PENDING },
      data: expect.objectContaining({ status: SubscriptionStatus.CANCELLED }),
    });
    expect(tx.subscription.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      tx.subscription.count.mock.invocationCallOrder[0],
    );
  });

  it('quotes a PENDING intent without moving any Coin (step 10)', async () => {
    const intent = await service.subscribe('u1', 'p1');

    expect(intent).toMatchObject({
      planId: 'p1',
      planCode: 'MONTHLY',
      status: SubscriptionStatus.PENDING,
      autoRenew: true,
      priceCoins: 900,
      mainBalance: 10,
      bonusBalance: 120,
      enoughCoins: false,
      missingCoins: 770,
    });
    expect(intent.cancelDeadline).toBeInstanceOf(Date);
    expect(tx.subscription.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: 'u1', planId: 'p1', status: SubscriptionStatus.PENDING }),
    });
    expect(coins.spend).not.toHaveBeenCalled();
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('refuses a second intent while a plan is still open', async () => {
    tx.subscription.count.mockResolvedValue(1);

    await expect(service.subscribe('u1', 'p1')).rejects.toMatchObject({
      status: 409,
      response: {
        details: {
          reason: SUB_REASON.EXISTS,
        },
      },
    });

    expect(tx.subscription.create).not.toHaveBeenCalled();
  });

  it('answers 404 for a plan that does not exist', async () => {
    tx.membershipPlan.findUnique.mockResolvedValue(null);

    await expect(service.subscribe('u1', 'missing')).rejects.toMatchObject({
      status: 404,
      response: {
        details: {
          reason: 'PLAN_NOT_FOUND',
        },
      },
    });
  });

  it('answers 422 for a hidden plan, a free plan, or a plan with no price', async () => {
    tx.membershipPlan.findUnique.mockResolvedValue({
      ...plan,
      isActive: false,
    });

    await expect(service.subscribe('u1', 'p1')).rejects.toThrow(UnprocessableEntityException);

    tx.membershipPlan.findUnique.mockResolvedValue({
      ...plan,
      isFree: true,
    });

    await expect(service.subscribe('u1', 'p1')).rejects.toThrow(UnprocessableEntityException);

    tx.membershipPlan.findUnique.mockResolvedValue(plan);
    tx.membershipPlanPrice.findFirst.mockResolvedValue(null);

    await expect(service.subscribe('u1', 'p1')).rejects.toMatchObject({
      status: 422,
      response: {
        details: {
          reason: 'PLAN_NOT_PRICED',
        },
      },
    });
  });
});

describe('SubscriptionService.activate', () => {
  const tx = {
    $queryRaw: jest.fn(),
    membershipPlan: { findUnique: jest.fn() },
    subscription: { update: jest.fn(), findUniqueOrThrow: jest.fn() },
    subscriptionCycle: { create: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn((work: (t: typeof tx) => Promise<unknown>) => work(tx)),
    subscription: { findFirst: jest.fn(), findUnique: jest.fn() },
    subscriptionCycle: { findMany: jest.fn() },
  };
  const coins = { spend: jest.fn(), credit: jest.fn() };
  const wallets = { walletOf: jest.fn().mockResolvedValue({ id: 'w1' }), affordability: jest.fn() };
  const settings = { get: jest.fn().mockResolvedValue({ subscriptionCancelWindowHours: 24 }) };
  const notifications = { notify: jest.fn() };
  const auditLog = { record: jest.fn() };
  const service = new SubscriptionService(
    prisma as unknown as PrismaService,
    coins as unknown as CoinSpendService,
    wallets as unknown as WalletService,
    settings as unknown as PlatformSettingService,
    notifications as unknown as NotificationService,
    auditLog as unknown as AuditLogService,
  );

  const intent = { id: 'sub-1', userId: 'u1', planId: 'p1', priceCoins: 900, status: SubscriptionStatus.PENDING };
  const plan = { id: 'p1', code: 'MONTHLY', name: 'Monthly', durationDays: 30, isActive: true };
  const movement = { transactionId: 'tx-1', mainCoins: 10, bonusCoins: 890, mainBalance: 0, bonusBalance: 0 };

  beforeEach(() => {
    jest.clearAllMocks();
    settings.get.mockResolvedValue({ subscriptionCancelWindowHours: 24 });
    wallets.walletOf.mockResolvedValue({ id: 'w1' });
    prisma.subscription.findFirst.mockResolvedValue(intent);
    tx.subscription.findUniqueOrThrow.mockResolvedValue({ status: SubscriptionStatus.PENDING });
    tx.membershipPlan.findUnique.mockResolvedValue(plan);
    coins.spend.mockResolvedValue(movement);
    tx.subscription.update.mockImplementation(({ data }: { data: Record<string, unknown> }) => ({
      id: 'sub-1',
      ...data,
    }));
    tx.subscriptionCycle.create.mockImplementation(({ data }: { data: Record<string, unknown> }) => ({
      id: 'cycle-1',
      ...data,
    }));
  });

  it('takes the first cycle in Coins and starts the period (step 16)', async () => {
    const result = await service.activate('u1', 'sub-1', 'key-1');

    expect(coins.spend).toHaveBeenCalledWith(
      tx,
      'w1',
      expect.objectContaining({ entryType: 'PLAN_PAYMENT', amountCoins: 900, idempotencyKey: 'key-1' }),
    );
    expect(tx.subscription.update).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: expect.objectContaining({ status: SubscriptionStatus.ACTIVE }),
    });
    expect(tx.subscriptionCycle.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ cycleNumber: 1, status: 'PAID', priceCoins: 900, coinTransactionId: 'tx-1' }),
    });
    expect(result).toMatchObject({
      status: SubscriptionStatus.ACTIVE,
      priceCoins: 900,
      charged: { mainCoins: 10, bonusCoins: 890 },
      cycleNumber: 1,
      episodeAccessGranted: true,
    });
    expect(notifications.notify).toHaveBeenCalledWith(['u1'], expect.objectContaining({ link: '/membership' }), tx);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: CONTENT_EVENT.SUBSCRIPTION_ACTIVATED, entityType: 'Subscription' }),
      tx,
    );
  });

  it('refuses anything but a PENDING intent', async () => {
    prisma.subscription.findFirst.mockResolvedValue({
      ...intent,
      status: SubscriptionStatus.ACTIVE,
    });

    await expect(service.activate('u1', 'sub-1')).rejects.toMatchObject({
      status: 409,
      response: {
        details: {
          reason: SUB_REASON.NOT_PENDING,
        },
      },
    });

    expect(coins.spend).not.toHaveBeenCalled();
  });

  it('lets only the first of two concurrent taps pay: the second sees the locked row ACTIVE', async () => {
    tx.subscription.findUniqueOrThrow.mockResolvedValue({ status: SubscriptionStatus.ACTIVE });

    await expect(service.activate('u1', 'sub-1')).rejects.toMatchObject({
      status: 409,
      response: { details: { reason: SUB_REASON.NOT_PENDING } },
    });

    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(coins.spend).not.toHaveBeenCalled();
  });

  it('answers 404 for somebody else’s subscription id', async () => {
    prisma.subscription.findFirst.mockResolvedValue(null);

    await expect(service.activate('u1', 'missing')).rejects.toMatchObject({
      status: 404,
      response: {
        details: {
          reason: SUB_REASON.NOT_FOUND,
        },
      },
    });
  });

  it('answers 422 when the plan was hidden after the intent', async () => {
    tx.membershipPlan.findUnique.mockResolvedValue({
      ...plan,
      isActive: false,
    });

    await expect(service.activate('u1', 'sub-1')).rejects.toMatchObject({
      status: 422,
      response: {
        details: {
          reason: 'PLAN_NOT_ACTIVE',
        },
      },
    });

    expect(coins.spend).not.toHaveBeenCalled();
  });

  it('leaves the intent PENDING when the wallet is short', async () => {
    coins.spend.mockRejectedValue(
      new UnprocessableEntityException({ message: 'short', details: { reason: 'INSUFFICIENT_COINS' } }),
    );

    await expect(service.activate('u1', 'sub-1')).rejects.toThrow(UnprocessableEntityException);
    expect(tx.subscription.update).not.toHaveBeenCalled();
    expect(tx.subscriptionCycle.create).not.toHaveBeenCalled();
  });
});

describe('SubscriptionService reads', () => {
  const prisma = {
    $transaction: jest.fn(),
    subscription: { findFirst: jest.fn(), findUnique: jest.fn() },
    subscriptionCycle: { findMany: jest.fn() },
    membershipPlanPrice: { findFirst: jest.fn() },
  };
  const settings = { get: jest.fn().mockResolvedValue({ subscriptionCancelWindowHours: 24 }) };
  const service = new SubscriptionService(
    prisma as unknown as PrismaService,
    {} as unknown as CoinSpendService,
    {} as unknown as WalletService,
    settings as unknown as PlatformSettingService,
    {} as unknown as NotificationService,
    {} as unknown as AuditLogService,
  );

  beforeEach(() => jest.clearAllMocks());

  it('mine returns nothing when there is no open plan', async () => {
    prisma.subscription.findFirst.mockResolvedValue(null);
    await expect(service.mine('u1')).resolves.toBeNull();
  });

  it('mine maps the plan, the deadline alias and the last cycle', async () => {
    const renewalAt = new Date(Date.now() + 10 * 86_400_000);
    prisma.subscription.findFirst.mockResolvedValue({
      id: 'sub-1',
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: new Date(Date.now() + 86_400_000),
      autoRenew: true,
      nextRenewalAt: renewalAt,
      // The snapshot of a window the Admin has since changed: the reply must not repeat it.
      cancelWindowEndsAt: new Date('2026-11-04T00:00:00.000Z'),
      plan: { id: 'p1', code: 'MONTHLY', name: 'Monthly', period: 'MONTHLY', durationDays: 30, features: {} },
      cycles: [{ cycleNumber: 2 }],
    });

    await expect(service.mine('u1')).resolves.toMatchObject({
      cancelDeadline: new Date(renewalAt.getTime() - 24 * 3_600_000),
      cancelWindowEndsAt: new Date(renewalAt.getTime() - 24 * 3_600_000),
      canCancelNow: true,
      plan: { code: 'MONTHLY' },
      lastCycle: { cycleNumber: 2 },
    });
  });

  it.each([
    ['the price the Admin set since', { priceCoins: 299 }, 299],
    ['the price already paid when the plan has none in force', null, 10],
  ])('mine keeps what this cycle paid and gives %s for the next one', async (_label, inForce, next) => {
    const currentPeriodEnd = new Date(Date.now() + 10 * 86_400_000);
    prisma.membershipPlanPrice.findFirst.mockResolvedValue(inForce);
    prisma.subscription.findFirst.mockResolvedValue({
      id: 'sub-1',
      planId: 'p1',
      status: SubscriptionStatus.ACTIVE,
      autoRenew: true,
      priceCoins: 10,
      currentPeriodEnd,
      nextRenewalAt: currentPeriodEnd,
      plan: { id: 'p1', code: 'MONTHLY', name: 'Monthly', period: 'MONTHLY', durationDays: 30, features: {} },
      cycles: [],
    });

    await expect(service.mine('u1')).resolves.toMatchObject({ priceCoins: 10, nextPriceCoins: next });
    // Read at the end of the period, so a price scheduled before the renewal already counts.
    expect(prisma.membershipPlanPrice.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ planId: 'p1', effectiveFrom: { lte: currentPeriodEnd } }) as object,
      }),
    );
  });

  it('mine says the window is shut once the renewal is less than the window away', async () => {
    prisma.subscription.findFirst.mockResolvedValue({
      id: 'sub-1',
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: new Date(Date.now() + 86_400_000),
      autoRenew: true,
      nextRenewalAt: new Date(Date.now() + 3_600_000),
      cancelWindowEndsAt: null,
      plan: { id: 'p1', code: 'MONTHLY', name: 'Monthly', period: 'MONTHLY', durationDays: 30, features: {} },
      cycles: [],
    });

    await expect(service.mine('u1')).resolves.toMatchObject({ canCancelNow: false });
  });

  it('mine shows no deadline on a plan that no longer renews', async () => {
    prisma.subscription.findFirst.mockResolvedValue({
      id: 'sub-1',
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: new Date(Date.now() + 86_400_000),
      autoRenew: false,
      nextRenewalAt: null,
      cancelWindowEndsAt: new Date(Date.now() + 86_400_000),
      plan: { id: 'p1', code: 'MONTHLY', name: 'Monthly', period: 'MONTHLY', durationDays: 30, features: {} },
      cycles: [],
    });

    await expect(service.mine('u1')).resolves.toMatchObject({ cancelDeadline: null, canCancelNow: false });
  });

  it('cycles reads only the owner’s rows, oldest first', async () => {
    prisma.subscription.findFirst.mockResolvedValue({ id: 'sub-1', userId: 'u1' });
    prisma.subscriptionCycle.findMany.mockResolvedValue([{ cycleNumber: 1 }]);

    await service.cycles('u1', 'sub-1');
    expect(prisma.subscriptionCycle.findMany).toHaveBeenCalledWith({
      where: { subscriptionId: 'sub-1' },
      orderBy: { cycleNumber: 'asc' },
    });
  });
});

describe('SubscriptionService.cancel', () => {
  const prisma = {
    subscription: { findFirst: jest.fn(), updateMany: jest.fn(), findUniqueOrThrow: jest.fn() },
  };
  const notifications = { notify: jest.fn() };
  const auditLog = { record: jest.fn() };
  const service = new SubscriptionService(
    prisma as unknown as PrismaService,
    {} as CoinSpendService,
    {} as WalletService,
    {} as PlatformSettingService,
    notifications as unknown as NotificationService,
    auditLog as unknown as AuditLogService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.subscription.findFirst.mockResolvedValue({ id: 'sub-1', userId: 'u1', status: SubscriptionStatus.ACTIVE });
    prisma.subscription.findUniqueOrThrow.mockResolvedValue({ id: 'sub-1', status: SubscriptionStatus.CANCELLED });
  });

  it('ends only an open plan, in one conditional update', async () => {
    prisma.subscription.updateMany.mockResolvedValue({ count: 1 });

    await expect(service.cancel('u1', 'sub-1')).resolves.toMatchObject({ status: SubscriptionStatus.CANCELLED });
    expect(prisma.subscription.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'sub-1',
          status: { in: [SubscriptionStatus.PENDING, SubscriptionStatus.ACTIVE, SubscriptionStatus.PAST_DUE] },
        },
      }),
    );
    expect(notifications.notify).toHaveBeenCalledTimes(1);
  });

  it('refuses an expired or already cancelled plan, keeping its history and sending nothing', async () => {
    prisma.subscription.findFirst.mockResolvedValue({ id: 'sub-1', userId: 'u1', status: SubscriptionStatus.EXPIRED });
    prisma.subscription.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.cancel('u1', 'sub-1')).rejects.toMatchObject({
      response: { details: { reason: SUB_REASON.ENDED } },
    });
    expect(notifications.notify).not.toHaveBeenCalled();
    expect(auditLog.record).not.toHaveBeenCalled();
  });
});
