import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Trim } from 'src/common/validation/trim';

const MAX_VND = 100_000_000_000;

/** Admin: a transfer made outside the system, recorded against a contract's fixed fee. */
export class StudioPaymentRequestDto {
  @ApiProperty({ example: 12_500_000 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_VND)
  amountVnd: number;

  @ApiProperty({ example: '2026-12-15', description: 'Day of the transfer, YYYY-MM-DD' })
  @Matches(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, { message: 'paidOn must be YYYY-MM-DD' })
  paidOn: string;

  @ApiProperty({ example: 'FT26349123456' })
  @Trim()
  @IsString()
  @MinLength(3)
  @MaxLength(100)
  reference: string;

  @ApiPropertyOptional({ example: 'Chuyển khoản ngân hàng' })
  @Trim()
  @IsString()
  @MaxLength(100)
  @IsOptional()
  method?: string;

  @ApiPropertyOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  @IsOptional()
  note?: string;
}

/** Admin: a commission transfer for one film, to the studio it is owed to. */
export class CommissionPaymentRequestDto extends StudioPaymentRequestDto {
  @ApiProperty()
  @IsUUID('4')
  studioId: string;
}
