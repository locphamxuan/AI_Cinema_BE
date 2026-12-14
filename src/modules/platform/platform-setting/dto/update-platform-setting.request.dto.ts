import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';
import { IsCommissionPercent } from 'src/common/validation/commission-percent';
import { ContractPartySettingsDto } from './contract-party-settings.dto';

/** Only the fields sent are changed; the contract party of the platform (Bên A) is part of the settings. */
export class UpdatePlatformSettingRequestDto extends ContractPartySettingsDto {
  @ApiPropertyOptional({ example: 1000, description: 'VND value of one main Coin, the unit of revenue (BR-40).' })
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  @IsOptional()
  coinRateVnd?: number;

  @ApiPropertyOptional({
    example: 1,
    description: 'Lowest valid Coin price of an episode, at least 1: no episode is free (BR-42).',
  })
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  @IsOptional()
  episodeCoinPriceMin?: number;

  @ApiPropertyOptional({ example: 50, description: 'Highest valid Coin price of an episode (BR-42).' })
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  @IsOptional()
  episodeCoinPriceMax?: number;

  @ApiPropertyOptional({
    example: 90,
    description: 'Seconds without a heartbeat before a playback session times out (BR-31).',
  })
  @IsInt()
  @Min(10)
  @Max(3_600)
  @IsOptional()
  playbackHeartbeatTimeoutSeconds?: number;

  @ApiPropertyOptional({
    example: 24,
    description: 'Hours before the renewal date a member may still stop auto-renew; later is refused.',
  })
  @IsInt()
  @Min(0)
  @Max(720)
  @IsOptional()
  subscriptionCancelWindowHours?: number;

  @ApiPropertyOptional({
    example: 48,
    description: 'Hours a failed renewal is retried automatically before the plan ends; 0 = ends at once (BR-27).',
  })
  @IsInt()
  @Min(0)
  @Max(720)
  @IsOptional()
  planRenewalGraceHours?: number;

  @ApiPropertyOptional({ example: 50, description: 'Bonus Coins a new account is given; 0 = none.' })
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  @IsOptional()
  newMemberBonusCoins?: number;

  @ApiPropertyOptional({ example: 10000, description: 'Lowest VND amount of a single Coin top-up.' })
  @IsInt()
  @Min(1000)
  @Max(1_000_000_000)
  @IsOptional()
  coinTopUpMinVnd?: number;

  @ApiPropertyOptional({ example: 2000000, description: 'Highest VND amount of a single Coin top-up.' })
  @IsInt()
  @Min(1000)
  @Max(1_000_000_000)
  @IsOptional()
  coinTopUpMaxVnd?: number;

  @ApiPropertyOptional({
    example: true,
    description: 'Refund in main Coins what a Member paid for an episode taken down for good.',
  })
  @IsBoolean()
  @IsOptional()
  refundOnRemoval?: boolean;

  @ApiPropertyOptional({
    example: 20,
    description: 'Studio commission on episode unlocks printed on a new contract (%); either side may propose another.',
  })
  @IsCommissionPercent()
  @IsOptional()
  defaultCommissionPercent?: number;
}
