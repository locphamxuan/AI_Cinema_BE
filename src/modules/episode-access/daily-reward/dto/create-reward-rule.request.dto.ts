import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { Trim } from 'src/common/validation/trim';
import { MAX_LADDER_DAYS, MAX_REWARD_BONUS_COINS } from '../reward-ladder';

/** A rung of the streak ladder: what streak day `streakDay` pays, in bonus Coins only (BR-05). */
export class CreateRewardRuleRequestDto {
  @ApiProperty({ example: 'streak_day_7', description: 'Short key of the rule, unique' })
  @Trim()
  @IsString()
  @Length(3, 50)
  code: string;

  @ApiProperty({ example: 'Ngày thứ 7 trong chuỗi' })
  @Trim()
  @IsString()
  @Length(1, 255)
  name: string;

  @ApiProperty({ example: 7, minimum: 1, maximum: MAX_LADDER_DAYS, description: '1 = the first day of a streak' })
  @IsInt()
  @Min(1)
  @Max(MAX_LADDER_DAYS)
  streakDay: number;

  @ApiProperty({ example: 10, description: 'Bonus Coins this day pays' })
  @IsInt()
  @Min(1)
  @Max(MAX_REWARD_BONUS_COINS)
  bonusCoins: number;

  @ApiPropertyOptional({ example: true, description: 'Milestone day: checking in also grants a reward spin (BR-09)' })
  @IsBoolean()
  @IsOptional()
  grantsSpin?: boolean;
}
