import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsNumber, IsString, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { GenrePreferenceDto } from './genre-preference.dto';

export class UpdatePreferencesRequestDto {
  @ApiProperty({ type: [GenrePreferenceDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => GenrePreferenceDto)
  preferences: GenrePreferenceDto[];
}
