import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { SubscriptionStatus } from '@prisma/client';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { businessDate } from 'src/common/time/business-day';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { WalletService } from '../coin-wallet/wallet.service';
import { nextPriceOf } from './subscription-rules';

/** How long before the renewal the member is reminded (13/12/2026). */
export const RENEWAL_REMINDER_LEAD_MS = 3 * 86_400_000;

/** "2026-12-13" → "13/12/2026". */
const viDate = (at: Date) => businessDate(at).split('-').reverse().join('/');

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' });

/** "14:30 ngày 13/12/2026", Vietnam time. */
const viMoment = (at: Date) => `${clock.format(at)} ngày ${viDate(at)}`;

/**
 * `subscription-renewal.reminder` (13/12/2026): a plan that renews itself within the next three days is announced to
 * its member once per period, while it can still be cancelled (BR-27), with the Coins it will take and whether the
 * wallet holds them, so a member is never charged, or cut off, by surprise.
 */
@Injectable()
export class SubscriptionRenewalReminderJob implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: JobQueue,
    private readonly wallets: WalletService,
    private readonly notifications: NotificationService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    return this.queue.every('subscription-renewal.reminder', this.config.schedules.subscriptionReminderSweepMs, () =>
      this.remind().then(() => undefined),
    );
  }

  /** Reminds every member whose plan renews soon and was not reminded for this period; returns how many. */
  async remind(now = new Date()): Promise<number> {
    const soon = await this.prisma.subscription.findMany({
      where: {
        status: SubscriptionStatus.ACTIVE,
        autoRenew: true,
        nextRenewalAt: { gt: now, lte: new Date(now.getTime() + RENEWAL_REMINDER_LEAD_MS) },
        cancelWindowEndsAt: { gt: now },
      },
      select: {
        id: true,
        userId: true,
        planId: true,
        priceCoins: true,
        currentPeriodEnd: true,
        nextRenewalAt: true,
        cancelWindowEndsAt: true,
      },
    });

    let reminded = 0;
    for (const plan of soon) {
      const renewalAt = plan.nextRenewalAt!.toISOString();
      const already = await this.prisma.notification.count({
        where: {
          userId: plan.userId,
          type: NOTIFICATION_TYPE.SUB_RENEWAL_REMINDER,
          AND: [
            { payload: { path: ['subscriptionId'], equals: plan.id } },
            { payload: { path: ['renewalAt'], equals: renewalAt } },
          ],
        },
      });
      if (already) continue;
      const price = await nextPriceOf(this.prisma, plan, now);
      const wallet = await this.wallets.affordability(plan.userId, price).catch(() => null);
      const shortfall = wallet && !wallet.enoughCoins ? wallet.missingCoins : 0;
      // A wallet that cannot be read is left out of the message rather than guessed.
      const coins = !wallet
        ? ''
        : shortfall
          ? ` Ví đang thiếu ${shortfall} Xu, hãy nạp thêm để không bị gián đoạn.`
          : ' Ví của bạn đủ Xu để gia hạn.';
      await this.notifications.notify([plan.userId], {
        type: NOTIFICATION_TYPE.SUB_RENEWAL_REMINDER,
        title: `Gói Tháng sẽ tự gia hạn ngày ${viDate(plan.nextRenewalAt!)}`,
        body:
          `Kỳ mới cần ${price} Xu.${coins}` +
          ` Bạn vẫn có thể huỷ tự gia hạn trước ${viMoment(plan.cancelWindowEndsAt!)}.`,
        link: '/membership',
        payload: { subscriptionId: plan.id, renewalAt, priceCoins: price, missingCoins: shortfall },
      });
      reminded += 1;
    }
    return reminded;
  }
}
