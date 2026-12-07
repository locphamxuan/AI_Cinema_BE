import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class MergeGenreRequestDto {
  @ApiProperty({ description: 'The genre that takes over the films and the member preferences of the merged one.' })
  @IsUUID()
  targetId: string;
}
