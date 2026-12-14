import { SubscriptionRenewalReminderJob } from './subscription-renewal-reminder.job';

const NOW = new Date('2026-12-13T03:00:00Z');
const PLAN = {
  id: 'sub1',
  userId: 'u1',
  planId: 'p1',
  priceCoins: 99,
  currentPeriodEnd: new Date('2026-12-15T10:00:00Z'),
  nextRenewalAt: new Date('2026-12-15T10:00:00Z'),
  cancelWindowEndsAt: new Date('2026-12-14T10:00:00Z'),
};

function setup({ reminded = 0, enoughCoins = true, missingCoins = 0, noWallet = false, newPrice = 99 } = {}) {
  const prisma = {
    subscription: { findMany: jest.fn().mockResolvedValue([PLAN]) },
    notification: { count: jest.fn().mockResolvedValue(reminded) },
    membershipPlanPrice: { findFirst: jest.fn().mockResolvedValue({ priceCoins: newPrice }) },
  };
  const wallets = {
    affordability: noWallet
      ? jest.fn().mockRejectedValue(new Error('no wallet'))
      : jest.fn().mockResolvedValue({ enoughCoins, missingCoins }),
  };
  type Sent = { body: string; payload: { missingCoins: number; priceCoins: number } };
  const notifications = { notify: jest.fn<Promise<void>, [string[], Sent]>() };
  const job = new SubscriptionRenewalReminderJob(
    prisma as never,
    {} as never,
    wallets as never,
    notifications as never,
    {} as never,
  );
  return { job, prisma, wallets, notifications };
}

describe('SubscriptionRenewalReminderJob (13/12/2026)', () => {
  it('looks only at self-renewing plans due within three days that can still be cancelled', async () => {
    const { job, prisma } = setup();
    await job.remind(NOW);
    expect(prisma.subscription.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: 'ACTIVE',
          autoRenew: true,
          nextRenewalAt: { gt: NOW, lte: new Date('2026-12-16T03:00:00Z') },
          cancelWindowEndsAt: { gt: NOW },
        },
      }),
    );
  });

  it('tells the member the date, the price, the wallet is enough and the cancel deadline (BR-27)', async () => {
    const { job, notifications } = setup();
    await expect(job.remind(NOW)).resolves.toBe(1);
    expect(notifications.notify).toHaveBeenCalledWith(['u1'], {
      type: 'SUB_RENEWAL_REMINDER',
      title: 'Gói Tháng sẽ tự gia hạn ngày 15/12/2026',
      body: 'Kỳ mới cần 99 Xu. Ví của bạn đủ Xu để gia hạn. Bạn vẫn có thể huỷ tự gia hạn trước 17:00 ngày 14/12/2026.',
      link: '/membership',
      payload: { subscriptionId: 'sub1', renewalAt: '2026-12-15T10:00:00.000Z', priceCoins: 99, missingCoins: 0 },
    });
  });

  it('names the new price, not the one the running cycle paid, once the Admin raised it', async () => {
    const { job, wallets, notifications } = setup({ newPrice: 299 });
    await job.remind(NOW);
    const [, content] = notifications.notify.mock.calls[0];
    expect(wallets.affordability).toHaveBeenCalledWith('u1', 299);
    expect(content.body).toContain('Kỳ mới cần 299 Xu.');
    expect(content.payload.priceCoins).toBe(299);
  });

  it('names the missing Coins when the wallet cannot cover the renewal', async () => {
    const { job, notifications } = setup({ enoughCoins: false, missingCoins: 40 });
    await job.remind(NOW);
    const [, content] = notifications.notify.mock.calls[0];
    expect(content.body).toContain('Ví đang thiếu 40 Xu');
    expect(content.payload.missingCoins).toBe(40);
  });

  it('still reminds when the wallet cannot be read, without claiming anything about it', async () => {
    const { job, notifications } = setup({ noWallet: true });
    await expect(job.remind(NOW)).resolves.toBe(1);
    expect(notifications.notify.mock.calls[0][1].body).toBe(
      'Kỳ mới cần 99 Xu. Bạn vẫn có thể huỷ tự gia hạn trước 17:00 ngày 14/12/2026.',
    );
  });

  it('reminds once per period', async () => {
    const { job, prisma, notifications } = setup({ reminded: 1 });
    await expect(job.remind(NOW)).resolves.toBe(0);
    expect(prisma.notification.count).toHaveBeenCalledWith({
      where: {
        userId: 'u1',
        type: 'SUB_RENEWAL_REMINDER',
        AND: [
          { payload: { path: ['subscriptionId'], equals: 'sub1' } },
          { payload: { path: ['renewalAt'], equals: '2026-12-15T10:00:00.000Z' } },
        ],
      },
    });
    expect(notifications.notify).not.toHaveBeenCalled();
  });
});
