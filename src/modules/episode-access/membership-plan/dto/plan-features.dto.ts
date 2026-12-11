import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { HLS_LADDER } from 'src/common/hls/quality-ladder';

/** Most devices one plan may allow, registered or playing at once. */
const MAX_PLAN_DEVICES = 10;
/** Most new devices one plan may let an account add in 30 days. */
const MAX_NEW_DEVICES = 30;

/**
 * What a plan allows (BR-34), kept in `membership_plans.features`. MF-4 reads the device limits,
 * playback reads `maxQuality`; a missing device or stream limit falls back to the platform default, a missing
 * new-device limit means none. The service also checks that streams never exceed devices and that the new-device
 * limit leaves room to fill every device slot.
 */
export class PlanFeaturesDto {
  @ApiPropertyOptional({
    example: 4,
    minimum: 1,
    maximum: MAX_PLAN_DEVICES,
    description: 'Devices one account may register',
  })
  @IsInt()
  @Min(1)
  @Max(MAX_PLAN_DEVICES)
  @IsOptional()
  maxRegisteredDevices?: number;

  @ApiPropertyOptional({
    example: 2,
    minimum: 1,
    maximum: MAX_PLAN_DEVICES,
    description: 'Devices playing at the same time',
  })
  @IsInt()
  @Min(1)
  @Max(MAX_PLAN_DEVICES)
  @IsOptional()
  maxConcurrentStreams?: number;

  @ApiPropertyOptional({
    example: 6,
    minimum: 1,
    maximum: MAX_NEW_DEVICES,
    description:
      'New devices one account may add in 30 days, so removing a phone and adding another cannot share the account without end; unset = no limit',
  })
  @IsInt()
  @Min(1)
  @Max(MAX_NEW_DEVICES)
  @IsOptional()
  maxNewDevicesPer30Days?: number;

  @ApiPropertyOptional({
    enum: HLS_LADDER.map((rung) => rung.name),
    example: '1080p',
    description: 'Highest rendition',
  })
  @IsIn(HLS_LADDER.map((rung) => rung.name))
  @IsOptional()
  maxQuality?: string;
}
