import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { Trim } from 'src/common/validation/trim';

/** "Hoàn tất kịch bản": every episode has its script, so the studio gets its template contract. */
export class CompleteScriptRequestDto {
  @ApiPropertyOptional({ description: 'Studio to contract, when the project has none yet.' })
  @IsUUID('4')
  @IsOptional()
  studioId?: string;

  @ApiPropertyOptional({ description: 'Working terms of the template contract; a standard clause otherwise.' })
  @Trim()
  @IsString()
  @MaxLength(5000)
  @IsOptional()
  terms?: string;
}
