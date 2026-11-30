import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsUUID } from 'class-validator';

export class DeclareGenresRequestDto {
  @ApiProperty({ type: [String], description: 'Genres the member likes, picked after signing up (1 to 10).' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @IsUUID('4', { each: true })
  genreIds: string[];
}
