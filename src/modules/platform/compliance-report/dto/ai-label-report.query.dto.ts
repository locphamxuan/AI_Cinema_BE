import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsUUID } from 'class-validator';

/** The period and, optionally, the movie the AI label report covers. */
export class AiLabelReportQueryDto {
  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'Start of the range (Vietnam day); 30 days ago when omitted',
  })
  @IsDateString()
  @IsOptional()
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'End of the range (Vietnam day); now when omitted' })
  @IsDateString()
  @IsOptional()
  to?: string;

  @ApiPropertyOptional({ description: 'Only the events of this movie' })
  @IsUUID('4')
  @IsOptional()
  movieId?: string;
}
