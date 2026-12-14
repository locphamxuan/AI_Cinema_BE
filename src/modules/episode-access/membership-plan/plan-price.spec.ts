import { currentPrice, renewalPrice } from './plan-price';

interface Row {
  priceCoins: number;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  createdAt: Date;
}
interface Query {
  where: { effectiveFrom: { lte: Date }; createdAt?: { lte: Date }; OR?: unknown };
}

const at = (day: string) => new Date(`2026-12-${day}T00:00:00Z`);

/** Answers like the table: the newest row that matches the filters the two reads use. */
const tableOf = (rows: Row[]) => ({
  membershipPlanPrice: {
    findFirst: jest.fn(({ where }: Query) =>
      Promise.resolve(
        rows
          .filter((r) => r.effectiveFrom <= where.effectiveFrom.lte)
          .filter((r) => !where.createdAt || r.createdAt <= where.createdAt.lte)
          .filter((r) => !where.OR || !r.effectiveTo || r.effectiveTo > where.effectiveFrom.lte)
          .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0] ?? null,
      ),
    ),
  },
});

const price = (priceCoins: number, from: string, to: string | null, set = from): Row => ({
  priceCoins,
  effectiveFrom: at(from),
  effectiveTo: to ? at(to) : null,
  createdAt: at(set),
});

describe('plan prices', () => {
  const subscription = { planId: 'p1', priceCoins: 299, currentPeriodEnd: at('27') };
  const deadline = at('26');
  const renewal = (rows: Row[], now: Date) => renewalPrice(tableOf(rows) as never, subscription, deadline, now);

  it('keeps the old price on sale until a scheduled one starts', async () => {
    const table = tableOf([price(299, '01', '20'), price(399, '20', null, '10')]) as never;
    await expect(currentPrice(table, 'p1', at('15'))).resolves.toMatchObject({ priceCoins: 299 });
    await expect(currentPrice(table, 'p1', at('20'))).resolves.toMatchObject({ priceCoins: 399 });
  });

  it('renews at the new price when it was set while the member could still refuse it', async () => {
    await expect(renewal([price(299, '01', '15'), price(399, '15', null)], at('16'))).resolves.toBe(399);
  });

  it('counts a scheduled price that starts before the renewal, not one that starts after it', async () => {
    await expect(renewal([price(299, '01', '20'), price(399, '20', null, '10')], at('11'))).resolves.toBe(399);
    await expect(renewal([price(299, '01', '28'), price(399, '28', null, '10')], at('11'))).resolves.toBe(299);
  });

  it('holds a raise made after the cancel deadline back to the cycle after', async () => {
    const raised = { ...price(399, '26', null), createdAt: new Date('2026-12-26T06:00:00Z') };
    await expect(renewal([price(299, '01', '26'), raised], new Date('2026-12-26T07:00:00Z'))).resolves.toBe(299);
    // Still 299 for a retry of the same cycle while the plan is past due.
    await expect(renewal([price(299, '01', '26'), raised], at('28'))).resolves.toBe(299);
  });

  it('applies a cut made after the cancel deadline at once', async () => {
    const cut = { ...price(199, '26', null), createdAt: new Date('2026-12-26T06:00:00Z') };
    await expect(renewal([price(299, '01', '26'), cut], at('27'))).resolves.toBe(199);
  });

  it('holds a raise back to what the member paid when no price was set before the deadline', async () => {
    const raised = { ...price(399, '26', null), createdAt: new Date('2026-12-26T06:00:00Z') };
    await expect(renewal([raised], at('27'))).resolves.toBe(299);
  });

  it('falls back to what the running cycle paid when the plan has no price', async () => {
    await expect(renewal([], at('16'))).resolves.toBe(299);
  });
});
