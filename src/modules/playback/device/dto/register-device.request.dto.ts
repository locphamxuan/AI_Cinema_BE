import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/** How the device list names the install that just signed in (the key is the X-Device-Id header). */
export class RegisterDeviceRequestDto {
  @ApiPropertyOptional({ example: 'Samsung Galaxy A54' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  deviceName?: string;

  @ApiPropertyOptional({ example: 'ANDROID', description: 'ANDROID (WEB only where the server allows it)' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  devicePlatform?: string;
}
