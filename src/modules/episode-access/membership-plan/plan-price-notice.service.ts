import { Injectable } from '@nestjs/common';
import { SubscriptionStatus } from '@prisma/client';
import { viDate, viMoment } from 'src/common/time/vi-moment';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import { windowEndOf } from '../subscription/subscription-rules';
import { renewalPrice } from './plan-price';

export interface PlanPriceChange {
  planId: string;
  planName: string;
  oldPriceCoins: number;
  newPriceCoins: number;
  effectiveFrom: Date;
}

/** Tells the members whose plan renews itself that the Admin changed its price (owner, 15/12/2026). */
@Injectable()
export class PlanPriceNoticeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: PlatformSettingService,
    private readonly notifications: NotificationService,
  ) {}

  /** One notice per member: the old and new price, the first renewal that takes it and how to refuse it. */
  async tell(change: PlanPriceChange, now = new Date()): Promise<number> {
    const { planId, planName, oldPriceCoins, newPriceCoins, effectiveFrom } = change;
    if (oldPriceCoins === newPriceCoins) return 0;
    const members = await this.prisma.subscription.findMany({
      where: { planId, autoRenew: true, status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.PAST_DUE] } },
      select: { id: true, userId: true, planId: true, priceCoins: true, currentPeriodEnd: true },
    });
    if (!members.length) return 0;
    const { subscriptionCancelWindowHours } = await this.settings.get();

    for (const member of members) {
      const renewalAt = member.currentPeriodEnd;
      const deadline = windowEndOf(renewalAt, subscriptionCancelWindowHours);
      const nextPriceCoins = await renewalPrice(this.prisma, member, deadline, now);
      const from = effectiveFrom > renewalAt ? effectiveFrom : renewalAt;
      const body =
        nextPriceCoins === newPriceCoins
          ? `Từ kỳ gia hạn ngày ${viDate(renewalAt)}, gói tính ${newPriceCoins} Xu mỗi kỳ thay cho ${oldPriceCoins} Xu.` +
            ' Kỳ đang dùng không thu thêm.' +
            (deadline > now ? ` Nếu không muốn gia hạn, bạn tắt tự gia hạn trước ${viMoment(deadline)}.` : '')
          : `Kỳ gia hạn ngày ${viDate(renewalAt)} vẫn tính ${nextPriceCoins} Xu.` +
            ` Các kỳ gia hạn sau ngày ${viDate(from)} tính ${newPriceCoins} Xu mỗi kỳ.`;
      await this.notifications.notify([member.userId], {
        type: NOTIFICATION_TYPE.SUB_PRICE_CHANGED,
        title: `${planName} đổi giá từ ${oldPriceCoins} thành ${newPriceCoins} Xu`,
        body,
        link: '/membership',
        payload: { subscriptionId: member.id, oldPriceCoins, newPriceCoins, nextPriceCoins, renewalAt, effectiveFrom },
      });
    }
    return members.length;
  }
}
