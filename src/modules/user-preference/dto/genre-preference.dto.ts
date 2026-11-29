import { ApiProperty } from '@nestjs/swagger';

export class GenrePreferenceDto {
  @ApiProperty({ example: 'Drama' })
  genre: string;

  @ApiProperty({ example: 0.82 })
  score: number;
}
