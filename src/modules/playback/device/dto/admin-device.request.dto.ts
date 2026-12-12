import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

/** The Admin's device table: search, platform filter and page. */
export class DeviceListQueryDto {
  @ApiPropertyOptional({ description: 'Device name, member name or email' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ example: 'ANDROID' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  platform?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

/** A device the Admin adds to or corrects on a member's account. */
export class DeviceRequestDto {
  @ApiProperty({ example: 'Samsung Galaxy A54' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: 'ANDROID' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  platform!: string;
}

export class CreateDeviceRequestDto extends DeviceRequestDto {
  @ApiProperty({ description: 'The member the device belongs to' })
  @IsUUID('4')
  userId!: string;
}

export class UpdateDeviceRequestDto extends PartialType(DeviceRequestDto) {}
