import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsNotIn, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Trim } from 'src/common/validation/trim';

const MAX_VND = 100_000_000_000;

/** Admin: a manual adjustment of a studio's draft statement, with its reason. */
export class AdjustmentRequestDto {
  @ApiProperty()
  @IsUUID('4')
  studioId: string;

  @ApiProperty({ example: -500_000, description: 'VND; negative takes from the studio' })
  @Type(() => Number)
  @IsInt()
  @IsNotIn([0], { message: 'amountVnd cannot be 0' })
  @Min(-MAX_VND)
  @Max(MAX_VND)
  amountVnd: number;

  @ApiProperty({ example: 'Bù phần chia tháng 11 theo khiếu nại' })
  @Trim()
  @IsString()
  @MinLength(5)
  @MaxLength(1000)
  reason: string;

  @ApiPropertyOptional({ description: 'The finalized statement of the same studio this one corrects' })
  @IsUUID('4')
  @IsOptional()
  sourceStatementId?: string;
}

/** Admin: a transfer made outside the system, recorded against a statement or a contract's fixed fee. */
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

/** Admin: the answer to a studio's dispute. */
export class ResolveDisputeRequestDto {
  @ApiProperty({ example: 'Đã kiểm tra lại số liệu; bổ sung 500.000 VND vào bảng kê tháng sau.' })
  @Trim()
  @IsString()
  @MinLength(5)
  @MaxLength(2000)
  response: string;
}

/** Studio: why it disagrees with a statement. */
export class DisputeRequestDto {
  @ApiProperty({ example: 'Số lượt mở khóa tập 3 thấp hơn số liệu chúng tôi theo dõi.' })
  @Trim()
  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  reason: string;
}
