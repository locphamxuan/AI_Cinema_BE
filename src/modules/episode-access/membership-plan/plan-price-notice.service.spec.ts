import { PlanPriceNoticeService } from './plan-price-notice.service';

const NOW = new Date('2026-12-15T03:00:00Z');
const CHANGE = { planId: 'p1', planName: 'Gói Tháng Pro', oldPriceCoins: 299, newPriceCoins: 399, effectiveFrom: NOW };

interface Sent {
  type: string;
  title: string;
  body: string;
  link: string;
  payload: { nextPriceCoins: number };
}

/** One member on the plan; `inForce` is the price at the renewal, `known` the one set before the cancel deadline. */
function setup({ renewalAt = '2026-12-27T04:47:00Z', inForce = 399, setAt = NOW, known = 299, members = 1 } = {}) {
  const prisma = {
    subscription: {
      findMany: jest.fn().mockResolvedValue(
        Array.from({ length: members }, (_, i) => ({
          id: `sub${i}`,
          userId: `u${i}`,
          planId: 'p1',
          priceCoins: 299,
          currentPeriodEnd: new Date(renewalAt),
        })),
      ),
    },
    membershipPlanPrice: {
      findFirst: jest
        .fn()
        .mockImplementation(({ where }: { where: { createdAt?: unknown } }) =>
          Promise.resolve(where.createdAt ? { priceCoins: known } : { priceCoins: inForce, createdAt: setAt }),
        ),
    },
  };
  const settings = { get: jest.fn().mockResolvedValue({ subscriptionCancelWindowHours: 24 }) };
  const notifications = { notify: jest.fn<Promise<void>, [string[], Sent]>().mockResolvedValue() };
  const service = new PlanPriceNoticeService(prisma as never, settings as never, notifications as never);
  return { service, prisma, notifications };
}

describe('PlanPriceNoticeService.tell (15/12/2026)', () => {
  it('names both prices, the first renewal at the new one and until when it can be refused', async () => {
    const { service, prisma, notifications } = setup();
    await expect(service.tell(CHANGE, NOW)).resolves.toBe(1);
    expect(prisma.subscription.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { planId: 'p1', autoRenew: true, status: { in: ['ACTIVE', 'PAST_DUE'] } } }),
    );
    expect(notifications.notify).toHaveBeenCalledWith(
      ['u0'],
      expect.objectContaining({
        type: 'SUB_PRICE_CHANGED',
        title: 'Gói Tháng Pro đổi giá từ 299 thành 399 Xu',
        body:
          'Từ kỳ gia hạn ngày 27/12/2026, gói tính 399 Xu mỗi kỳ thay cho 299 Xu. Kỳ đang dùng không thu thêm.' +
          ' Nếu không muốn gia hạn, bạn tắt tự gia hạn trước 11:47 ngày 26/12/2026.',
        link: '/membership',
      }),
    );
  });

  it('promises the old price for the next renewal when the cancel deadline has passed', async () => {
    const { service, notifications } = setup({ renewalAt: '2026-12-15T10:00:00Z' });
    await service.tell(CHANGE, NOW);
    const [, sent] = notifications.notify.mock.calls[0];
    expect(sent.body).toBe(
      'Kỳ gia hạn ngày 15/12/2026 vẫn tính 299 Xu. Các kỳ gia hạn sau ngày 15/12/2026 tính 399 Xu mỗi kỳ.',
    );
    expect(sent.payload.nextPriceCoins).toBe(299);
  });

  it('names the start of a price scheduled after the next renewal', async () => {
    const { service, notifications } = setup({ inForce: 299, setAt: new Date('2026-12-01T00:00:00Z') });
    await service.tell({ ...CHANGE, effectiveFrom: new Date('2027-01-10T00:00:00Z') }, NOW);
    expect(notifications.notify.mock.calls[0][1].body).toBe(
      'Kỳ gia hạn ngày 27/12/2026 vẫn tính 299 Xu. Các kỳ gia hạn sau ngày 10/01/2027 tính 399 Xu mỗi kỳ.',
    );
  });

  it('gives a cut at once and leaves out a deadline that has passed', async () => {
    const { service, notifications } = setup({ renewalAt: '2026-12-15T10:00:00Z', inForce: 199 });
    await service.tell({ ...CHANGE, newPriceCoins: 199 }, NOW);
    expect(notifications.notify.mock.calls[0][1].body).toBe(
      'Từ kỳ gia hạn ngày 15/12/2026, gói tính 199 Xu mỗi kỳ thay cho 299 Xu. Kỳ đang dùng không thu thêm.',
    );
  });

  it('says nothing when the price is the same or nobody renews the plan', async () => {
    const same = setup();
    await expect(same.service.tell({ ...CHANGE, newPriceCoins: 299 }, NOW)).resolves.toBe(0);
    const empty = setup({ members: 0 });
    await expect(empty.service.tell(CHANGE, NOW)).resolves.toBe(0);
    expect(same.notifications.notify).not.toHaveBeenCalled();
    expect(empty.notifications.notify).not.toHaveBeenCalled();
  });
});
