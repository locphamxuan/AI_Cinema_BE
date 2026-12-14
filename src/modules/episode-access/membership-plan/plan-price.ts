import type { MembershipPlanPrice, Prisma, Subscription } from '@prisma/client';
import type { PrismaTx } from 'src/infrastructure/prisma/prisma.service';

type PriceReader = Pick<PrismaTx, 'membershipPlanPrice'>;

/** The rows in force at `at`: started, and not closed yet (a price the Admin scheduled closes the old one later). */
export const inForceAt = (at: Date) =>
  ({
    effectiveFrom: { lte: at },
    OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
  }) satisfies Prisma.MembershipPlanPriceWhereInput;

/** The price of a plan at a moment: what a member who joins then pays. */
export function currentPrice(tx: PriceReader, planId: string, at = new Date()): Promise<MembershipPlanPrice | null> {
  return tx.membershipPlanPrice.findFirst({
    where: { planId, ...inForceAt(at) },
    orderBy: { effectiveFrom: 'desc' },
  });
}

/**
 * The Coins the renewal at the end of the running period takes. The renewal itself charges this, and every screen and
 * notice quotes it, so a member is never told one price and charged another.
 *
 * A higher price set after `cancelDeadline` waits for the cycle after: the member can no longer turn the renewal off
 * (BR-27), so they pay the price they could still refuse. A lower price applies at once.
 */
export async function renewalPrice(
  tx: PriceReader,
  subscription: Pick<Subscription, 'planId' | 'priceCoins' | 'currentPeriodEnd'>,
  cancelDeadline: Date,
  now = new Date(),
): Promise<number> {
  const at = subscription.currentPeriodEnd > now ? subscription.currentPeriodEnd : now;
  const current = await currentPrice(tx, subscription.planId, at);
  if (!current) return subscription.priceCoins;
  if (current.createdAt <= cancelDeadline) return current.priceCoins;
  const known = await tx.membershipPlanPrice.findFirst({
    where: { planId: subscription.planId, effectiveFrom: { lte: at }, createdAt: { lte: cancelDeadline } },
    orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
  });
  return Math.min(current.priceCoins, known?.priceCoins ?? subscription.priceCoins);
}
