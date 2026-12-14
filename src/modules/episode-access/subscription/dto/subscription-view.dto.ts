import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { SubscriptionStatus, SubscriptionEndReason } from '@prisma/client';

export class SubscriptionView {
  @ApiProperty() id: string;
  @ApiProperty({ enum: SubscriptionStatus }) status: SubscriptionStatus;
  @ApiProperty() autoRenew: boolean;
  @ApiProperty({ description: 'Coins the running cycle was paid with' }) priceCoins: number;
  @ApiProperty({ description: 'Coins the next renewal takes: the plan price in force at the end of the period' })
  nextPriceCoins: number;
  @ApiProperty() currentPeriodStart: Date;
  @ApiProperty() currentPeriodEnd: Date;
  @ApiProperty({ nullable: true }) nextRenewalAt: Date | null;
  @ApiProperty({ nullable: true, description: 'Last moment a cancellation is still accepted' })
  cancelWindowEndsAt: Date | null;
  @ApiProperty({ nullable: true, description: 'Alias of cancelWindowEndsAt' })
  cancelDeadline: Date | null;
  @ApiProperty({ description: 'Whether auto-renew can still be stopped right now (BR-27)' })
  canCancelNow: boolean;
  @ApiPropertyOptional({ enum: SubscriptionEndReason, nullable: true }) endReason: SubscriptionEndReason | null;
}
