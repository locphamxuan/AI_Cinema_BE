import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Admin: fix the name or the description of a genre; films keep pointing at the same genre. */
export class UpdateGenreRequestDto {
  @ApiPropertyOptional({ example: 'Tâm lý xã hội', description: 'New name, unique ignoring case.' })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ example: 'Phim về các mối quan hệ.', nullable: true, description: 'Empty clears it.' })
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;
}
